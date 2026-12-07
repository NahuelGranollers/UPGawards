const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (m, c = 'bad_request') => new HttpError(400, c, m);
const notFound = (m = 'No encontrado') => new HttpError(404, 'not_found', m);

function createApp(db, opts = {}) {
  const adminKey = opts.adminKey ?? process.env.ADMIN_KEY;
  const origins = (opts.allowedOrigins ?? process.env.ALLOWED_ORIGINS ?? '*')
    .split(',').map((s) => s.trim()).filter(Boolean);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '100kb' }));
  app.use(cors({
    origin: origins.includes('*') ? true : origins,
    allowedHeaders: ['Content-Type', 'X-Admin-Key', 'X-Voter-Key'],
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  }));

  const wrap = (fn) => (req, res, next) => { try { fn(req, res); } catch (e) { next(e); } };
  const flag = (v) => (v ? 1 : 0);
  const str = (v, name, { max = 200, required = true } = {}) => {
    if (v === undefined || v === null || v === '') {
      if (required) throw bad(`Falta "${name}"`);
      return null;
    }
    if (typeof v !== 'string') throw bad(`"${name}" debe ser texto`);
    const t = v.trim();
    if (!t && required) throw bad(`Falta "${name}"`);
    if (t.length > max) throw bad(`"${name}" es demasiado largo (máx. ${max})`);
    return t;
  };
  const getEdition = (slug) => {
    const e = db.prepare('SELECT * FROM editions WHERE slug = ?').get(slug);
    if (!e) throw notFound('Edición no encontrada');
    return e;
  };

  // ---------- Lectura de edición (compartida por público y admin) ----------
  function editionPayload(e, { includeInactive = false } = {}) {
    const showWinner = e.status === 'closed' || e.results_public;
    const cats = db.prepare(
      `SELECT * FROM categories WHERE edition_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY position, id`
    ).all(e.id);
    const nomStmt = db.prepare(
      `SELECT id, name, photo_url AS photoUrl, position, active FROM nominees
       WHERE category_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY position, id`
    );
    return {
      id: e.id, slug: e.slug, name: e.name, status: e.status,
      isCurrent: !!e.is_current, requireCode: !!e.require_code, resultsPublic: !!e.results_public,
      categories: cats.map((c) => ({
        id: c.id, title: c.title, description: c.description, icon: c.icon, position: c.position,
        ...(includeInactive ? { active: !!c.active } : {}),
        winner: showWinner || includeInactive ? (c.winner_name || computedWinner(c.id)) : null,
        nominees: nomStmt.all(c.id).map((n) => (includeInactive ? { ...n, active: !!n.active } : { id: n.id, name: n.name, photoUrl: n.photoUrl })),
      })),
    };
  }
  function computedWinner(categoryId) {
    const r = db.prepare(
      `SELECT n.name, COUNT(*) c FROM votes v JOIN nominees n ON n.id = v.nominee_id
       WHERE v.category_id = ? GROUP BY n.id ORDER BY c DESC, n.id LIMIT 2`
    ).all(categoryId);
    if (!r.length || (r[1] && r[1].c === r[0].c)) return null; // sin votos o empate
    return r[0].name;
  }
  function resultsPayload(e) {
    const cats = db.prepare('SELECT * FROM categories WHERE edition_id = ? ORDER BY position, id').all(e.id);
    const totalBallots = db.prepare('SELECT COUNT(*) c FROM ballots WHERE edition_id = ?').get(e.id).c;
    return {
      edition: { slug: e.slug, name: e.name, status: e.status },
      totalBallots,
      categories: cats.map((c) => {
        const rows = db.prepare(
          `SELECT n.id, n.name, n.active, COUNT(v.ballot_id) AS votes
           FROM nominees n LEFT JOIN votes v ON v.nominee_id = n.id
           WHERE n.category_id = ? GROUP BY n.id ORDER BY votes DESC, n.position, n.id`
        ).all(c.id);
        const total = rows.reduce((s, r) => s + r.votes, 0);
        return {
          id: c.id, title: c.title, active: !!c.active, totalVotes: total, winnerOverride: c.winner_name,
          nominees: rows.map((r) => ({
            id: r.id, name: r.name, active: !!r.active, votes: r.votes,
            percent: total ? Math.round((r.votes / total) * 1000) / 10 : 0,
          })),
        };
      }),
    };
  }

  // ======================= API PÚBLICA =======================
  const api = express.Router();
  const voteLimiter = rateLimit({ windowMs: 60_000, limit: 20, standardHeaders: true, legacyHeaders: false,
    message: { error: { code: 'rate_limited', message: 'Demasiados intentos, espera un minuto.' } } });

  api.get('/health', (req, res) => res.json({ ok: true }));

  api.get('/editions', wrap((req, res) => {
    res.json(db.prepare(
      `SELECT slug, name, status, is_current AS isCurrent, results_public AS resultsPublic
       FROM editions WHERE status != 'draft' ORDER BY id DESC`
    ).all().map((e) => ({ ...e, isCurrent: !!e.isCurrent, resultsPublic: !!e.resultsPublic })));
  }));

  api.get('/editions/current', wrap((req, res) => {
    const e = db.prepare('SELECT * FROM editions WHERE is_current = 1 AND status != ? LIMIT 1').get('draft');
    if (!e) throw notFound('No hay edición activa');
    res.json(editionPayload(e));
  }));

  api.get('/editions/:slug', wrap((req, res) => {
    const e = getEdition(req.params.slug);
    if (e.status === 'draft') throw notFound('Edición no encontrada');
    res.json(editionPayload(e));
  }));

  function resolveVoter(e, key, { create }) {
    if (!key || typeof key !== 'string') throw new HttpError(401, 'voter_required', 'Falta tu código de voto');
    const k = e.require_code ? key.trim().toUpperCase() : key.trim();
    if (k.length < 4 || k.length > 64) throw new HttpError(401, 'invalid_voter', 'Código de voto no válido');
    let v = db.prepare('SELECT * FROM voters WHERE edition_id = ? AND voter_key = ?').get(e.id, k);
    if (!v) {
      if (e.require_code) throw new HttpError(401, 'invalid_code', 'Código de voto no válido');
      if (!create) return null;
      const id = db.prepare("INSERT INTO voters (edition_id, voter_key, kind) VALUES (?, ?, 'token')").run(e.id, k).lastInsertRowid;
      v = db.prepare('SELECT * FROM voters WHERE id = ?').get(id);
    }
    return v;
  }

  // Mi papeleta (para rellenar al volver)
  api.get('/editions/:slug/ballot', wrap((req, res) => {
    const e = getEdition(req.params.slug);
    const v = resolveVoter(e, req.get('X-Voter-Key'), { create: false });
    const b = v && db.prepare('SELECT * FROM ballots WHERE voter_id = ?').get(v.id);
    if (!b) return res.json({ hasVoted: false, votes: [] });
    const votes = db.prepare('SELECT category_id AS categoryId, nominee_id AS nomineeId FROM votes WHERE ballot_id = ?').all(b.id);
    res.json({ hasVoted: true, updatedAt: b.updated_at, votes });
  }));

  // Enviar / reemplazar papeleta. Body: { voterKey, votes: [{categoryId, nomineeId}] }
  api.post('/editions/:slug/ballot', voteLimiter, wrap((req, res) => {
    const e = getEdition(req.params.slug);
    if (e.status !== 'open') throw new HttpError(409, 'voting_closed', 'La votación no está abierta');
    const { voterKey, votes } = req.body || {};
    if (!Array.isArray(votes) || votes.length === 0) throw bad('Envía al menos un voto en "votes"');
    if (votes.length > 200) throw bad('Demasiados votos');
    const seen = new Set();
    const checkNominee = db.prepare(
      `SELECT n.id FROM nominees n JOIN categories c ON c.id = n.category_id
       WHERE n.id = ? AND n.category_id = ? AND c.edition_id = ? AND n.active = 1 AND c.active = 1`);
    for (const v of votes) {
      if (!Number.isInteger(v?.categoryId) || !Number.isInteger(v?.nomineeId)) throw bad('Cada voto necesita categoryId y nomineeId numéricos');
      if (seen.has(v.categoryId)) throw bad(`Categoría ${v.categoryId} repetida`);
      seen.add(v.categoryId);
      if (!checkNominee.get(v.nomineeId, v.categoryId, e.id)) {
        throw bad(`Nominado ${v.nomineeId} no válido para la categoría ${v.categoryId}`, 'invalid_nominee');
      }
    }
    const result = db.transaction(() => {
      const voter = resolveVoter(e, voterKey, { create: true });
      let b = db.prepare('SELECT * FROM ballots WHERE voter_id = ?').get(voter.id);
      const replaced = !!b;
      if (b) {
        db.prepare('DELETE FROM votes WHERE ballot_id = ?').run(b.id);
        db.prepare("UPDATE ballots SET updated_at = datetime('now') WHERE id = ?").run(b.id);
      } else {
        const id = db.prepare('INSERT INTO ballots (edition_id, voter_id) VALUES (?, ?)').run(e.id, voter.id).lastInsertRowid;
        b = { id };
      }
      const ins = db.prepare('INSERT INTO votes (ballot_id, category_id, nominee_id) VALUES (?, ?, ?)');
      for (const v of votes) ins.run(b.id, v.categoryId, v.nomineeId);
      return { replaced };
    })();
    res.status(result.replaced ? 200 : 201).json({ ok: true, saved: votes.length, replaced: result.replaced });
  }));

  api.get('/editions/:slug/results', wrap((req, res) => {
    const e = getEdition(req.params.slug);
    if (!e.results_public) throw new HttpError(403, 'results_hidden', 'Los resultados aún no son públicos');
    res.json(resultsPayload(e));
  }));

  app.use('/api', api);

  // ======================= ADMIN =======================
  const admin = express.Router();
  admin.use((req, res, next) => {
    const given = Buffer.from(req.get('X-Admin-Key') || '');
    const real = Buffer.from(adminKey || '');
    if (!adminKey || given.length !== real.length || !crypto.timingSafeEqual(given, real)) {
      return next(new HttpError(401, 'unauthorized', 'Clave de administración incorrecta'));
    }
    next();
  });

  admin.get('/editions', wrap((req, res) => {
    res.json(db.prepare('SELECT * FROM editions ORDER BY id DESC').all().map((e) => ({
      slug: e.slug, name: e.name, status: e.status, isCurrent: !!e.is_current,
      requireCode: !!e.require_code, resultsPublic: !!e.results_public,
    })));
  }));
  admin.post('/editions', wrap((req, res) => {
    const b = req.body || {};
    const slug = str(b.slug, 'slug', { max: 60 });
    if (!/^[a-z0-9-]+$/.test(slug)) throw bad('slug: solo minúsculas, números y guiones');
    try {
      db.prepare('INSERT INTO editions (slug, name, status, require_code) VALUES (?,?,?,?)')
        .run(slug, str(b.name, 'name'), b.status || 'draft', b.requireCode === false ? 0 : 1);
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) throw new HttpError(409, 'conflict', 'Ese slug ya existe');
      if (String(e.message).includes('CHECK')) throw bad('status debe ser draft, open o closed');
      throw e;
    }
    res.status(201).json(editionPayload(getEdition(slug), { includeInactive: true }));
  }));
  admin.get('/editions/:slug', wrap((req, res) => res.json(editionPayload(getEdition(req.params.slug), { includeInactive: true }))));
  admin.patch('/editions/:slug', wrap((req, res) => {
    const e = getEdition(req.params.slug); const b = req.body || {};
    db.transaction(() => {
      if (b.name !== undefined) db.prepare('UPDATE editions SET name = ? WHERE id = ?').run(str(b.name, 'name'), e.id);
      if (b.status !== undefined) {
        if (!['draft', 'open', 'closed'].includes(b.status)) throw bad('status debe ser draft, open o closed');
        db.prepare('UPDATE editions SET status = ? WHERE id = ?').run(b.status, e.id);
      }
      if (b.requireCode !== undefined) db.prepare('UPDATE editions SET require_code = ? WHERE id = ?').run(flag(b.requireCode), e.id);
      if (b.resultsPublic !== undefined) db.prepare('UPDATE editions SET results_public = ? WHERE id = ?').run(flag(b.resultsPublic), e.id);
      if (b.isCurrent === true) {
        db.prepare('UPDATE editions SET is_current = 0').run();
        db.prepare('UPDATE editions SET is_current = 1 WHERE id = ?').run(e.id);
      } else if (b.isCurrent === false) db.prepare('UPDATE editions SET is_current = 0 WHERE id = ?').run(e.id);
    })();
    res.json(editionPayload(getEdition(req.params.slug), { includeInactive: true }));
  }));

  const nextPos = (table, col, id) => (db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 p FROM ${table} WHERE ${col} = ?`).get(id).p);

  admin.post('/editions/:slug/categories', wrap((req, res) => {
    const e = getEdition(req.params.slug); const b = req.body || {};
    const id = db.prepare('INSERT INTO categories (edition_id, title, description, icon, position) VALUES (?,?,?,?,?)').run(
      e.id, str(b.title, 'title'), str(b.description, 'description', { max: 500, required: false }) || '',
      str(b.icon, 'icon', { max: 16, required: false }) || '🏆', Number.isInteger(b.position) ? b.position : nextPos('categories', 'edition_id', e.id)
    ).lastInsertRowid;
    res.status(201).json({ id });
  }));
  admin.patch('/categories/:id', wrap((req, res) => {
    const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!c) throw notFound('Categoría no encontrada');
    const b = req.body || {};
    db.prepare('UPDATE categories SET title=?, description=?, icon=?, position=?, active=?, winner_name=? WHERE id=?').run(
      b.title !== undefined ? str(b.title, 'title') : c.title,
      b.description !== undefined ? str(b.description, 'description', { max: 500, required: false }) || '' : c.description,
      b.icon !== undefined ? str(b.icon, 'icon', { max: 16 }) : c.icon,
      Number.isInteger(b.position) ? b.position : c.position,
      b.active !== undefined ? flag(b.active) : c.active,
      b.winner !== undefined ? str(b.winner, 'winner', { required: false }) : c.winner_name, c.id);
    res.json({ ok: true });
  }));
  admin.delete('/categories/:id', wrap((req, res) => {
    const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!c) throw notFound('Categoría no encontrada');
    if (db.prepare('SELECT 1 FROM votes WHERE category_id = ? LIMIT 1').get(c.id)) {
      throw new HttpError(409, 'has_votes', 'Tiene votos: desactívala con PATCH {"active":false} en lugar de borrarla');
    }
    db.prepare('DELETE FROM categories WHERE id = ?').run(c.id);
    res.json({ ok: true });
  }));

  admin.post('/categories/:id/nominees', wrap((req, res) => {
    const c = db.prepare('SELECT * FROM categories WHERE id = ?').get(req.params.id);
    if (!c) throw notFound('Categoría no encontrada');
    const b = req.body || {};
    const id = db.prepare('INSERT INTO nominees (category_id, name, photo_url, position) VALUES (?,?,?,?)').run(
      c.id, str(b.name, 'name'), str(b.photoUrl, 'photoUrl', { max: 500, required: false }),
      Number.isInteger(b.position) ? b.position : nextPos('nominees', 'category_id', c.id)).lastInsertRowid;
    res.status(201).json({ id });
  }));
  admin.patch('/nominees/:id', wrap((req, res) => {
    const n = db.prepare('SELECT * FROM nominees WHERE id = ?').get(req.params.id);
    if (!n) throw notFound('Nominado no encontrado');
    const b = req.body || {};
    db.prepare('UPDATE nominees SET name=?, photo_url=?, position=?, active=? WHERE id=?').run(
      b.name !== undefined ? str(b.name, 'name') : n.name,
      b.photoUrl !== undefined ? str(b.photoUrl, 'photoUrl', { max: 500, required: false }) : n.photo_url,
      Number.isInteger(b.position) ? b.position : n.position,
      b.active !== undefined ? flag(b.active) : n.active, n.id);
    res.json({ ok: true });
  }));
  admin.delete('/nominees/:id', wrap((req, res) => {
    const n = db.prepare('SELECT * FROM nominees WHERE id = ?').get(req.params.id);
    if (!n) throw notFound('Nominado no encontrado');
    if (db.prepare('SELECT 1 FROM votes WHERE nominee_id = ? LIMIT 1').get(n.id)) {
      throw new HttpError(409, 'has_votes', 'Tiene votos: desactívalo con PATCH {"active":false} en lugar de borrarlo');
    }
    db.prepare('DELETE FROM nominees WHERE id = ?').run(n.id);
    res.json({ ok: true });
  }));

  // Códigos de voto: { count: 20 } o { labels: ["Marti","Mate"] }
  admin.post('/editions/:slug/codes', wrap((req, res) => {
    const e = getEdition(req.params.slug); const b = req.body || {};
    const labels = Array.isArray(b.labels) ? b.labels.map(String) : Array.from({ length: Math.min(Number(b.count) || 0, 500) }, () => null);
    if (!labels.length) throw bad('Envía "count" o "labels"');
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const gen = () => Array.from(crypto.randomBytes(8), (x) => alphabet[x % alphabet.length]).join('').replace(/(.{4})/, '$1-');
    const out = db.transaction(() => labels.map((label) => {
      const code = gen();
      db.prepare("INSERT INTO voters (edition_id, voter_key, label, kind) VALUES (?,?,?, 'code')").run(e.id, code, label);
      return { code, label };
    }))();
    res.status(201).json(out);
  }));
  admin.get('/editions/:slug/codes', wrap((req, res) => {
    const e = getEdition(req.params.slug);
    res.json(db.prepare(
      `SELECT v.voter_key AS code, v.label, v.kind, (b.id IS NOT NULL) AS hasVoted, b.updated_at AS votedAt
       FROM voters v LEFT JOIN ballots b ON b.voter_id = v.id WHERE v.edition_id = ? ORDER BY v.id`
    ).all(e.id).map((r) => ({ ...r, hasVoted: !!r.hasVoted })));
  }));

  admin.get('/editions/:slug/results', wrap((req, res) => res.json(resultsPayload(getEdition(req.params.slug)))));
  admin.get('/editions/:slug/export.csv', wrap((req, res) => {
    const e = getEdition(req.params.slug);
    const rows = db.prepare(
      `SELECT COALESCE(vt.label, vt.voter_key) AS voter, c.title AS category, n.name AS nominee, b.updated_at AS at
       FROM votes v JOIN ballots b ON b.id = v.ballot_id JOIN voters vt ON vt.id = b.voter_id
       JOIN categories c ON c.id = v.category_id JOIN nominees n ON n.id = v.nominee_id
       WHERE b.edition_id = ? ORDER BY c.position, n.name, voter`).all(e.id);
    const esc = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    res.type('text/csv').send(['voter,category,nominee,updated_at', ...rows.map((r) => [r.voter, r.category, r.nominee, r.at].map(esc).join(','))].join('\n'));
  }));
  admin.delete('/editions/:slug/ballots', wrap((req, res) => { // reiniciar votos (p. ej. tras pruebas)
    const e = getEdition(req.params.slug);
    db.prepare('DELETE FROM ballots WHERE edition_id = ?').run(e.id);
    res.json({ ok: true });
  }));

  app.use('/api/admin', admin);

  app.use('/api', (req, res, next) => next(notFound('Ruta no encontrada')));
  app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
    if (err.type === 'entity.parse.failed') err = bad('JSON no válido');
    const status = err.status || 500;
    if (status === 500) console.error(err);
    res.status(status).json({ error: { code: err.code || 'internal', message: status === 500 ? 'Error interno' : err.message } });
  });
  return app;
}

module.exports = { createApp };
