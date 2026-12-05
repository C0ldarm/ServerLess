import { test, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { SQSClient } from '@aws-sdk/client-sqs';
import { ddb } from '../src/lib/db.js';
import { handler as worker } from '../src/worker.js';
import { enqueue } from '../src/tasks.js';

const record = (id, task, receiveCount = '1') => ({
  messageId: id,
  body: typeof task === 'string' ? task : JSON.stringify({ orgId: 'demo', ...task }),
  attributes: { ApproximateReceiveCount: receiveCount },
  eventSourceARN: 'arn:aws:sqs:us-east-1:000000000000:lab6-api-dev-tasks',
});

function ccf() {
  const err = new Error('The conditional request failed');
  err.name = 'ConditionalCheckFailedException';
  return err;
}

afterEach(() => mock.restoreAll());

test('worker: 3 справні + 1 з fail -> у batchItemFailures лише невдале', async () => {
  const puts = [];
  mock.method(ddb, 'send', async (cmd) => { puts.push(cmd.input.Item.SK); return {}; });
  const res = await worker({ Records: [
    record('m1', { taskId: 'ok-1', title: 'завдання 1' }),
    record('m2', { taskId: 'ok-2', title: 'завдання 2' }),
    record('m3', { taskId: 'bad-1', title: 'please fail' }),
    record('m4', { taskId: 'ok-3', title: 'завдання 3' }),
  ] });
  assert.deepEqual(res, { batchItemFailures: [{ itemIdentifier: 'm3' }] });
  assert.deepEqual(puts, ['TASK#ok-1', 'TASK#ok-2', 'TASK#ok-3']);
});

test('worker: ConditionalCheckFailedException — це дубль, тобто успіх', async () => {
  mock.method(ddb, 'send', async () => { throw ccf(); });
  const res = await worker({ Records: [record('m1', { taskId: 'ok-1', title: 'x' }, '2')] });
  assert.deepEqual(res, { batchItemFailures: [] });
});

test('worker: інша помилка DynamoDB не ковтається і йде на повтор', async () => {
  mock.method(ddb, 'send', async () => {
    const err = new Error('throughput exceeded');
    err.name = 'ProvisionedThroughputExceededException';
    throw err;
  });
  const res = await worker({ Records: [record('m1', { taskId: 'ok-1', title: 'x' })] });
  assert.deepEqual(res, { batchItemFailures: [{ itemIdentifier: 'm1' }] });
});

test('worker: зламане тіло повідомлення -> повтор без запису в таблицю', async () => {
  const send = mock.method(ddb, 'send', async () => ({}));
  const res = await worker({ Records: [record('m1', '{not json'), record('m2', '{"title":"no ids"}')] });
  assert.deepEqual(res.batchItemFailures.map((f) => f.itemIdentifier), ['m1', 'm2']);
  assert.equal(send.mock.callCount(), 0);
});

test('enqueue: priority=high іде в чергу tasks-high, відповідь 202', async () => {
  process.env.QUEUE_URL = 'https://sqs/normal';
  process.env.QUEUE_HIGH_URL = 'https://sqs/high';
  const sent = [];
  mock.method(SQSClient.prototype, 'send', async (cmd) => { sent.push(cmd.input); return { MessageId: 'mid-1' }; });
  const high = await enqueue({ pathParameters: { orgId: 'demo' },
    body: JSON.stringify({ taskId: 't1', title: 'терміново', priority: 'high' }) });
  const normal = await enqueue({ pathParameters: { orgId: 'demo' },
    body: JSON.stringify({ taskId: 't2', title: 'звичайне' }) });
  assert.equal(high.statusCode, 202);
  assert.equal(normal.statusCode, 202);
  assert.deepEqual(sent.map((s) => s.QueueUrl), ['https://sqs/high', 'https://sqs/normal']);
  const body = JSON.parse(sent[1].MessageBody);
  assert.equal(body.priority, 'normal');
  assert.ok(body.enqueuedAt);
});

test('enqueue: невідомий priority або без title -> 422, у чергу нічого не йде', async () => {
  const send = mock.method(SQSClient.prototype, 'send', async () => ({ MessageId: 'x' }));
  const res = await enqueue({ pathParameters: { orgId: 'demo' },
    body: JSON.stringify({ taskId: 't1', priority: 'urgent' }) });
  assert.equal(res.statusCode, 422);
  assert.deepEqual(JSON.parse(res.body).errors,
    ['title is required', 'priority must be one of: normal, high']);
  assert.equal(send.mock.callCount(), 0);
});
