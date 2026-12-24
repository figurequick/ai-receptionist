// The signed-in customer's setup, billing, activation and dashboard API.
// GET ?offer=1 is public; everything else is scoped to the session's own tenant.
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const offer = require('../lib/offer');
const billing = require('../lib/billing');
const setup = require('../lib/setup');
const provisioning = require('../lib/provisioning');
const store = require('../lib/store');
const { TERMS_VERSION } = require('../lib/terms');

async function status(tenant) {
  tenant = await billing.reconcileEntitlement(tenant);
  const client = await store.getJson(`clients/${tenant.id}`, null);
  const entries = client ? await store.loadBoardEntries(tenant.id) : [];
  const failures = ((await store.getJson('notify-failures', [])) || []).filter(f => f.client_id === tenant.id);
  return {
    email: tenant.account_email,
    state: provisioning.lifecycle(tenant),
    blockers: provisioning.blockers(tenant),
    terms: { version: TERMS_VERSION, accepted: tenant.terms_acceptance ? tenant.terms_acceptance.version === TERMS_VERSION : false },
    offer: { founding_remaining: await offer.remaining(), offers: offer.OFFERS },
    billing: {
      plan: tenant.billing.plan || null, status: tenant.billing.status,
      trial_ends_at: tenant.billing.trial_ends_at || null, cancel_at_period_end: !!tenant.billing.cancel_at_period_end
    },
    setup: { data: tenant.setup.data, completed: !!tenant.setup.completed_at, missing: setup.missing(tenant.setup.data) },
    number: tenant.provisioning.number || null,
    activation: {
      test_passed_at: tenant.activation.test_passed_at || null,
      forwarding_verified_at: tenant.activation.forwarding_verified_at || null,
      forwarding_call_seen: !!tenant.activation.forwarding_call_at,
      forwarding_check_active: !!tenant.activation.forwarding_window_until &&
        tenant.activation.forwarding_window_until > Date.now(),
      activated_at: tenant.activation.activated_at || null
    },
    leads: entries.slice(0, 50).map(e => ({
      name: e.name, phone: e.phone, service: e.service, urgency: e.urgency, summary: e.summary, updated_at: e.updated_at
    })),
    notifications: failures.slice(-10).map(({ kind, reason, at }) => ({ kind, reason, at }))
  };
}

async function saveSetup(tenant, input, submit) {
  const { values, errors } = setup.validate(input);
  if (tenant.provisioning.number && values.transfer_number === tenant.provisioning.number) {
    errors.transfer_number = 'Use a phone you answer, not your receptionist number.';
  }
  const mergedTransfer = values.transfer_number || tenant.setup.data.transfer_number;
  if (mergedTransfer && mergedTransfer === (values.business_phone || tenant.setup.data.business_phone)) {
    errors.transfer_number = 'Use a different number from your business line, or transferred calls would loop.';
  }
  if (Object.keys(errors).length) return { code: 400, body: { error: 'invalid', fields: errors } };
  const merged = { ...tenant.setup.data, ...values };
  const missing = setup.missing(merged);
  if (submit && missing.length) {
    await tenants.update(tenant.id, t => {
      t.setup.data = merged;
      return t;
    });
    return { code: 400, body: { error: 'missing', missing } };
  }
  if (tenant.setup.completed_at && missing.length) return { code: 400, body: { error: 'missing', missing } };
  await tenants.update(tenant.id, t => {
    t.setup.data = merged;
    if (submit && !t.setup.completed_at) t.setup.completed_at = new Date().toISOString();
    return t;
  });
  await provisioning.syncClient(tenant.id);
  if (await provisioning.maybeQueue(tenant.id)) await provisioning.invoke(tenant.id);
  return { code: 200, body: { ok: true, missing } };
}

const ACTIONS = {
  save_setup: (tenant, body) => saveSetup(tenant, body.data, false),
  submit_setup: (tenant, body) => saveSetup(tenant, body.data, true),

  async checkout(tenant, body, event) {
    if (body.accept_terms !== TERMS_VERSION) return { code: 400, body: { error: 'accept_terms' } };
    await tenants.update(tenant.id, t => {
      t.terms_acceptance = { version: TERMS_VERSION, accepted_at: new Date().toISOString(), ip: http.clientIp(event) };
      return t;
    });
    const result = await billing.startCheckout(tenant.id, body.plan);
    return result.url ? { code: 200, body: { url: result.url } } : { code: 409, body: result };
  },
  async portal(tenant) {
    const url = await billing.portalUrl(tenant.id);
    return url ? { code: 200, body: { url } } : { code: 409, body: { error: 'no_billing_account' } };
  },
  async cancel_subscription(tenant) {
    await billing.cancel(tenant.id);
    await provisioning.onBillingChange(tenant.id);
    return { code: 200, body: { ok: true } };
  },

  async verify_forwarding(tenant) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    await provisioning.startForwardingCheck(tenant.id);
    return { code: 200, body: { ok: true, minutes: 10 } };
  },
  async confirm_forwarding(tenant) {
    return await provisioning.confirmForwarding(tenant.id)
      ? { code: 200, body: { ok: true } } : { code: 409, body: { error: 'no_call_received_yet' } };
  },
  async activate(tenant) {
    tenant = await billing.reconcileEntitlement(tenant);
    const result = await provisioning.activate(tenant.id);
    return { code: result.ok ? 200 : 409, body: result };
  }
};

exports.handler = async event => {
  if (!http.enabled()) return http.json(404, { error: 'not_found' });
  if (event.httpMethod === 'GET' && (event.queryStringParameters || {}).offer) {
    return http.json(200, { founding_remaining: await offer.remaining(), offers: offer.OFFERS, terms_version: TERMS_VERSION });
  }
  const current = await session.getSession(event);
  const tenant = current && await tenants.get(current.tenant_id);
  if (!tenant) return http.json(401, { error: 'sign_in_required' });
  if (!await session.rateLimit('account', tenant.id, 120, 60e3)) {
    return http.json(429, { error: 'slow_down' });
  }

  try {
    if (event.httpMethod === 'GET') {
      const returning = (event.queryStringParameters || {}).checkout === 'done';
      return http.json(200, await status(returning ? await billing.confirmCheckout(tenant) : tenant));
    }
    if (event.httpMethod !== 'POST') return http.json(405, { error: 'method' });
    const body = http.parsePost(event);
    if (!body || !Object.hasOwn(ACTIONS, body.action)) return http.json(400, { error: 'bad_request' });
    const result = await ACTIONS[body.action](tenant, body, event);
    return http.json(result.code, result.body);
  } catch (error) {
    console.error('account request failed', tenant.id, error.message);
    return http.json(502, { error: 'temporarily_unavailable' });
  }
};
