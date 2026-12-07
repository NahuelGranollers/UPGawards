import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import app from '../src/index.js';
import { FakeD1 } from './d1-shim.js';

const ADMIN = 'clave-de-admin-de-prueba';
const DB = new FakeD1();
DB.exec(readFileSync(new URL('../seed.sql', import.meta.url), 'utf8'));
DB.exec(readFileSync(new URL('../seed.sql', import.meta.url), 'utf8')); // el seed es repetible
const env = { DB, ADMIN_KEY: ADMIN, ALLOWED_ORIGINS: 'https://tu-usuario.github.io' };

const call = async (method, path, body, headers = {}) => {
  const r = await app.fetch(new Request('http://x/api' + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }), env);
  const text = await r.text();
  let parsed = text; try { parsed = JSON.parse(text); } catch {}
  return { status: r.status, body: parsed, headers: r.headers };
};
const admin = (m, p, b) => call(m, p, b, { 'X-Admin-Key': ADMIN });

test('seed repetido no duplica y la edición actual trae 14 categorías con 4 nominados', async () => {
  const r = await call('GET', '/editions/current');
  assert.equal(r.status, 200);
  assert.equal(r.body.categories.length, 14);
  assert.equal(r.body.categories[0].nominees.length, 4);
  assert.equal(r.body.categories[0].winner, null);
});

test('CORS: solo el origen permitido', async () => {
  const ok = await call('GET', '/health', null, { Origin: 'https://tu-usuario.github.io' });
  assert.equal(ok.headers.get('access-control-allow-origin'), 'https://tu-usuario.github.io');
  const no = await call('GET', '/health', null, { Origin: 'https://malo.com' });
  assert.ok(!no.headers.get('access-control-allow-origin'));
});

test('ediciones anteriores muestran ganadores', async () => {
  const r = await call('GET', '/editions/primera-edicion');
  assert.equal(r.body.categories[0].winner, 'Marti');
});

test('admin protegido', async () => {
  assert.equal((await call('GET', '/admin/editions')).status, 401);
  assert.equal((await call('GET', '/admin/editions', null, { 'X-Admin-Key': 'incorrecta' })).status, 401);
  assert.equal((await admin('GET', '/admin/editions')).status, 200);
});

test('flujo de votación con código, reemplazo y resultados', async () => {
  const codes = (await admin('POST', '/admin/editions/tercera-edicion/codes', { labels: ['Ana', 'Bea'] })).body;
  assert.equal(codes.length, 2);
  const ed = (await call('GET', '/editions/current')).body;
  const [c1, c2] = ed.categories;

  assert.equal((await call('POST', '/editions/tercera-edicion/ballot', { voterKey: 'XXXX-XXXX', votes: [{ categoryId: c1.id, nomineeId: c1.nominees[0].id }] })).status, 401);
  assert.equal((await call('POST', '/editions/tercera-edicion/ballot', { voterKey: codes[0].code, votes: [{ categoryId: c1.id, nomineeId: c2.nominees[0].id }] })).status, 400);

  let r = await call('POST', '/editions/tercera-edicion/ballot', { voterKey: codes[0].code.toLowerCase(), votes: [{ categoryId: c1.id, nomineeId: c1.nominees[0].id }, { categoryId: c2.id, nomineeId: c2.nominees[1].id }] });
  assert.equal(r.status, 201);
  r = await call('POST', '/editions/tercera-edicion/ballot', { voterKey: codes[0].code, votes: [{ categoryId: c1.id, nomineeId: c1.nominees[2].id }] });
  assert.equal(r.status, 200); assert.equal(r.body.replaced, true);
  await call('POST', '/editions/tercera-edicion/ballot', { voterKey: codes[1].code, votes: [{ categoryId: c1.id, nomineeId: c1.nominees[2].id }] });

  const mine = await call('GET', '/editions/tercera-edicion/ballot', null, { 'X-Voter-Key': codes[0].code });
  assert.equal(mine.body.votes.length, 1);

  assert.equal((await call('GET', '/editions/tercera-edicion/results')).status, 403);
  const res = (await admin('GET', '/admin/editions/tercera-edicion/results')).body;
  assert.equal(res.totalBallots, 2);
  assert.equal(res.categories[0].nominees[0].votes, 2);
  assert.match((await admin('GET', '/admin/editions/tercera-edicion/export.csv')).body, /"Ana","Estafador/);
  const list = (await admin('GET', '/admin/editions/tercera-edicion/codes')).body;
  assert.equal(list.filter((x) => x.hasVoted).length, 2);
});

test('papeleta completa de 14 votos', async () => {
  const code = (await admin('POST', '/admin/editions/tercera-edicion/codes', { count: 1 })).body[0].code;
  const ed = (await call('GET', '/editions/current')).body;
  const votes = ed.categories.map((c) => ({ categoryId: c.id, nomineeId: c.nominees[0].id }));
  const r = await call('POST', '/editions/tercera-edicion/ballot', { voterKey: code, votes });
  assert.equal(r.status, 201); assert.equal(r.body.saved, 14);
  assert.equal((await call('GET', '/editions/tercera-edicion/ballot', null, { 'X-Voter-Key': code })).body.votes.length, 14);
});

test('el contenido cambia sin romper votos: no se borra con votos, se desactiva', async () => {
  const ed = (await admin('GET', '/admin/editions/tercera-edicion')).body;
  const nom = ed.categories[0].nominees.find((n) => n.name === 'Nominado 3');
  assert.equal((await admin('DELETE', `/admin/nominees/${nom.id}`)).status, 409);
  assert.equal((await admin('PATCH', `/admin/nominees/${nom.id}`, { active: false })).status, 200);
  assert.equal((await call('GET', '/editions/current')).body.categories[0].nominees.length, 3);
  assert.equal((await admin('POST', `/admin/categories/${ed.categories[0].id}/nominees`, { name: 'Persona real' })).status, 201);
  const cat = await admin('POST', '/admin/editions/tercera-edicion/categories', { title: 'Nueva', icon: '⚽' });
  assert.equal(cat.status, 201);
  assert.equal((await admin('DELETE', `/admin/categories/${cat.body.id}`)).status, 200);
});

test('nueva edición, is_current exclusivo y borrado de votos', async () => {
  assert.equal((await admin('POST', '/admin/editions', { slug: 'cuarta-edicion', name: 'Cuarta' })).status, 201);
  assert.equal((await admin('POST', '/admin/editions', { slug: 'cuarta-edicion', name: 'Cuarta' })).status, 409);
  await admin('PATCH', '/admin/editions/cuarta-edicion', { status: 'open', isCurrent: true });
  assert.equal((await call('GET', '/editions/current')).body.slug, 'cuarta-edicion');
  await admin('PATCH', '/admin/editions/tercera-edicion', { isCurrent: true });
  assert.equal((await call('GET', '/editions/current')).body.slug, 'tercera-edicion');
  assert.equal((await admin('DELETE', '/admin/editions/tercera-edicion/ballots')).status, 200);
  assert.equal((await admin('GET', '/admin/editions/tercera-edicion/results')).body.totalBallots, 0);
});

test('votación cerrada rechaza votos; modo abierto (sin código) funciona con token', async () => {
  await admin('PATCH', '/admin/editions/tercera-edicion', { requireCode: false });
  const ed = (await call('GET', '/editions/current')).body;
  const c = ed.categories[3];
  const body = (i) => ({ voterKey: 'token-aleatorio-123456', votes: [{ categoryId: c.id, nomineeId: c.nominees[i].id }] });
  assert.equal((await call('POST', '/editions/tercera-edicion/ballot', body(0))).status, 201);
  await admin('PATCH', '/admin/editions/tercera-edicion', { status: 'closed', resultsPublic: true });
  assert.equal((await call('POST', '/editions/tercera-edicion/ballot', body(1))).status, 409);
  const closed = (await call('GET', '/editions/tercera-edicion')).body;
  assert.equal(closed.categories[3].winner, c.nominees[0].name); // ganador calculado
  assert.equal((await call('GET', '/editions/tercera-edicion/results')).status, 200);
});
