// Email-link accounts. One link covers registration, email verification, sign-in and recovery.
// Only hashes of link and session tokens are stored.
const crypto = require('crypto');
const store = require('./store');
const { header } = require('./http');
const tenants = require('./tenants');
const setup = require('./setup');
const analytics = require('./analytics');

const LINK_TTL_MS = 15 * 60e3;
const SESSION_TTL_MS = 7 * 24 * 3600e3;
const COOKIE = 'tt_session';

const sha = value => crypto.createHash('sha256').update(String(value)).digest('hex');
const newToken = () => crypto.randomBytes(32).toString('base64url');
const newOtp = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');
const MAX_OTP_ATTEMPTS = 5;

function normalizeEmail(value) {
  const email = String(value || '').trim().toLowerCase();
  return email.length <= 254 && /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]{2,}$/.test(email) ? email : null;
}

async function rateLimit(scope, id, limit, windowMs, now = Date.now()) {
  let allowed = true;
  await store.updateJson(`ratelimit/${scope}/${sha(id).slice(0, 32)}`, current => {
    const live = current && current.reset_at > now ? current : { count: 0, reset_at: now + windowMs };
    allowed = live.count < limit;
    return allowed ? { ...live, count: live.count + 1 } : undefined;
  });
  return allowed;
}


function sanitizePrefill(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const pick = {};
  if (typeof raw.business_name === 'string' && raw.business_name.trim()) pick.business_name = raw.business_name;
  if (typeof raw.industry === 'string' && raw.industry.trim()) {
    const i = raw.industry.trim().toLowerCase();
    pick.industry = i === 'both' || i === 'plumbing_hvac' ? 'plumbing and hvac' : i;
  }
  if (!Object.keys(pick).length) return null;
  const { values } = setup.validate(pick);
  const out = {};
  if (values.business_name) out.business_name = values.business_name;
  if (values.industry) out.industry = values.industry;
  return Object.keys(out).length ? out : null;
}

async function issueSessionForEmail(email, now = Date.now(), prefill = null, attribution = null) {
  const accountKey = `accounts/${sha(email)}`;
  let isNew = false;
  const account = await store.updateJson(accountKey, current => {
    if (current) return undefined;
    isNew = true;
    return { email, tenant_id: 'shop-' + crypto.randomBytes(9).toString('hex'), created_at: new Date(now).toISOString() };
  });
  await tenants.ensure(account.tenant_id, email, attribution);
  if (isNew) await analytics.track('signup', { tenant_id: account.tenant_id, attribution });
  const cleanPrefill = sanitizePrefill(prefill);
  if (cleanPrefill) {
    await tenants.update(account.tenant_id, t => {
      if (!t || !t.setup) return undefined;
      const cur = t.setup.data || {};
      let changed = false;
      const next = { ...cur };
      if (cleanPrefill.business_name && !cur.business_name) { next.business_name = cleanPrefill.business_name; changed = true; }
      if (cleanPrefill.industry && !cur.industry) { next.industry = cleanPrefill.industry; changed = true; }
      if (!changed) return undefined;
      t.setup.data = next;
      return t;
    });
  }
  const session = newToken();
  await store.updateJson(`sessions/${sha(session)}`, () => ({ tenant_id: account.tenant_id, expires_at: now + SESSION_TTL_MS }));
  return { session, tenant_id: account.tenant_id };
}

// Returns the one-time token and 6-digit OTP to email, or null when the address is invalid or throttled.
async function createLoginToken(email, ip, now = Date.now(), prefill = null, attribution = null) {
  const address = normalizeEmail(email);
  if (!address) return null;
  if (!await rateLimit('link-ip', ip, 10, 15 * 60e3, now)) return null;
  if (!await rateLimit('link-email', address, 3, 15 * 60e3, now)) return null;
  const token = newToken();
  const otp = newOtp();
  const tokenHash = sha(token);
  const cleanPrefill = sanitizePrefill(prefill);
  const cleanAttr = analytics.sanitizeAttribution(attribution);
  await store.updateJson(`login-tokens/${tokenHash}`, () => ({ email: address, prefill: cleanPrefill, attribution: cleanAttr, expires_at: now + LINK_TTL_MS }));
  await store.updateJson(`login-otps/${sha(address)}`, () => ({
    otp_hash: sha(`${address}:${otp}`),
    token_hash: tokenHash,
    prefill: cleanPrefill,
    attribution: cleanAttr,
    expires_at: now + LINK_TTL_MS,
    attempts: 0
  }));
  return { token, otp, email: address };
}

async function redeemLoginToken(token, now = Date.now()) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  let email = null;
  let prefill = null;
  let attribution = null;
  await store.updateJson(`login-tokens/${sha(token)}`, current => {
    email = null;
    prefill = null;
    attribution = null;
    if (!current || current.used_at || current.expires_at <= now) return undefined;
    email = current.email;
    prefill = current.prefill || null;
    attribution = current.attribution || null;
    return { ...current, used_at: now };
  });
  if (!email) return null;
  // Invalidate any paired OTP for this address
  await store.updateJson(`login-otps/${sha(email)}`, current => (current && !current.used_at ? { ...current, used_at: now } : undefined));
  return issueSessionForEmail(email, now, prefill, attribution);
}

async function redeemLoginOtp(email, code, ip = 'unknown', now = Date.now()) {
  const address = normalizeEmail(email);
  const cleanCode = String(code || '').replace(/\D/g, '');
  if (!address || cleanCode.length !== 6) return null;
  if (!await rateLimit('otp-ip', ip, 20, 15 * 60e3, now)) return null;
  const expectedBuf = Buffer.from(sha(`${address}:${cleanCode}`), 'hex');
  let ok = false;
  let tokenHash = null;
  let prefill = null;
  let attribution = null;
  await store.updateJson(`login-otps/${sha(address)}`, current => {
    ok = false;
    tokenHash = null;
    prefill = null;
    attribution = null;
    if (!current || current.used_at || current.expires_at <= now || (current.attempts || 0) >= MAX_OTP_ATTEMPTS) {
      return undefined;
    }
    const storedBuf = Buffer.from(String(current.otp_hash || ''), 'hex');
    const match = storedBuf.length === expectedBuf.length && crypto.timingSafeEqual(storedBuf, expectedBuf);
    if (!match) {
      const attempts = (current.attempts || 0) + 1;
      return { ...current, attempts, ...(attempts >= MAX_OTP_ATTEMPTS ? { used_at: now } : {}) };
    }
    ok = true;
    tokenHash = current.token_hash || null;
    prefill = current.prefill || null;
    attribution = current.attribution || null;
    return { ...current, used_at: now };
  });
  if (!ok) return null;
  if (tokenHash) {
    await store.updateJson(`login-tokens/${tokenHash}`, current => (current && !current.used_at ? { ...current, used_at: now } : undefined));
  }
  return issueSessionForEmail(address, now, prefill, attribution);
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
  const found = await store.readStrict(`sessions/${sha(token)}`);
  if (!found || found.data.expires_at <= now) return null;
  return { tenant_id: found.data.tenant_id };
}

async function destroySession(event) {
  const token = sessionToken(event);
  if (token) await store.deleteKey(`sessions/${sha(token)}`);
}

const sessionCookie = (value, maxAgeSeconds = SESSION_TTL_MS / 1000) =>
  `${COOKIE}=${value}; Path=/; Max-Age=${maxAgeSeconds}; HttpOnly; Secure; SameSite=Lax`;

async function createMobileHandoffToken(email, ip, now = Date.now()) {
  const address = normalizeEmail(email);
  if (!address) return null;
  if (!await rateLimit('handoff-ip', ip, 12, 15 * 60e3, now)) return null;
  if (!await rateLimit('handoff-email', address, 6, 15 * 60e3, now)) return null;
  const token = newToken();
  await store.updateJson(`login-tokens/${sha(token)}`, () => ({ email: address, expires_at: now + LINK_TTL_MS }));
  return { token, email: address };
}

module.exports = {
  normalizeEmail, rateLimit, issueSessionForEmail, createLoginToken, createMobileHandoffToken, redeemLoginToken, redeemLoginOtp,
  getSession, destroySession, sessionCookie, sha
};
