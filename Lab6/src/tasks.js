import { SQSClient, SendMessageCommand } from '@aws-sdk/client-sqs';
import { json, parseBody, log, withErrors } from './lib/http.js';
import { unprocessable } from './lib/errors.js';

const sqs = new SQSClient({});   // поза хендлером

export const PRIORITIES = ['normal', 'high'];
export const MAX_WORK_MS = 1000;

// Варіант 1: черга обирається за полем priority.
export function queueFor(priority) {
  return priority === 'high' ? process.env.QUEUE_HIGH_URL : process.env.QUEUE_URL;
}

export function validateTask(input) {
  const errors = [];
  if (!input.taskId) errors.push('taskId is required');
  if (!input.title) errors.push('title is required');
  if (input.priority !== undefined && !PRIORITIES.includes(input.priority)) {
    errors.push(`priority must be one of: ${PRIORITIES.join(', ')}`);
  }
  if (input.workMs !== undefined
      && !(Number.isInteger(input.workMs) && input.workMs >= 0 && input.workMs <= MAX_WORK_MS)) {
    errors.push(`workMs must be an integer from 0 to ${MAX_WORK_MS}`);
  }
  return errors;
}

// POST /organizations/{orgId}/tasks — завдання прийняте до виконання: 202, а не 201.
export const enqueue = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const input = parseBody(event);

  const errors = validateTask(input);
  if (errors.length) throw unprocessable(errors);

  const priority = input.priority ?? 'normal';
  const body = {
    orgId, taskId: input.taskId, title: input.title, priority,
    workMs: input.workMs,
    enqueuedAt: new Date().toISOString(),
  };

  const res = await sqs.send(new SendMessageCommand({
    QueueUrl: queueFor(priority),
    MessageBody: JSON.stringify(body),
  }));

  log('INFO', 'task enqueued',
      { orgId, taskId: input.taskId, priority, messageId: res.MessageId });
  return json(202, { accepted: true, priority, messageId: res.MessageId });
});
