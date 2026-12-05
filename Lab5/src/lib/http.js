import { badRequest } from './errors.js';

export const json = (statusCode, body) => ({
  statusCode,
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

export function parseBody(event) {
  if (!event.body) return {};
  const raw = event.isBase64Encoded
    ? Buffer.from(event.body, 'base64').toString('utf8')
    : event.body;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw badRequest('body is not valid JSON');
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw badRequest('body must be a JSON object');
  }
  return parsed;
}

// Структурований журнал: один рядок JSON на подію.
export function log(level, msg, fields = {}) {
  console.log(JSON.stringify({ level, msg, ...fields }));
}

// Обгортка хендлера: перетворює HttpError на відповідь із потрібним кодом,
// решту винятків — на 500 без внутрішніх подробиць.
export const withErrors = (handler) => async (event, context) => {
  try {
    return await handler(event, context);
  } catch (err) {
    if (err.statusCode) {
      const body = err.details ? { error: err.message, errors: err.details } : { error: err.message };
      log('WARN', 'request rejected', { status: err.statusCode, detail: err.message });
      return json(err.statusCode, body);
    }
    log('ERROR', 'unhandled error', { name: err.name, detail: err.message });
    return json(500, { error: 'internal error' });
  }
};
