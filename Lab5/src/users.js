import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import {
  ddb, TABLE, orgKey, userKey, emailLockKey, createdSortKey, cancelledAt, USERS_BY_CREATED_INDEX,
} from './lib/db.js';
import { json, parseBody, log, withErrors } from './lib/http.js';
import { conflict, notFound, unprocessable } from './lib/errors.js';
import { validateUser, validateVersion } from './lib/validate.js';
import { decodeToken, encodeToken, parseLimit } from './lib/pagination.js';
import { toUser } from './organizations.js';

// POST /organizations/{orgId}/users
// Одна транзакція: організація існує + userId вільний + email вільний.
export const create = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const { userId, name, email } = parseBody(event);
  const errors = validateUser({ userId, name, email });
  if (errors.length) throw unprocessable(errors);

  const now = new Date().toISOString();
  const normalizedEmail = email.trim().toLowerCase();
  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { ConditionCheck: { TableName: TABLE, Key: orgKey(orgId),
                          ConditionExpression: 'attribute_exists(PK)' } },
      { Put: { TableName: TABLE,
               Item: { ...userKey(orgId, userId), LSI1SK: createdSortKey(now, userId),
                       type: 'USER', orgId, userId, name, email: normalizedEmail,
                       version: 1, createdAt: now },
               ConditionExpression: 'attribute_not_exists(PK)' } },
      { Put: { TableName: TABLE,
               Item: { ...emailLockKey(normalizedEmail), type: 'LOCK', orgId, userId },
               ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      if (cancelledAt(err, 0)) throw notFound(`organization ${orgId} not found`);
      if (cancelledAt(err, 1)) throw conflict('userId already exists');
      throw conflict('email already exists');
    }
    throw err;
  }

  log('INFO', 'user created', { orgId, userId });
  return json(201, { orgId, userId, name, email: normalizedEmail, version: 1, createdAt: now });
});

// GET /organizations/{orgId}/users?limit=&nextToken=  (варіант 1)
// Query по LSI ByCreated: користувачі в порядку створення, сторінками.
export const list = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const q = event.queryStringParameters ?? {};
  const limit = parseLimit(q.limit);
  const startKey = decodeToken(q.nextToken, orgId);

  const res = await ddb.send(new QueryCommand({
    TableName: TABLE,
    IndexName: USERS_BY_CREATED_INDEX,
    KeyConditionExpression: 'PK = :pk AND begins_with(LSI1SK, :p)',
    ExpressionAttributeValues: { ':pk': `ORG#${orgId}`, ':p': 'USER#' },
    ScanIndexForward: true,
    Limit: limit,
    ExclusiveStartKey: startKey,
  }));

  const items = res.Items ?? [];
  // Порожня перша сторінка: розрізняємо «немає користувачів» і «немає організації».
  if (!startKey && items.length === 0) {
    const { Item } = await ddb.send(new GetCommand({ TableName: TABLE, Key: orgKey(orgId) }));
    if (!Item) throw notFound(`organization ${orgId} not found`);
  }

  return json(200, {
    users: items.map(toUser),
    nextToken: encodeToken(res.LastEvaluatedKey),
  });
});

// PUT /organizations/{orgId}/users/{userId} — оптимістичне блокування за version.
export const update = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const userId = event.pathParameters?.userId;
  const { name, email, version } = parseBody(event);
  const errors = [...validateUser({ userId, name, email }), ...validateVersion(version)];
  if (errors.length) throw unprocessable(errors);

  const key = userKey(orgId, userId);
  const { Item: current } = await ddb.send(new GetCommand({ TableName: TABLE, Key: key }));
  if (!current) throw notFound(`user ${userId} not found in organization ${orgId}`);
  if (current.version !== version) {
    throw conflict(`version is stale: expected ${current.version}, got ${version}`);
  }

  const now = new Date().toISOString();
  const normalizedEmail = email.trim().toLowerCase();
  const updateUser = {
    TableName: TABLE,
    Key: key,
    UpdateExpression: 'SET #n = :n, email = :e, version = :next, updatedAt = :t',
    ConditionExpression: 'attribute_exists(PK) AND version = :expected',
    ExpressionAttributeNames: { '#n': 'name' },
    ExpressionAttributeValues: {
      ':n': name, ':e': normalizedEmail, ':expected': version,
      ':next': version + 1, ':t': now },
  };

  try {
    if (normalizedEmail === current.email) {
      await ddb.send(new UpdateCommand(updateUser));
    } else {
      // Новий email теж має бути унікальним: переносимо елемент-замок у тій самій транзакції.
      await ddb.send(new TransactWriteCommand({ TransactItems: [
        { Update: updateUser },
        { Delete: { TableName: TABLE, Key: emailLockKey(current.email),
                    ConditionExpression: 'userId = :u',
                    ExpressionAttributeValues: { ':u': userId } } },
        { Put: { TableName: TABLE,
                 Item: { ...emailLockKey(normalizedEmail), type: 'LOCK', orgId, userId },
                 ConditionExpression: 'attribute_not_exists(PK)' } },
      ] }));
    }
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') throw conflict('version is stale');
    if (err.name === 'TransactionCanceledException') {
      throw conflict(cancelledAt(err, 2) ? 'email already exists' : 'version is stale');
    }
    throw err;
  }

  log('INFO', 'user updated', { orgId, userId, version: version + 1 });
  return json(200, { orgId, userId, name, email: normalizedEmail, version: version + 1, updatedAt: now });
});
