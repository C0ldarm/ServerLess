// Інтеграційні тести проти розгорнутого стека.
// Потрібні змінні API_URL і API_TOKEN (npm test підхоплює їх із файла .env).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const API = process.env.API_URL;
const TOKEN = process.env.API_TOKEN;
const skip = !API || !TOKEN ? 'API_URL або API_TOKEN не задано' : false;

const run = `it${Date.now().toString(36)}`; // унікальний префікс прогону: тести можна повторювати

async function call(method, path, body, { auth = true } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (auth) headers.authorization = `Bearer ${TOKEN}`;
  const res = await fetch(`${API}${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

test('integration: без токена шлюз повертає 401', { skip }, async () => {
  const res = await call('POST', '/organizations', {}, { auth: false });
  assert.equal(res.status, 401);
});

test('integration: створення організації 201, повтор 409, читання 200', { skip }, async () => {
  const org = { orgId: `${run}-org`, name: `Org ${run}`, description: 'integration' };
  assert.equal((await call('POST', '/organizations', org)).status, 201);
  assert.equal((await call('POST', '/organizations', org)).status, 409);
  const got = await call('GET', `/organizations/${org.orgId}`);
  assert.equal(got.status, 200);
  assert.equal(got.body.name, org.name);
  assert.deepEqual(got.body.users, []);
});

test('integration: користувач 201, зайнятий email 409, неіснуюча організація 404', { skip }, async () => {
  const orgId = `${run}-u`;
  await call('POST', '/organizations', { orgId, name: `Org users ${run}` });
  const user = { userId: 'u1', name: 'Іван', email: `${run}@example.com` };
  assert.equal((await call('POST', `/organizations/${orgId}/users`, user)).status, 201);
  const dup = await call('POST', `/organizations/${orgId}/users`, { ...user, userId: 'u2' });
  assert.equal(dup.status, 409);
  const missing = await call('POST', `/organizations/${run}-missing/users`, { ...user, userId: 'u3', email: `x${run}@example.com` });
  assert.equal(missing.status, 404);
});

test('integration: оптимістичне блокування — стара version дає 409', { skip }, async () => {
  const orgId = `${run}-lock`;
  await call('POST', '/organizations', { orgId, name: `Org lock ${run}` });
  await call('POST', `/organizations/${orgId}/users`, { userId: 'u1', name: 'Іван', email: `lock${run}@example.com` });
  const upd = { name: 'Іван Петрович', email: `lock${run}@example.com`, version: 1 };
  const first = await call('PUT', `/organizations/${orgId}/users/u1`, upd);
  assert.equal(first.status, 200);
  assert.equal(first.body.version, 2);
  assert.equal((await call('PUT', `/organizations/${orgId}/users/u1`, upd)).status, 409);
});

test('integration: пагінація limit=2 у порядку створення', { skip }, async () => {
  const orgId = `${run}-page`;
  await call('POST', '/organizations', { orgId, name: `Org page ${run}` });
  for (const id of ['c', 'a', 'b']) {
    await call('POST', `/organizations/${orgId}/users`, { userId: id, name: id, email: `${id}${run}@example.com` });
  }
  const p1 = await call('GET', `/organizations/${orgId}/users?limit=2`);
  assert.equal(p1.status, 200);
  assert.deepEqual(p1.body.users.map((u) => u.userId), ['c', 'a']);
  assert.ok(p1.body.nextToken);
  const p2 = await call('GET', `/organizations/${orgId}/users?limit=2&nextToken=${p1.body.nextToken}`);
  assert.deepEqual(p2.body.users.map((u) => u.userId), ['b']);
  assert.equal(p2.body.nextToken, null);
});
