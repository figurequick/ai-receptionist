// The signed-in customer's setup, billing, activation and dashboard API.
// GET ?offer=1 is public; everything else is scoped to the session's own tenant.
const http = require('../lib/http');
const session = require('../lib/session');
const tenants = require('../lib/tenants');
const offer = require('../lib/offer');
const billing = require('../lib/billing');
const setup = require('../lib/setup');
const provisioning = require('../lib/provisioning');
const booking = require('../lib/booking');
const zoho = require('../lib/zoho');
const store = require('../lib/store');
const { TERMS_VERSION } = require('../lib/terms');
const calendarProviders = require('../lib/calendar-integrations');
const jobber = require('../lib/jobber');
const housecall = require('../lib/housecall');

async function status(tenant) {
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
    booking: {
      available: zoho.configured(), connected: !!tenant.booking.connected_at || !!tenant.booking.validated_at,
      validated: !!tenant.booking.validated_at,
      provider: tenant.booking.provider || 'lead_board',
      service_name: tenant.booking.service_name || null, staff_name: tenant.booking.staff_name || null,
      providers: {
        zoho: zoho.configured(),
        jobber: !!tenant.booking.jobber_connected_at,
        housecall: !!tenant.booking.housecall_connected_at,
        google: calendarProviders.configured('google'),
        outlook: calendarProviders.configured('outlook'),
        lead_board: true,
        other: true
      }
    },
    activation: {
      test_passed_at: tenant.activation.test_passed_at || null,
      forwarding_verified_at: tenant.activation.forwarding_verified_at || null,
      forwarding_call_seen: !!tenant.activation.forwarding_call_at,
      activated_at: tenant.activation.activated_at || null
    },
    leads: entries.slice(0, 50).map(e => ({
      name: e.name, phone: e.phone, service: e.service, urgency: e.urgency, summary: e.summary, updated_at: e.updated_at
    })),
    appointments: (await booking.list(tenant.id, { refresh: true })).slice(-50).reverse()
      .map(({ booking_id, date, time, name, phone, job, status: state }) => ({ booking_id, date, time, name, phone, job, status: state })),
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
  if (submit && missing.length) return { code: 400, body: { error: 'missing', missing } };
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

  async booking_options(tenant, body) {
    if (tenant.booking.provider === 'zoho') {
      if (body.service_id) return { code: 200, body: { staff: await zoho.staffs(tenant.id, String(body.service_id)) } };
      if (body.workspace_id) return { code: 200, body: { services: await zoho.services(tenant.id, String(body.workspace_id)) } };
      return { code: 200, body: { workspaces: await zoho.workspaces(tenant.id) } };
    }
    if (tenant.booking.provider === 'housecall') {
      return {
        code: 200,
        body: {
          services: await housecall.options(tenant.id, 'services'),
          employees: await housecall.options(tenant.id, 'employees'),
          job_types: await housecall.options(tenant.id, 'job_types')
        }
      };
    }
    return { code: 200, body: { calendars: [{ id: 'primary', name: tenant.booking.label || 'Primary calendar' }] } };
  },
  async select_booking(tenant, body) {
    if (!await booking.select(tenant.id, body)) return { code: 400, body: { error: 'not_offered_by_zoho' } };
    await provisioning.syncClient(tenant.id);
    return { code: 200, body: { ok: true } };
  },
  async cancel_appointment(tenant, body) {
    return await booking.cancel(tenant.id, String(body.booking_id || ''))
      ? { code: 200, body: { ok: true } } : { code: 404, body: { error: 'not_found' } };
  },
  async choose_provider(tenant, body) {
    const provider = String(body.provider || '');
    const allowed = ['zoho', 'jobber', 'housecall', 'google', 'outlook', 'lead_board', 'other', 'none'];
    if (!allowed.includes(provider)) return { code: 400, body: { error: 'unknown_provider' } };
    if (provider === 'lead_board' || provider === 'other' || provider === 'none') {
      await tenants.update(tenant.id, t => {
        t.booking = { provider, validated_at: new Date().toISOString(), fallback: true };
        return t;
      });
      await provisioning.syncClient(tenant.id);
      return { code: 200, body: { ok: true } };
    }
    await tenants.update(tenant.id, t => { t.booking = { provider }; return t; });
    return { code: 200, body: { ok: true } };
  },
  async connect_provider(tenant, body) {
    const provider = String(body.provider || tenant.booking.provider || '');
    if (provider === 'zoho') return { code: 200, body: { url: `${http.siteUrl()}/.netlify/functions/zoho-oauth` } };
    if (provider === 'google' || provider === 'outlook') {
      if (!calendarProviders.configured(provider)) return { code: 409, body: { error: 'provider_not_configured' } };
      return { code: 200, body: { url: `${http.siteUrl()}/.netlify/functions/provider-oauth?provider=${provider}` } };
    }
    if (provider === 'jobber') {
      const client = await store.getJson(`clients/${tenant.id}`, null);
      if (!client) return { code: 409, body: { error: 'complete_setup_first' } };
      const token = client.jobber_token || require('crypto').randomBytes(16).toString('hex');
      client.jobber_token = token;
      await store.saveClient(client);
      return {
        code: 200,
        body: { url: `${jobber.JOBBER_REDIRECT_URI}?c=${encodeURIComponent(tenant.id)}&t=${encodeURIComponent(token)}` }
      };
    }
    if (provider === 'housecall') {
      if (!body.api_key) return { code: 400, body: { error: 'api_key_required' } };
      const company = await housecall.connect(tenant.id, body.api_key);
      await tenants.update(tenant.id, t => {
        t.booking = { provider: 'housecall', ...company };
        return t;
      });
      return {
        code: 200,
        body: { ok: true, company: company.label }
      };
    }
    return { code: 400, body: { error: 'not_connectable' } };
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
    if (event.httpMethod === 'GET') return http.json(200, await status(tenant));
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
