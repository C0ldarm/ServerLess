import { timingSafeEqual } from 'node:crypto';

function sameSecret(a, b) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

// Авторизатор HTTP API у форматі простої відповіді: { isAuthorized }.
export const handler = async (event) => {
  const header = event.headers?.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const secret = process.env.API_TOKEN ?? '';
  return { isAuthorized: secret.length > 0 && token.length > 0 && sameSecret(token, secret) };
};
