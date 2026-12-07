const test = require('node:test');
const assert = require('node:assert');
const { openDb } = require('../src/db');
const { createApp } = require('../src/app');
const { seed } = require('../src/seed');

const ADMIN = 'clave-de-admin-de-prueba';
let server, base, db;
test.before(async () => {
  db = openDb(':memory:'); seed(db);
  const app = createApp(db, { adminKey: ADMIN, allowedOrigins: '*' });
  await new Promise((r) => { server = app.listen(0, r); });
  base = `http://localhost:${server.address().port}/api`;
});
test.after(() => server.close());

const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text };
};
const admin = (m, p, b) => call(m, p, b, { 'X-Admin-Key': ADMIN });

test('edición actual trae 14 categorías con 4 nominados y sin ganadores', async () => {
  const r = await call('GET', '/editions/current');
  assert.equal(r.status, 200);
  assert.equal(r.body.categories.length, 14);
  assert.equal(r.body.categories[0].nominees.length, 4);
  assert.equal(r.body.categories[0].winner, null);
});

test('ediciones anteriores muestran ganadores', async () => {
  const r = await call('GET', '/editions/primera-edicion');
  assert.equal(r.body.categories[0].winner, 'Marti');
});

test('admin protegido', async () => {
  assert.equal((await call('GET', '/admin/editions')).status, 401);
  assert.equal((await admin('GET', '/admin/editions')).status, 200);
});

test('flujo de votación con código, reemplazo y resultados', async () => {
  const codes = (await admin('POST', '/admin/editions/tercera-edicion/codes', { labels: ['Ana', 'Bea'] })).body;
  assert.equal(codes.length, 2);
  const ed = (await call('GET', '/editions/current')).body;
  const [c1, c2] = ed.categories;

  assert.equal((await call('POST', '/editions/tercera-edicion/ballot', { voterKey: 'XXXX-XXXX', votes: [{ categoryId: c1.id, nomineeId: c1.nominees[0].id }] })).status, 401);
  // nominado de otra categoría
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
});

test('el contenido cambia sin romper votos: no se borra con votos, se desactiva', async () => {
  const ed = (await admin('GET', '/admin/editions/tercera-edicion')).body;
  const nom = ed.categories[0].nominees.find((n) => n.name === 'Nominado 3');
  assert.equal((await admin('DELETE', `/admin/nominees/${nom.id}`)).status, 409);
  assert.equal((await admin('PATCH', `/admin/nominees/${nom.id}`, { active: false })).status, 200);
  const pub = (await call('GET', '/editions/current')).body;
  assert.equal(pub.categories[0].nominees.length, 3);
  const add = await admin('POST', `/admin/categories/${ed.categories[0].id}/nominees`, { name: 'Persona real' });
  assert.equal(add.status, 201);
});

test('votación cerrada rechaza votos y modo abierto (sin código) funciona con token', async () => {
  await admin('PATCH', '/admin/editions/tercera-edicion', { requireCode: false });
  const ed = (await call('GET', '/editions/current')).body;
  const c = ed.categories[3];
  const r = await call('POST', '/editions/tercera-edicion/ballot', { voterKey: 'token-aleatorio-123456', votes: [{ categoryId: c.id, nomineeId: c.nominees[0].id }] });
  assert.equal(r.status, 201);
  await admin('PATCH', '/admin/editions/tercera-edicion', { status: 'closed' });
  const r2 = await call('POST', '/editions/tercera-edicion/ballot', { voterKey: 'token-aleatorio-123456', votes: [{ categoryId: c.id, nomineeId: c.nominees[1].id }] });
  assert.equal(r2.status, 409);
});
