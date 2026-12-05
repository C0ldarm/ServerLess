import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient } from '@aws-sdk/lib-dynamodb';

// Клієнт створюється один раз на середовище виконання, поза хендлером.
const client = new DynamoDBClient({});
export const ddb = DynamoDBDocumentClient.from(client, {
  marshallOptions: { removeUndefinedValues: true },
});
export const TABLE = process.env.TABLE_NAME;

// Ключі елементів однотабличної моделі (див. README, розділ «Модель даних»).
export const orgKey = (orgId) => ({ PK: `ORG#${orgId}`, SK: `ORG#${orgId}` });
export const userKey = (orgId, userId) => ({ PK: `ORG#${orgId}`, SK: `USER#${userId}` });
export const orgNameLockKey = (name) => ({ PK: `ORGNAME#${name.trim().toLowerCase()}`, SK: 'LOCK' });
export const emailLockKey = (email) => ({ PK: `EMAIL#${email.trim().toLowerCase()}`, SK: 'LOCK' });
export const createdSortKey = (createdAt, userId) => `USER#${createdAt}#${userId}`;

export const USERS_BY_CREATED_INDEX = 'ByCreated';

// Причина відмови i-ї умови транзакції (TransactionCanceledException).
export function cancelledAt(err, index) {
  return err?.CancellationReasons?.[index]?.Code === 'ConditionalCheckFailed';
}
