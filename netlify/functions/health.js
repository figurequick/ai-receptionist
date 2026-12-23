// Health check for uptime monitoring. Returns 200 only if the blob store is readable.
const { getJson } = require('../lib/store');

exports.handler = async () => {
  try {
    await getJson('clients/index');
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true }) };
  } catch (e) {
    console.error('health check failed', e);
    return { statusCode: 500, body: JSON.stringify({ ok: false }) };
  }
};
