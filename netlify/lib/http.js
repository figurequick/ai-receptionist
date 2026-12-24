// Shared request helpers for the self-service endpoints.
const enabled = () => process.env.SELF_SERVE_ENABLED === 'true' &&
  process.env.SELF_SERVE_RELEASE_APPROVED === 'true';
const siteUrl = () => (process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '');

const json = (statusCode, body, headers = {}) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers },
  body: JSON.stringify(body)
});

function header(event, name) {
  for (const [key, value] of Object.entries(event.headers || {})) {
    if (key.toLowerCase() === name) return String(value || '');
  }
  return '';
}

function rawBody(event) {
  const body = typeof event.body === 'string' ? event.body : '';
  return event.isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

// Cross-site pages cannot send application/json without a preflight we never approve,
// and browsers always attach Origin to cross-origin POSTs.
function parsePost(event) {
  if (!header(event, 'content-type').toLowerCase().startsWith('application/json')) return null;
  const origin = header(event, 'origin');
  if (origin && origin !== new URL(siteUrl()).origin) return null;
  try {
    const value = JSON.parse(rawBody(event) || '{}');
    return value && typeof value === 'object' ? value : null;
  } catch (error) {
    return null;
  }
}

const clientIp = event => header(event, 'x-nf-client-connection-ip') ||
  header(event, 'x-forwarded-for').split(',')[0].trim() || 'unknown';

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000, fetchImpl = globalThis.fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = { enabled, siteUrl, json, header, rawBody, parsePost, clientIp, fetchWithTimeout };
