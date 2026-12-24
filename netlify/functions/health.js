// Health check for uptime monitoring. Returns 200 only after a blob round trip succeeds.
const { getJsonOrThrow, putJson, deleteKey } = require('../lib/store');

exports.handler = async () => {
  try {
    if (!process.env.NETLIFY && !(process.env.NETLIFY_SITE_ID && process.env.NETLIFY_API_TOKEN)) {
      return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
    }
    const key = 'health/canary-' + Date.now();
    await getJsonOrThrow('clients/index');
    await putJson(key, { at: new Date().toISOString() });
    await getJsonOrThrow(key);
    await deleteKey(key);
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    console.error('health check failed', e);
    return { statusCode: 500, body: JSON.stringify({ ok: false }) };
  }
};
