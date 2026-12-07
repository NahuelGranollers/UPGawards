import { Hono } from 'hono';
import { cors } from 'hono/cors';

class HttpError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const bad = (m, c = 'bad_request') => new HttpError(400, c, m);
const notFound = (m = 'No encontrado') => new HttpError(404, 'not_found', m);
const flag = (v) => (v ? 1 : 0);
const MAX_VOTES = 45; // D1 admite 100 parámetros por consulta: 2 por voto + 1

function str(v, name, { max = 200, required = true } = {}) {
  if (v === undefined || v === null || v === '') {
    if (required) throw bad(`Falta "${name}"`);
    return null;
  }
  if (typeof v !== 'string') throw bad(`"${name}" debe ser texto`);
  const t = v.trim();
  if (!t && required) throw bad(`Falta "${name}"`);
  if (t.length > max) throw bad(`"${name}" es demasiado largo (máx. ${max})`);
  return t;
}
const intId = (v) => { const n = Number(v); if (!Number.isInteger(n) || n < 1) throw notFound(); return n; };
async function json(c) { try { return (await c.req.json()) || {}; } catch { throw bad('JSON no válido'); } }
const all = async (stmt) => (await stmt.all()).results;
const marks = (n) => Array(n).fill('?').join(',');

// ---------------- Lectura de datos ----------------
async function getEdition(db, slug) {
  const e = await db.prepare('SELECT * FROM editions WHERE slug = ?').bind(slug).first();
  if (!e) throw notFound('Edición no encontrada');
  return e;
}

async function computedWinners(db, editionId) {
  const rows = await all(db.prepare(
    `SELECT v.category_id AS cid, n.name, COUNT(*) AS c FROM votes v
     JOIN nominees n ON n.id = v.nominee_id JOIN categories cat ON cat.id = v.category_id
     WHERE cat.edition_id = ? GROUP BY v.category_id, n.id`).bind(editionId));
  const by = {};
  for (const r of rows) (by[r.cid] ||= []).push(r);
  const out = {};
  for (const [cid, list] of Object.entries(by)) {
    list.sort((a, b) => b.c - a.c);
    if (list.length === 1 || list[0].c > list[1].c) out[cid] = list[0].name; // empate => sin ganador
  }
  return out;
}

async function editionPayload(db, e, { includeInactive = false } = {}) {
  const showWinner = e.status === 'closed' || e.results_public;
  const cats = await all(db.prepare(
    `SELECT * FROM categories WHERE edition_id = ? ${includeInactive ? '' : 'AND active = 1'} ORDER BY position, id`).bind(e.id));
  const noms = await all(db.prepare(
    `SELECT n.id, n.category_id, n.name, n.photo_url, n.position, n.active FROM nominees n
     JOIN categories c ON c.id = n.category_id WHERE c.edition_id = ? ${includeInactive ? '' : 'AND n.active = 1'}
     ORDER BY n.position, n.id`).bind(e.id));
  const winners = showWinner || includeInactive ? await computedWinners(db, e.id) : {};
  return {
    id: e.id, slug: e.slug, name: e.name, status: e.status,
    isCurrent: !!e.is_current, requireCode: !!e.require_code, resultsPublic: !!e.results_public,
    categories: cats.map((c) => ({
      id: c.id, title: c.title, description: c.description, icon: c.icon, position: c.position,
      ...(includeInactive ? { active: !!c.active } : {}),
      winner: showWinner || includeInactive ? (c.winner_name || winners[c.id] || null) : null,
      nominees: noms.filter((n) => n.category_id === c.id).map((n) => (includeInactive
        ? { id: n.id, name: n.name, photoUrl: n.photo_url, position: n.position, active: !!n.active }
        : { id: n.id, name: n.name, photoUrl: n.photo_url })),
    })),
  };
}

async function resultsPayload(db, e) {
  const cats = await all(db.prepare('SELECT * FROM categories WHERE edition_id = ? ORDER BY position, id').bind(e.id));
  const rows = await all(db.prepare(
    `SELECT n.id, n.category_id AS cid, n.name, n.active, COUNT(v.ballot_id) AS votes
     FROM nominees n JOIN categories c ON c.id = n.category_id LEFT JOIN votes v ON v.nominee_id = n.id
     WHERE c.edition_id = ? GROUP BY n.id ORDER BY votes DESC, n.position, n.id`).bind(e.id));
  const totalBallots = (await db.prepare('SELECT COUNT(*) AS c FROM ballots WHERE edition_id = ?').bind(e.id).first()).c;
  return {
    edition: { slug: e.slug, name: e.name, status: e.status },
    totalBallots,
    categories: cats.map((c) => {
      const list = rows.filter((r) => r.cid === c.id);
      const total = list.reduce((s, r) => s + r.votes, 0);
      return {
        id: c.id, title: c.title, active: !!c.active, totalVotes: total, winnerOverride: c.winner_name,
        nominees: list.map((r) => ({ id: r.id, name: r.name, active: !!r.active, votes: r.votes,
          percent: total ? Math.round((r.votes / total) * 1000) / 10 : 0 })),
      };
    }),
  };
}

async function resolveVoter(db, e, key, { create }) {
  if (!key || typeof key !== 'string') throw new HttpError(401, 'voter_required', 'Falta tu código de voto');
  const k = e.require_code ? key.trim().toUpperCase() : key.trim();
  if (k.length < 4 || k.length > 64) throw new HttpError(401, 'invalid_voter', 'Código de voto no válido');
  const find = () => db.prepare('SELECT * FROM voters WHERE edition_id = ? AND voter_key = ?').bind(e.id, k).first();
  let v = await find();
  if (!v) {
    if (e.require_code) throw new HttpError(401, 'invalid_code', 'Código de voto no válido');
    if (!create) return null;
    await db.prepare("INSERT OR IGNORE INTO voters (edition_id, voter_key, kind) VALUES (?, ?, 'token')").bind(e.id, k).run();
    v = await find();
  }
  return v;
}

// ---------------- App ----------------
const app = new Hono();

app.use('/api/*', async (c, next) => {
  const origins = (c.env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  return cors({
    origin: origins.includes('*') ? '*' : (o) => (origins.includes(o) ? o : ''),
    allowHeaders: ['Content-Type', 'X-Admin-Key', 'X-Voter-Key'],
    allowMethods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS'],
  })(c, next);
});

app.get('/api/health', (c) => c.json({ ok: true }));

app.get('/api/editions', async (c) => {
  const rows = await all(c.env.DB.prepare(
    `SELECT slug, name, status, is_current, results_public FROM editions WHERE status != 'draft' ORDER BY id DESC`));
  return c.json(rows.map((e) => ({ slug: e.slug, name: e.name, status: e.status, isCurrent: !!e.is_current, resultsPublic: !!e.results_public })));
});

app.get('/api/editions/current', async (c) => {
  const e = await c.env.DB.prepare("SELECT * FROM editions WHERE is_current = 1 AND status != 'draft' LIMIT 1").first();
  if (!e) throw notFound('No hay edición activa');
  return c.json(await editionPayload(c.env.DB, e));
});

app.get('/api/editions/:slug', async (c) => {
  const e = await getEdition(c.env.DB, c.req.param('slug'));
  if (e.status === 'draft') throw notFound('Edición no encontrada');
  return c.json(await editionPayload(c.env.DB, e));
});

app.get('/api/editions/:slug/ballot', async (c) => {
  const db = c.env.DB;
  const e = await getEdition(db, c.req.param('slug'));
  const v = await resolveVoter(db, e, c.req.header('X-Voter-Key'), { create: false });
  const b = v && await db.prepare('SELECT * FROM ballots WHERE voter_id = ?').bind(v.id).first();
  if (!b) return c.json({ hasVoted: false, votes: [] });
  const votes = await all(db.prepare('SELECT category_id AS categoryId, nominee_id AS nomineeId FROM votes WHERE ballot_id = ?').bind(b.id));
  return c.json({ hasVoted: true, updatedAt: b.updated_at, votes });
});

app.post('/api/editions/:slug/ballot', async (c) => {
  const db = c.env.DB;
  const e = await getEdition(db, c.req.param('slug'));
  if (e.status !== 'open') throw new HttpError(409, 'voting_closed', 'La votación no está abierta');
  const { voterKey, votes } = await json(c);
  if (!Array.isArray(votes) || votes.length === 0) throw bad('Envía al menos un voto en "votes"');
  if (votes.length > MAX_VOTES) throw bad('Demasiados votos');
  const seen = new Set();
  for (const v of votes) {
    if (!Number.isInteger(v?.categoryId) || !Number.isInteger(v?.nomineeId)) throw bad('Cada voto necesita categoryId y nomineeId numéricos');
    if (seen.has(v.categoryId)) throw bad(`Categoría ${v.categoryId} repetida`);
    seen.add(v.categoryId);
  }
  // Validación de todos los votos con UNA sola consulta
  const valid = await all(db.prepare(
    `SELECT n.id, n.category_id AS cid FROM nominees n JOIN categories c ON c.id = n.category_id
     WHERE c.edition_id = ? AND n.active = 1 AND c.active = 1 AND n.id IN (${marks(votes.length)})`)
    .bind(e.id, ...votes.map((v) => v.nomineeId)));
  const ok = new Set(valid.map((r) => `${r.cid}:${r.id}`));
  for (const v of votes) {
    if (!ok.has(`${v.categoryId}:${v.nomineeId}`)) throw bad(`Nominado ${v.nomineeId} no válido para la categoría ${v.categoryId}`, 'invalid_nominee');
  }
  const voter = await resolveVoter(db, e, voterKey, { create: true });
  const replaced = !!(await db.prepare('SELECT 1 AS x FROM ballots WHERE voter_id = ?').bind(voter.id).first());
  // batch = transacción atómica en D1
  await db.batch([
    db.prepare(`INSERT INTO ballots (edition_id, voter_id) VALUES (?, ?)
                ON CONFLICT(voter_id) DO UPDATE SET updated_at = datetime('now')`).bind(e.id, voter.id),
    db.prepare('DELETE FROM votes WHERE ballot_id = (SELECT id FROM ballots WHERE voter_id = ?)').bind(voter.id),
    db.prepare(`WITH v(c, n) AS (VALUES ${votes.map(() => '(?,?)').join(',')})
                INSERT INTO votes (ballot_id, category_id, nominee_id)
                SELECT b.id, v.c, v.n FROM ballots b, v WHERE b.voter_id = ?`)
      .bind(...votes.flatMap((v) => [v.categoryId, v.nomineeId]), voter.id),
  ]);
  return c.json({ ok: true, saved: votes.length, replaced }, replaced ? 200 : 201);
});

app.get('/api/editions/:slug/results', async (c) => {
  const e = await getEdition(c.env.DB, c.req.param('slug'));
  if (!e.results_public) throw new HttpError(403, 'results_hidden', 'Los resultados aún no son públicos');
  return c.json(await resultsPayload(c.env.DB, e));
});

// ======================= ADMIN =======================
const admin = new Hono();
admin.use('*', async (c, next) => {
  const given = new TextEncoder().encode(c.req.header('X-Admin-Key') || '');
  const real = new TextEncoder().encode(c.env.ADMIN_KEY || '');
  let diff = given.length ^ real.length; // comparación en tiempo constante
  for (let i = 0; i < real.length; i++) diff |= (given[i] ?? 0) ^ real[i];
  if (!real.length || diff !== 0) throw new HttpError(401, 'unauthorized', 'Clave de administración incorrecta');
  await next();
});
const nextPos = async (db, table, col, id) =>
  (await db.prepare(`SELECT COALESCE(MAX(position), -1) + 1 AS p FROM ${table} WHERE ${col} = ?`).bind(id).first()).p;

admin.get('/editions', async (c) => {
  const rows = await all(c.env.DB.prepare('SELECT * FROM editions ORDER BY id DESC'));
  return c.json(rows.map((e) => ({ slug: e.slug, name: e.name, status: e.status, isCurrent: !!e.is_current,
    requireCode: !!e.require_code, resultsPublic: !!e.results_public })));
});
admin.post('/editions', async (c) => {
  const db = c.env.DB; const b = await json(c);
  const slug = str(b.slug, 'slug', { max: 60 });
  if (!/^[a-z0-9-]+$/.test(slug)) throw bad('slug: solo minúsculas, números y guiones');
  const status = b.status || 'draft';
  if (!['draft', 'open', 'closed'].includes(status)) throw bad('status debe ser draft, open o closed');
  try {
    await db.prepare('INSERT INTO editions (slug, name, status, require_code) VALUES (?,?,?,?)')
      .bind(slug, str(b.name, 'name'), status, b.requireCode === false ? 0 : 1).run();
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) throw new HttpError(409, 'conflict', 'Ese slug ya existe');
    throw err;
  }
  return c.json(await editionPayload(db, await getEdition(db, slug), { includeInactive: true }), 201);
});
admin.get('/editions/:slug', async (c) =>
  c.json(await editionPayload(c.env.DB, await getEdition(c.env.DB, c.req.param('slug')), { includeInactive: true })));
admin.patch('/editions/:slug', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug')); const b = await json(c);
  const st = [];
  if (b.name !== undefined) st.push(db.prepare('UPDATE editions SET name = ? WHERE id = ?').bind(str(b.name, 'name'), e.id));
  if (b.status !== undefined) {
    if (!['draft', 'open', 'closed'].includes(b.status)) throw bad('status debe ser draft, open o closed');
    st.push(db.prepare('UPDATE editions SET status = ? WHERE id = ?').bind(b.status, e.id));
  }
  if (b.requireCode !== undefined) st.push(db.prepare('UPDATE editions SET require_code = ? WHERE id = ?').bind(flag(b.requireCode), e.id));
  if (b.resultsPublic !== undefined) st.push(db.prepare('UPDATE editions SET results_public = ? WHERE id = ?').bind(flag(b.resultsPublic), e.id));
  if (b.isCurrent === true) {
    st.push(db.prepare('UPDATE editions SET is_current = 0'));
    st.push(db.prepare('UPDATE editions SET is_current = 1 WHERE id = ?').bind(e.id));
  } else if (b.isCurrent === false) st.push(db.prepare('UPDATE editions SET is_current = 0 WHERE id = ?').bind(e.id));
  if (st.length) await db.batch(st);
  return c.json(await editionPayload(db, await getEdition(db, c.req.param('slug')), { includeInactive: true }));
});

admin.post('/editions/:slug/categories', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug')); const b = await json(c);
  const r = await db.prepare('INSERT INTO categories (edition_id, title, description, icon, position) VALUES (?,?,?,?,?)').bind(
    e.id, str(b.title, 'title'), str(b.description, 'description', { max: 500, required: false }) || '',
    str(b.icon, 'icon', { max: 16, required: false }) || '🏆',
    Number.isInteger(b.position) ? b.position : await nextPos(db, 'categories', 'edition_id', e.id)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});
admin.patch('/categories/:id', async (c) => {
  const db = c.env.DB; const id = intId(c.req.param('id'));
  const x = await db.prepare('SELECT * FROM categories WHERE id = ?').bind(id).first();
  if (!x) throw notFound('Categoría no encontrada');
  const b = await json(c);
  await db.prepare('UPDATE categories SET title=?, description=?, icon=?, position=?, active=?, winner_name=? WHERE id=?').bind(
    b.title !== undefined ? str(b.title, 'title') : x.title,
    b.description !== undefined ? str(b.description, 'description', { max: 500, required: false }) || '' : x.description,
    b.icon !== undefined ? str(b.icon, 'icon', { max: 16 }) : x.icon,
    Number.isInteger(b.position) ? b.position : x.position,
    b.active !== undefined ? flag(b.active) : x.active,
    b.winner !== undefined ? str(b.winner, 'winner', { required: false }) : x.winner_name, id).run();
  return c.json({ ok: true });
});
admin.delete('/categories/:id', async (c) => {
  const db = c.env.DB; const id = intId(c.req.param('id'));
  if (!(await db.prepare('SELECT 1 AS x FROM categories WHERE id = ?').bind(id).first())) throw notFound('Categoría no encontrada');
  if (await db.prepare('SELECT 1 AS x FROM votes WHERE category_id = ? LIMIT 1').bind(id).first()) {
    throw new HttpError(409, 'has_votes', 'Tiene votos: desactívala con PATCH {"active":false} en lugar de borrarla');
  }
  await db.prepare('DELETE FROM categories WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

admin.post('/categories/:id/nominees', async (c) => {
  const db = c.env.DB; const id = intId(c.req.param('id'));
  if (!(await db.prepare('SELECT 1 AS x FROM categories WHERE id = ?').bind(id).first())) throw notFound('Categoría no encontrada');
  const b = await json(c);
  const r = await db.prepare('INSERT INTO nominees (category_id, name, photo_url, position) VALUES (?,?,?,?)').bind(
    id, str(b.name, 'name'), str(b.photoUrl, 'photoUrl', { max: 500, required: false }),
    Number.isInteger(b.position) ? b.position : await nextPos(db, 'nominees', 'category_id', id)).run();
  return c.json({ id: r.meta.last_row_id }, 201);
});
admin.patch('/nominees/:id', async (c) => {
  const db = c.env.DB; const id = intId(c.req.param('id'));
  const n = await db.prepare('SELECT * FROM nominees WHERE id = ?').bind(id).first();
  if (!n) throw notFound('Nominado no encontrado');
  const b = await json(c);
  await db.prepare('UPDATE nominees SET name=?, photo_url=?, position=?, active=? WHERE id=?').bind(
    b.name !== undefined ? str(b.name, 'name') : n.name,
    b.photoUrl !== undefined ? str(b.photoUrl, 'photoUrl', { max: 500, required: false }) : n.photo_url,
    Number.isInteger(b.position) ? b.position : n.position,
    b.active !== undefined ? flag(b.active) : n.active, id).run();
  return c.json({ ok: true });
});
admin.delete('/nominees/:id', async (c) => {
  const db = c.env.DB; const id = intId(c.req.param('id'));
  if (!(await db.prepare('SELECT 1 AS x FROM nominees WHERE id = ?').bind(id).first())) throw notFound('Nominado no encontrado');
  if (await db.prepare('SELECT 1 AS x FROM votes WHERE nominee_id = ? LIMIT 1').bind(id).first()) {
    throw new HttpError(409, 'has_votes', 'Tiene votos: desactívalo con PATCH {"active":false} en lugar de borrarlo');
  }
  await db.prepare('DELETE FROM nominees WHERE id = ?').bind(id).run();
  return c.json({ ok: true });
});

// Códigos: { count: 20 } o { labels: ["Marti","Mate"] } (máx. 200 por llamada)
admin.post('/editions/:slug/codes', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug')); const b = await json(c);
  const labels = Array.isArray(b.labels) ? b.labels.map(String).slice(0, 200)
    : Array.from({ length: Math.min(Number(b.count) || 0, 200) }, () => null);
  if (!labels.length) throw bad('Envía "count" o "labels"');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const gen = () => {
    const s = Array.from(crypto.getRandomValues(new Uint8Array(8)), (x) => alphabet[x % alphabet.length]).join('');
    return `${s.slice(0, 4)}-${s.slice(4)}`;
  };
  const out = labels.map((label) => ({ code: gen(), label }));
  const st = [];
  for (let i = 0; i < out.length; i += 40) { // 2 parámetros por fila => 40 filas = 80 < 100
    const chunk = out.slice(i, i + 40);
    st.push(db.prepare(`INSERT INTO voters (edition_id, voter_key, label, kind) VALUES ${chunk.map(() => `(${e.id},?,?,'code')`).join(',')}`)
      .bind(...chunk.flatMap((x) => [x.code, x.label])));
  }
  await db.batch(st);
  return c.json(out, 201);
});
admin.get('/editions/:slug/codes', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug'));
  const rows = await all(db.prepare(
    `SELECT v.voter_key AS code, v.label, v.kind, (b.id IS NOT NULL) AS hasVoted, b.updated_at AS votedAt
     FROM voters v LEFT JOIN ballots b ON b.voter_id = v.id WHERE v.edition_id = ? ORDER BY v.id`).bind(e.id));
  return c.json(rows.map((r) => ({ ...r, hasVoted: !!r.hasVoted })));
});
admin.get('/editions/:slug/results', async (c) =>
  c.json(await resultsPayload(c.env.DB, await getEdition(c.env.DB, c.req.param('slug')))));
admin.get('/editions/:slug/export.csv', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug'));
  const rows = await all(db.prepare(
    `SELECT COALESCE(vt.label, vt.voter_key) AS voter, c.title AS category, n.name AS nominee, b.updated_at AS at
     FROM votes v JOIN ballots b ON b.id = v.ballot_id JOIN voters vt ON vt.id = b.voter_id
     JOIN categories c ON c.id = v.category_id JOIN nominees n ON n.id = v.nominee_id
     WHERE b.edition_id = ? ORDER BY c.position, n.name, voter`).bind(e.id));
  const esc = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const csv = ['voter,category,nominee,updated_at', ...rows.map((r) => [r.voter, r.category, r.nominee, r.at].map(esc).join(','))].join('\n');
  return new Response(csv, { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
});
admin.delete('/editions/:slug/ballots', async (c) => {
  const db = c.env.DB; const e = await getEdition(db, c.req.param('slug'));
  await db.batch([
    db.prepare('DELETE FROM votes WHERE ballot_id IN (SELECT id FROM ballots WHERE edition_id = ?)').bind(e.id),
    db.prepare('DELETE FROM ballots WHERE edition_id = ?').bind(e.id),
  ]);
  return c.json({ ok: true });
});
app.route('/api/admin', admin);

app.notFound((c) => c.json({ error: { code: 'not_found', message: 'Ruta no encontrada' } }, 404));
app.onError((err, c) => {
  const status = err.status || 500;
  if (status === 500) console.error(err);
  // hono's own errors (p. ej. 404/405) traen .status; los nuestros también
  return c.json({ error: { code: err.code || (status === 500 ? 'internal' : 'error'), message: status === 500 ? 'Error interno' : err.message } }, status);
});

export default app;
