// Admin override for activating a tenant before its test call or forwarding check is recorded.
// POST {secret, client_id, override?}
const tenants = require('../lib/tenants');
const provisioning = require('../lib/provisioning');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!process.env.ADMIN_SECRET || d.secret !== process.env.ADMIN_SECRET) return { statusCode: 403, body: 'forbidden' };

  const tenantId = d.client_id;
  if (!tenantId) return { statusCode: 400, body: 'need client_id' };
  if (!await tenants.get(tenantId)) return { statusCode: 404, body: 'tenant not found' };

  const result = await provisioning.activate(tenantId, { override: true });
  if (!result.ok) {
    return {
      statusCode: 409,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, blockers: result.blockers })
    };
  }
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ok: true })
  };
};
