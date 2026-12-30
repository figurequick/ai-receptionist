// Admin override for activating a tenant before its test call or forwarding check is recorded.
// POST {secret, client_id, override?}
const tenants = require('../lib/tenants');
const provisioning = require('../lib/provisioning');
const store = require('../lib/store');
const { safeEqual } = require('../lib/security');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!safeEqual(d.secret, process.env.ADMIN_SECRET)) return { statusCode: 403, body: 'forbidden' };

  const tenantId = d.client_id;
  if (!tenantId) return { statusCode: 400, body: 'need client_id' };
  const tenant = await tenants.get(tenantId);
  if (!tenant) return { statusCode: 404, body: 'tenant not found' };
  const legacyClient = await store.readStrict(`clients/${tenantId}`);
  if (!tenant.activation.activated_at && legacyClient && legacyClient.data && legacyClient.data.activated_at) {
    return {
      statusCode: 409,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ok: false, error: 'legacy_activated' })
    };
  }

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
