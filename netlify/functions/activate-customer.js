// Explicit customer activation endpoint for use by owner after GO/NO-GO verification.
// Called only after Phase 2 verification: forwarding tested, greeting played, text received.
// Protected by ADMIN_SECRET. Idempotent: safe to call multiple times.
// POST {secret, client_id}
const { getJson, putJson } = require('../lib/store');
const { recordActivation } = require('../lib/activation-tracking');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!process.env.ADMIN_SECRET || d.secret !== process.env.ADMIN_SECRET) return { statusCode: 403, body: 'forbidden' };

  const clientId = d.client_id;
  if (!clientId) return { statusCode: 400, body: 'need client_id' };

  // Load existing client record
  const client = await getJson('clients/' + clientId, null);
  if (!client) return { statusCode: 404, body: 'client not found' };

  // Idempotent: if already activated, return current activation state
  if (client.activated_at) {
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        already_activated: true,
        activated_at: client.activated_at,
        trial_expires_at: client.trial_expires_at,
        message: 'Customer was already activated on ' + client.activated_at
      })
    };
  }

  // First activation: record activation event
  const activation = recordActivation(client);
  if (!activation) {
    return { statusCode: 500, body: 'activation recording failed' };
  }

  // Persist activation to customer record
  client.activated_at = activation.activated_at;
  client.trial_expires_at = activation.trial_expires_at;
  await putJson('clients/' + clientId, client);

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ok: true,
      activated: true,
      activated_at: activation.activated_at,
      trial_expires_at: activation.trial_expires_at,
      days_in_trial: 30,
      message: 'Customer activated successfully. 30-day trial period begins now.'
    })
  };
};
