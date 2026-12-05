import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE } from './lib/db.js';
import { log } from './lib/http.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Ім'я черги з ARN джерела: arn:aws:sqs:<region>:<account>:<name>
const queueName = (arn) => String(arn ?? '').split(':').pop();

/** Обробка одного повідомлення.
 *  Кидає виняток лише тоді, коли повідомлення треба повторити. */
export async function processRecord(record) {
  const task = JSON.parse(record.body);
  if (!task.orgId || !task.taskId) throw new Error('message has no orgId or taskId');

  // Повільне завдання для експерименту частини G
  if (String(task.title).startsWith('slow')) {
    await sleep(8000);   // 8 секунд
  }

  // Керований збій для експериментів частини F
  if (String(task.title).toLowerCase().includes('fail')) {
    throw new Error('synthetic failure requested by title');
  }

  // Імітація тривалості роботи для вимірювання затримки (варіант 1)
  if (task.workMs) await sleep(Math.min(Number(task.workMs), 1000));

  const receiveCount = Number(record.attributes.ApproximateReceiveCount);
  try {
    await ddb.send(new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `ORG#${task.orgId}`,
        SK: `TASK#${task.taskId}`,
        type: 'TASK',
        ...task,
        queue: queueName(record.eventSourceARN),
        messageId: record.messageId,
        processedAt: new Date().toISOString(),
        receiveCount,
      },
      // Ідемпотентність: повтор не створює дубля
      ConditionExpression: 'attribute_not_exists(SK)',
    }));
    log('INFO', 'task processed', { taskId: task.taskId, messageId: record.messageId,
      queue: queueName(record.eventSourceARN), receiveCount });
  } catch (err) {
    if (err.name !== 'ConditionalCheckFailedException') throw err;
    // Це вже оброблено раніше – теж успіх.
    log('INFO', 'duplicate ignored', { taskId: task.taskId, messageId: record.messageId, receiveCount });
  }
}

export const handler = async (event) => {
  const batchItemFailures = [];

  for (const record of event.Records) {
    try {
      await processRecord(record);
    } catch (err) {
      log('ERROR', 'task failed',
          { messageId: record.messageId,
            receiveCount: record.attributes?.ApproximateReceiveCount,
            detail: err.message });
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }

  return { batchItemFailures };
};
