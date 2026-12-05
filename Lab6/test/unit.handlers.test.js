import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { ddb } from '../src/lib/db.js';
import * as orgs from '../src/organizations.js';
import * as users from '../src/users.js';

// Виклики DynamoDB підміняються заглушкою: тести працюють без хмари.
function stubDdb(impl) {
  const calls = [];
  mock.method(ddb, 'send', async (cmd) => {
    calls.push(cmd);
    return impl(cmd, calls.length);
  });
  return calls;
}

function cancelled(...codes) {
  const err = new Error('Transaction cancelled');
  err.name = 'TransactionCanceledException';
  err.CancellationReasons = codes.map((Code) => ({ Code }));
  return err;
}

const req = (body, pathParameters = {}, queryStringParameters) => ({
  body: body === undefined ? undefined : JSON.stringify(body),
  pathParameters,
  queryStringParameters,
});

afterEach(() => mock.restoreAll());

test('createOrg: 201 і транзакція з двох умовних Put (організація + замок назви)', async () => {
  const calls = stubDdb(() => ({}));
  const res = await orgs.create(req({ orgId: '42', name: 'Кафедра ПЗ', description: 'тест' }));
  assert.equal(res.statusCode, 201);
  const items = calls[0].input.TransactItems;
  assert.equal(items.length, 2);
  assert.equal(items[0].Put.Item.PK, 'ORG#42');
  assert.equal(items[1].Put.Item.PK, 'ORGNAME#кафедра пз');
  assert.ok(items.every((i) => i.Put.ConditionExpression === 'attribute_not_exists(PK)'));
});

test('createOrg: відмова умови замка назви -> 409 "name already exists"', async () => {
  stubDdb(() => { throw cancelled('None', 'ConditionalCheckFailed'); });
  const res = await orgs.create(req({ orgId: '43', name: 'Кафедра ПЗ' }));
  assert.equal(res.statusCode, 409);
  assert.equal(JSON.parse(res.body).error, 'name already exists');
});

test('createOrg: зламаний JSON -> 400, DynamoDB не викликається', async () => {
  const calls = stubDdb(() => ({}));
  const res = await orgs.create({ body: '{"orgId":' });
  assert.equal(res.statusCode, 400);
  assert.equal(calls.length, 0);
});

test('createUser: організації немає (умова 0) -> 404', async () => {
  stubDdb(() => { throw cancelled('ConditionalCheckFailed', 'None', 'None'); });
  const res = await users.create(req({ userId: 'u1', name: 'Іван', email: 'i@ex.com' }, { orgId: 'nope' }));
  assert.equal(res.statusCode, 404);
});

test('createUser: email зайнятий (умова 2) -> 409, email нормалізується', async () => {
  const calls = stubDdb(() => { throw cancelled('None', 'None', 'ConditionalCheckFailed'); });
  const res = await users.create(req({ userId: 'u2', name: 'Петро', email: 'Ivan@Ex.com' }, { orgId: '42' }));
  assert.equal(res.statusCode, 409);
  assert.equal(JSON.parse(res.body).error, 'email already exists');
  assert.equal(calls[0].input.TransactItems[2].Put.Item.PK, 'EMAIL#ivan@ex.com');
});

test('updateUser: застаріла version -> 409 без запису в таблицю', async () => {
  const calls = stubDdb(() => ({ Item: { PK: 'ORG#42', SK: 'USER#u1', email: 'i@ex.com', version: 3 } }));
  const res = await users.update(req({ name: 'Іван', email: 'i@ex.com', version: 2 }, { orgId: '42', userId: 'u1' }));
  assert.equal(res.statusCode, 409);
  assert.equal(calls.length, 1); // лише GetItem
});

test('listUsers: Query по LSI з limit і nextToken у base64', async () => {
  const lek = { PK: 'ORG#42', SK: 'USER#u2', LSI1SK: 'USER#2026-12-05T10:00:00.000Z#u2' };
  const calls = stubDdb(() => ({
    Items: [{ userId: 'u1', name: 'A', email: 'a@ex.com', version: 1 },
            { userId: 'u2', name: 'B', email: 'b@ex.com', version: 1 }],
    LastEvaluatedKey: lek,
  }));
  const res = await users.list(req(undefined, { orgId: '42' }, { limit: '2' }));
  assert.equal(res.statusCode, 200);
  const body = JSON.parse(res.body);
  assert.deepEqual(body.users.map((u) => u.userId), ['u1', 'u2']);
  assert.deepEqual(JSON.parse(Buffer.from(body.nextToken, 'base64url').toString()), lek);
  const input = calls[0].input;
  assert.equal(input.IndexName, 'ByCreated');
  assert.equal(input.Limit, 2);
  assert.equal(input.ScanIndexForward, true);
});
