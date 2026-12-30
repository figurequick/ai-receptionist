// Optional error tracking. No SENTRY_DSN set = complete no-op, nothing is
// sent anywhere. With a DSN, errors go to Sentry's store endpoint with a
// plain payload — no SDK dependency, no PII (context keys that look like
// personal data are dropped), and it can never throw into the hot path.
const crypto = require('crypto');

const PII_KEYS = /email|phone|name|address|transcript|recording|token|secret|password|card|cookie|authorization/i;

function cleanContext(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, v] of Object.entries(raw).slice(0, 12)) {
    if (PII_KEYS.test(k)) continue;
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'string') out[k] = v.slice(0, 160);
  }
  return out;
}

function parseDsn(dsn) {
  try {
    const url = new URL(dsn);
    const projectId = url.pathname.replace(/\//g, '');
    if (!url.username || !projectId) return null;
    return {
      endpoint: `${url.protocol}//${url.host}/api/${projectId}/store/`,
      publicKey: url.username
    };
  } catch (e) { return null; }
}

// Fire-and-forget. Returns true only when a report was accepted by fetch.
async function captureError(error, context = {}, deps = {}) {
  try {
    const dsn = deps.dsn != null ? deps.dsn : process.env.SENTRY_DSN;
    if (!dsn) return false;
    const parsed = parseDsn(dsn);
    if (!parsed) return false;
    const fetchFn = deps.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn) return false;
    const err = error instanceof Error ? error : new Error(String(error || 'unknown error'));
    const payload = {
      event_id: crypto.randomBytes(16).toString('hex'),
      timestamp: new Date().toISOString(),
      platform: 'node',
      level: 'error',
      logger: 'tradetoolsmith',
      exception: { values: [{ type: err.name || 'Error', value: String(err.message || err).slice(0, 500) }] },
      extra: cleanContext(context),
      tags: { source: String((context && context.source) || 'server').slice(0, 64) }
    };
    const res = await fetchFn(parsed.endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Sentry-Auth': `Sentry sentry_version=7, sentry_client=tradetoolsmith/1.0, sentry_key=${parsed.publicKey}`
      },
      body: JSON.stringify(payload),
      signal: typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(3000) : undefined
    });
    return !!(res && res.ok);
  } catch (e) { return false; /* tracking must never break the caller */ }
}

// Central replacement for bare console.error in server catches: always logs
// locally, additionally reports when a DSN is configured.
function logError(scope, error, context = {}) {
  console.error(scope, error && error.message ? error.message : error);
  captureError(error, { ...context, source: scope }).catch(() => {});
}

module.exports = { captureError, logError, cleanContext, parseDsn };
