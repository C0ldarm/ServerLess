import { badRequest, unprocessable } from './errors.js';

export const DEFAULT_LIMIT = 10;
export const MAX_LIMIT = 100;

// LastEvaluatedKey -> непрозорий токен (base64url від JSON).
export function encodeToken(lastEvaluatedKey) {
  if (!lastEvaluatedKey) return null;
  return Buffer.from(JSON.stringify(lastEvaluatedKey), 'utf8').toString('base64url');
}

// Токен -> ExclusiveStartKey. Токен приходить від клієнта, тому йому не довіряємо:
// перевіряємо форму ключа і те, що він належить саме цій організації.
export function decodeToken(token, orgId) {
  if (token === undefined || token === null || token === '') return undefined;
  let key;
  try {
    key = JSON.parse(Buffer.from(String(token), 'base64url').toString('utf8'));
  } catch {
    throw badRequest('nextToken is malformed');
  }
  const expected = ['LSI1SK', 'PK', 'SK'];
  const ok = key && typeof key === 'object' && !Array.isArray(key)
    && JSON.stringify(Object.keys(key).sort()) === JSON.stringify(expected)
    && expected.every((k) => typeof key[k] === 'string')
    && key.PK === `ORG#${orgId}`
    && key.SK.startsWith('USER#')
    && key.LSI1SK.startsWith('USER#');
  if (!ok) throw badRequest('nextToken is malformed');
  return key;
}

export function parseLimit(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_LIMIT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    throw unprocessable([`limit must be an integer from 1 to ${MAX_LIMIT}`]);
  }
  return n;
}
