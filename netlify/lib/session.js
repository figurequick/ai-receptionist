// Email-link accounts. One link covers registration, email verification, sign-in and recovery.
// Only hashes of link and session tokens are stored.
const crypto = require('crypto');
const { readStrict, updateJson, deleteKey } = require('./store');
const { header } = require('./http');
const tenants = require('./tenants');

const LINK_TTL_MS = 15 * 60e3;
const SESSION_TTL_MS = 7 * 24 * 3600e3;
const COOKIE = 'tt_session';

const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/.test(email) ? email : null;
}

async function rateLimit(scope, id, limit, windowMs, now = Date.now()) {
  let allowed = true;
  await updateJson(`ratelimit/${scope}/${sha(id).slice(0, 32)}`, current => {
    const live = current && current.reset_at > now ? current : { count: 0, reset_at: now + windowMs };
    allowed = live.count < limit;
    return allowed ? { ...live, count: live.count + 1 } : undefined;
  });
  return allowed;
}

// Returns the one-time token to email, or null when the address is invalid or throttled.
async function createLoginToken(email, ip, now = Date.now()) {
  const address = normalizeEmail(email);
  if (!address) return null;
  if (!await rateLimit('link-ip', ip, 10, 15 * 60e3, now)) return null;
  if (!await rateLimit('link-email', address, 3, 15 * 60e3, now)) return null;
  const token = newToken();
  await updateJson(`login-tokens/${sha(token)}`, () => ({ email: address, expires_at: now + LINK_TTL_MS }));
  return { token, email: address };
}

async function redeemLoginToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  let email = null;
  await updateJson(`login-tokens/${sha(token)}`, current => {
    email = null;
    if (!current || current.used_at || current.expires_at <= now) return undefined;
    email = current.email;
    return { ...current, used_at: now };
  });
  if (!email) return null;

  const accountKey = `accounts/${sha(email)}`;
  const account = await updateJson(accountKey, current => current ? undefined : {
    email, tenant_id: 'shop-' + crypto.randomBytes(9).toString('hex'), created_at: new Date(now).toISOString()
  });
  await tenants.ensure(account.tenant_id, email);

  const session = newToken();
  await updateJson(`sessions/${sha(session)}`, () => ({ tenant_id: account.tenant_id, expires_at: now + SESSION_TTL_MS }));
  return { session, tenant_id: account.tenant_id };
}

function sessionToken(event) {
  for (const part of header(event, 'cookie').split(';')) {
    const [name, ...value] = part.trim().split('=');
    if (name === COOKIE) return value.join('=');
  }
  return '';
}

// The tenant always comes from the session, never from anything the caller can choose.
async function getSession(event, now = Date.now()) {
  const token = sessionToken(event);
  if (!token || token.length > 100) return null;
  const found = await readStrict(`sessions/${sha(token)}`);
  if (!found || found.data.expires_at <= now) return null;
  return { tenant_id: found.data.tenant_id };
}

async function destroySession(event) {
  const token = sessionToken(event);
  if (token) await deleteKey(`sessions/${sha(token)}`);
}

const sessionCookie = (value, maxAgeSeconds = SESSION_TTL_MS / 1000) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

module.exports = {
  normalizeEmail, rateLimit, createLoginToken, redeemLoginToken,
  getSession, destroySession, sessionCookie, sha
};
