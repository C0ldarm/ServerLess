import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateUser, validateOrg, validateVersion } from '../src/lib/validate.js';
import { json, parseBody, withErrors } from '../src/lib/http.js';
import { unprocessable } from '../src/lib/errors.js';
import { encodeToken, decodeToken, parseLimit, DEFAULT_LIMIT } from '../src/lib/pagination.js';
import { handler as authorize } from '../src/authorizer.js';

// --- validate.js ---

test('validateUser: коректний користувач не має помилок', () => {
  assert.deepEqual(validateUser({ userId: 'u1', name: 'Іван', email: 'ivan@example.com' }), []);
});

test('validateUser: відсутні поля дають по помилці на кожне', () => {
  const errors = validateUser({});
  assert.equal(errors.length, 3);
  assert.ok(errors.includes('userId is required'));
  assert.ok(errors.includes('email is not valid'));
});

test('validateUser: ім\'я довше 100 символів і email без домену відхиляються', () => {
  const errors = validateUser({ userId: 'u1', name: 'x'.repeat(101), email: 'ivan@' });
  assert.deepEqual(errors, ['name is required, max 100 chars', 'email is not valid']);
});

test('validateOrg: перевіряє orgId, name і довжину description', () => {
  assert.deepEqual(validateOrg({ orgId: '42', name: 'Кафедра ПЗ' }), []);
  assert.deepEqual(validateOrg({ orgId: 'a b', name: ' ' }),
    ['orgId must be 1-64 chars [A-Za-z0-9_-]', 'name is required, max 100 chars']);
  assert.deepEqual(validateOrg({ orgId: '42', name: 'n', description: 'd'.repeat(501) }),
    ['description must be a string, max 500 chars']);
});

test('validateVersion: лише додатне ціле число', () => {
  assert.deepEqual(validateVersion(1), []);
  for (const bad of [undefined, 0, -1, 1.5, '1']) assert.equal(validateVersion(bad).length, 1);
});

// --- http.js ---

test('parseBody: розбирає JSON і base64-тіло', () => {
  assert.deepEqual(parseBody({ body: '{"a":1}' }), { a: 1 });
  const b64 = Buffer.from('{"name":"Кафедра"}').toString('base64');
  assert.deepEqual(parseBody({ body: b64, isBase64Encoded: true }), { name: 'Кафедра' });
  assert.deepEqual(parseBody({}), {});
});

test('parseBody: некоректний JSON дає помилку 400', () => {
  assert.throws(() => parseBody({ body: '{oops' }), (e) => e.statusCode === 400);
  assert.throws(() => parseBody({ body: '[1,2]' }), (e) => e.statusCode === 400);
});

test('json: формує відповідь із content-type', () => {
  const res = json(201, { ok: true });
  assert.equal(res.statusCode, 201);
  assert.equal(res.headers['content-type'], 'application/json');
  assert.equal(res.body, '{"ok":true}');
});

test('withErrors: HttpError -> свій код, інший виняток -> 500 без подробиць', async () => {
  const r422 = await withErrors(async () => { throw unprocessable(['bad']); })({});
  assert.equal(r422.statusCode, 422);
  assert.deepEqual(JSON.parse(r422.body).errors, ['bad']);
  const r500 = await withErrors(async () => { throw new Error('secret detail'); })({});
  assert.equal(r500.statusCode, 500);
  assert.ok(!r500.body.includes('secret detail'));
});

// --- pagination.js ---

const LEK = { PK: 'ORG#42', SK: 'USER#u2', LSI1SK: 'USER#2026-12-05T10:00:00.000Z#u2' };

test('nextToken: LastEvaluatedKey кодується і декодується без втрат', () => {
  const token = encodeToken(LEK);
  assert.match(token, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decodeToken(token, '42'), LEK);
  assert.equal(encodeToken(undefined), null);
  assert.equal(decodeToken(undefined, '42'), undefined);
});

test('nextToken: чужа організація або сміття -> 400', () => {
  assert.throws(() => decodeToken(encodeToken(LEK), '43'), (e) => e.statusCode === 400);
  assert.throws(() => decodeToken('not-a-token', '42'), (e) => e.statusCode === 400);
  const extra = encodeToken({ ...LEK, admin: 'x' });
  assert.throws(() => decodeToken(extra, '42'), (e) => e.statusCode === 400);
});

test('limit: за замовчуванням 10, поза межами 1..100 -> 422', () => {
  assert.equal(parseLimit(undefined), DEFAULT_LIMIT);
  assert.equal(parseLimit('2'), 2);
  for (const bad of ['0', '101', 'abc', '1.5']) {
    assert.throws(() => parseLimit(bad), (e) => e.statusCode === 422);
  }
});

// --- authorizer.js ---

test('authorizer: правильний Bearer-токен пропускається', async () => {
  process.env.API_TOKEN = 'secret-token';
  assert.deepEqual(await authorize({ headers: { authorization: 'Bearer secret-token' } }),
    { isAuthorized: true });
});

test('authorizer: неправильний, відсутній або не-Bearer токен відхиляється', async () => {
  process.env.API_TOKEN = 'secret-token';
  for (const headers of [{ authorization: 'Bearer wrong' }, {}, { authorization: 'secret-token' }]) {
    assert.deepEqual(await authorize({ headers }), { isAuthorized: false });
  }
});
