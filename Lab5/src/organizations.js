import { GetCommand, QueryCommand, TransactWriteCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TABLE, orgKey, orgNameLockKey, cancelledAt } from './lib/db.js';
import { json, parseBody, log, withErrors } from './lib/http.js';
import { conflict, notFound, unprocessable } from './lib/errors.js';
import { validateOrg, validateVersion } from './lib/validate.js';

export const toOrg = (item) => ({
  orgId: item.orgId,
  name: item.name,
  description: item.description,
  version: item.version,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

export const toUser = (item) => ({
  userId: item.userId,
  name: item.name,
  email: item.email,
  version: item.version,
  createdAt: item.createdAt,
  updatedAt: item.updatedAt,
});

// POST /organizations
export const create = withErrors(async (event) => {
  const { orgId, name, description } = parseBody(event);
  const errors = validateOrg({ orgId, name, description });
  if (errors.length) throw unprocessable(errors);

  const now = new Date().toISOString();
  try {
    await ddb.send(new TransactWriteCommand({ TransactItems: [
      { Put: { TableName: TABLE,
               Item: { ...orgKey(orgId), type: 'ORG', orgId, name, description,
                       version: 1, createdAt: now },
               ConditionExpression: 'attribute_not_exists(PK)' } },
      { Put: { TableName: TABLE,
               Item: { ...orgNameLockKey(name), type: 'LOCK', orgId },
               ConditionExpression: 'attribute_not_exists(PK)' } },
    ] }));
  } catch (err) {
    if (err.name === 'TransactionCanceledException') {
      throw conflict(cancelledAt(err, 0) ? 'orgId already exists' : 'name already exists');
    }
    throw err;
  }

  log('INFO', 'organization created', { orgId });
  return json(201, { orgId, name, description, version: 1, createdAt: now });
});

// GET /organizations/{orgId} — організація і її користувачі одним Query за PK.
export const get = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const { PK, SK } = orgKey(orgId);
  const res = await ddb.send(new QueryCommand({
    TableName: TABLE,
    KeyConditionExpression: 'PK = :pk',
    ExpressionAttributeValues: { ':pk': PK },
  }));

  const items = res.Items ?? [];
  const org = items.find((i) => i.SK === SK);
  if (!org) throw notFound(`organization ${orgId} not found`);
  const users = items.filter((i) => i.SK.startsWith('USER#')).map(toUser);

  return json(200, { ...toOrg(org), users });
});

// PUT /organizations/{orgId} — оптимістичне блокування за version.
export const update = withErrors(async (event) => {
  const orgId = event.pathParameters?.orgId;
  const { name, description, version } = parseBody(event);
  const errors = [...validateOrg({ orgId, name, description }), ...validateVersion(version)];
  if (errors.length) throw unprocessable(errors);

  const key = orgKey(orgId);
  const { Item: current } = await ddb.send(new GetCommand({ TableName: TABLE, Key: key }));
  if (!current) throw notFound(`organization ${orgId} not found`);
  if (current.version !== version) {
    throw conflict(`version is stale: expected ${current.version}, got ${version}`);
  }

  const now = new Date().toISOString();
  const updateOrg = {
    TableName: TABLE,
    Key: key,
    UpdateExpression: 'SET #n = :n, description = :d, version = :next, updatedAt = :t',
    ConditionExpression: 'attribute_exists(PK) AND version = :expected',
    ExpressionAttributeNames: { '#n': 'name' },
    ExpressionAttributeValues: {
      ':n': name, ':d': description ?? null, ':expected': version,
      ':next': version + 1, ':t': now },
  };

  const nameChanged = name.trim().toLowerCase() !== current.name.trim().toLowerCase();
  try {
    if (!nameChanged) {
      await ddb.send(new UpdateCommand(updateOrg));
    } else {
      // Нова назва теж має бути унікальною: переносимо елемент-замок у тій самій транзакції.
      await ddb.send(new TransactWriteCommand({ TransactItems: [
        { Update: updateOrg },
        { Delete: { TableName: TABLE, Key: orgNameLockKey(current.name),
                    ConditionExpression: 'orgId = :o',
                    ExpressionAttributeValues: { ':o': orgId } } },
        { Put: { TableName: TABLE, Item: { ...orgNameLockKey(name), type: 'LOCK', orgId },
                 ConditionExpression: 'attribute_not_exists(PK)' } },
      ] }));
    }
  } catch (err) {
    if (err.name === 'ConditionalCheckFailedException') throw conflict('version is stale');
    if (err.name === 'TransactionCanceledException') {
      throw conflict(cancelledAt(err, 2) ? 'name already exists' : 'version is stale');
    }
    throw err;
  }

  log('INFO', 'organization updated', { orgId, version: version + 1 });
  return json(200, { orgId, name, description: description ?? null, version: version + 1, updatedAt: now });
});
