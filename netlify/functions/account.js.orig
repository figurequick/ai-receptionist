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
const carrier = require('../lib/carrier');
const twilioLib = require('../lib/twilio');
const QRCode = require('qrcode');
const { TERMS_VERSION } = require('../lib/terms');
const { boardSlug } = require('../lib/links');

async function status(tenant) {
  tenant = await billing.reconcileEntitlement(tenant);
  const client = await store.getJson(`clients/${tenant.id}`, null);
  const entries = client ? await store.loadBoardEntries(tenant.id) : [];
  const failures = ((await store.getJson('notify-failures', [])) || []).filter(f => f.client_id === tenant.id);
  const sd = tenant.setup && tenant.setup.data || {};
  const carrierInfo = carrier.describeCarrier(
    sd.detected_carrier || '',
    sd.detected_line_type || '',
    tenant.provisioning.number || '',
    Number(sd.ring_seconds) || 20,
    sd.carrier_override || ''
  );
  let primaryQrUrl = '';
  if (carrierInfo.primary_tel) {
    try {
      primaryQrUrl = await QRCode.toDataURL(carrierInfo.primary_tel, {
        width: 168,
        margin: 1,
        color: { dark: '#0b1b2b', light: '#ffffff' }
      });
    } catch (e) { primaryQrUrl = ''; }
  }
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
    setup: { data: sd, completed: !!tenant.setup.completed_at, missing: setup.missing(sd) },
    number: tenant.provisioning.number || null,
    carrier: {
      ...carrierInfo,
      primary_qr_url: primaryQrUrl,
      ring_seconds: carrier.normalizeRingSeconds(sd.ring_seconds || 20),
      override_provider: sd.carrier_override || ''
    },
    activation: {
      test_passed_at: tenant.activation.test_passed_at || null,
      forwarding_verified_at: tenant.activation.forwarding_verified_at || null,
      forwarding_method: tenant.activation.forwarding_method || null,
      forwarding_call_seen: !!tenant.activation.forwarding_call_at,
      forwarding_check_active: !!tenant.activation.forwarding_window_until &&
        tenant.activation.forwarding_window_until > Date.now(),
      auto_activate_on_ready: !!tenant.activation.auto_activate_on_ready,
      activated_at: tenant.activation.activated_at || null
    },
    card_last: {
      setup_done: !!tenant.setup.completed_at,
      card_saved: tenants.entitled(tenant),
      // Card is only required to buy the receptionist number and go live;
      // setup, carrier detection and customization all work before it.
      next: !tenant.setup.completed_at ? 'finish_setup'
        : !tenants.entitled(tenant) ? 'save_card_to_get_number'
        : !tenant.activation.activated_at ? 'test_and_forward' : 'live'
    },
    board_url: client && client.board_token ? `/b/${boardSlug(client)}` : null,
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
  const mergedUseDedicated = 'use_dedicated_number' in values ? values.use_dedicated_number : tenant.setup.data.use_dedicated_number;
  const mergedTransfer = values.transfer_number || tenant.setup.data.transfer_number;
  const mergedBusiness = values.business_phone || tenant.setup.data.business_phone;
  if (!mergedUseDedicated && mergedTransfer && mergedTransfer === mergedBusiness) {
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
    if (await provisioning.maybeQueue(tenant.id)) await provisioning.invoke(tenant.id);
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

  async verify_forwarding(tenant, body) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    await provisioning.startForwardingCheck(tenant.id, Date.now(), { autoActivate: !!(body && body.auto_activate) });
    return { code: 200, body: { ok: true, minutes: 10 } };
  },
  async create_mobile_handoff(tenant, body, event) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    const issued = await session.createMobileHandoffToken(tenant.account_email, http.clientIp(event));
    if (!issued) return { code: 429, body: { error: 'Please wait a moment before generating another phone link.' } };
    const url = `${http.siteUrl()}/signup.html#token=${issued.token}`;
    let smsSent = false;
    let toLast4 = '';
    if (body.send_sms) {
      const to = setup.usPhone(tenant.setup.data.owner_phone || tenant.setup.data.business_phone);
      if (!to) return { code: 400, body: { error: 'missing_owner_phone' } };
      if (!await session.rateLimit('fwd-sms-cooldown', tenant.id, 1, 60e3) ||
          !await session.rateLimit('fwd-sms-daily', tenant.id, 5, 24 * 3600e3)) {
        return { code: 429, body: { error: 'Please wait a minute before texting the setup link again.' } };
      }
      const from = process.env.OWNER_ALERT_FROM_NUMBER || tenant.provisioning.number;
      const desc = carrier.describeCarrier(
        tenant.setup.data.detected_carrier,
        tenant.setup.data.detected_line_type,
        tenant.provisioning.number,
        body.ring_seconds,
        typeof body.provider === 'string' ? body.provider : ''
      );
      const text = carrier.buildForwardingSms(desc, tenant.provisioning.number, url);
      const sent = await twilioLib.sendSms(from, to, text, { ownerAlert: true });
      if (!sent || !sent.ok) return { code: 502, body: { error: 'SMS could not be sent right now. Scan the QR code instead.' } };
      smsSent = true;
      toLast4 = to.slice(-4);
    }
    return { code: 200, body: { ok: true, url, sms_sent: smsSent, to_last4: toLast4 } };
  },
  async auto_test_forwarding(tenant, body) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    const target = setup.usPhone(tenant.setup.data.business_phone);
    if (!target) return { code: 400, body: { error: 'missing_business_phone' } };
    const from = setup.usPhone(process.env.OWNER_ALERT_FROM_NUMBER || '');
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const tok = process.env.TWILIO_AUTH_TOKEN;
    if (!sid || !tok || !from || from === target || from === tenant.provisioning.number) {
      return { code: 503, body: { error: 'Automated test calling is not configured yet. Use Start 10-minute check and dial your line.' } };
    }
    if (!await session.rateLimit('fwd-call-cooldown', tenant.id, 1, 120e3) ||
        !await session.rateLimit('fwd-call-daily', tenant.id, 5, 24 * 3600e3)) {
      return { code: 429, body: { error: 'Please wait 2 minutes before placing another test call.' } };
    }
    const auth = Buffer.from(`${sid}:${tok}`).toString('base64');
    const twimlBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Trade Toolsmith forwarding test. Please decline this call so it forwards to your receptionist.</Say><Hangup/></Response>';
    const r = await http.fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: target, From: from, Timeout: '20', Twiml: twimlBody }).toString()
    }, 8000);
    if (!r.ok) return { code: 502, body: { error: 'Could not place the test call right now. Use Start 10-minute check instead.' } };
    const callData = await r.json();
    await provisioning.startForwardingCheck(tenant.id, Date.now(), {
      probeCallSid: callData && callData.sid || '',
      autoActivate: !!(body && body.auto_activate)
    });
    return { code: 200, body: { ok: true, call_sid: callData && callData.sid || '', auto_activate: !!(body && body.auto_activate) } };
  },
  async send_forwarding_sms(tenant) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    const sd = tenant.setup && tenant.setup.data || {};
    const to = setup.usPhone(sd.owner_phone || sd.business_phone);
    const from = setup.usPhone(process.env.OWNER_ALERT_FROM_NUMBER || '');
    if (!to) return { code: 400, body: { error: 'missing_owner_phone' } };
    if (!from || !twilioLib.enabled() || from === to) {
      return { code: 503, body: { error: 'SMS handoff is not configured yet. Copy or tap the forwarding code directly.' } };
    }
    if (!await session.rateLimit('fwd-sms-cooldown', tenant.id, 1, 60e3) ||
        !await session.rateLimit('fwd-sms-daily', tenant.id, 6, 24 * 3600e3)) {
      return { code: 429, body: { error: 'Please wait 1 minute before sending another forwarding text.' } };
    }
    const desc = carrier.describeCarrier(
      sd.detected_carrier || '',
      sd.detected_line_type || '',
      tenant.provisioning.number,
      Number(sd.ring_seconds) || 20,
      sd.carrier_override || ''
    );
    const msg = carrier.buildForwardingSms(desc, tenant.provisioning.number, `${http.siteUrl()}/account.html`);
    const res = await twilioLib.sendSms(from, to, msg, { ownerAlert: true });
    if (!res || !res.ok) return { code: 502, body: { error: 'Could not send the text right now.' } };
    return { code: 200, body: { ok: true, to_last4: to.slice(-4) } };
  },
  async set_carrier_prefs(tenant, body) {
    const patch = {};
    if ('carrier_override' in body) patch.carrier_override = body.carrier_override;
    if ('ring_seconds' in body) patch.ring_seconds = body.ring_seconds;
    const { values, errors } = setup.validate(patch);
    if (Object.keys(errors).length) return { code: 400, body: { error: 'invalid', fields: errors } };
    await tenants.update(tenant.id, t => {
      t.setup.data = { ...(t.setup.data || {}), ...values };
      return t;
    });
    return { code: 200, body: { ok: true } };
  },
  async save_customization(tenant, body) {
    const patch = {};
    for (const key of ['greeting_style', 'custom_greeting', 'personality_tone', 'voice_choice', 'business_phone', 'carrier_override', 'ring_seconds']) {
      if (key in body) patch[key] = body[key];
    }
    if ('use_dedicated_number' in body) {
      patch.use_dedicated_number = body.use_dedicated_number === true || body.use_dedicated_number === 'true';
    }
    const { values, errors } = setup.validate(patch);
    if (Object.keys(errors).length) return { code: 400, body: { error: 'invalid', fields: errors } };
    const existingData = tenant.setup && tenant.setup.data || {};
    const mergedBusiness = 'business_phone' in values ? values.business_phone : existingData.business_phone;
    const mergedDedicated = 'use_dedicated_number' in values ? values.use_dedicated_number : existingData.use_dedicated_number;
    if (mergedDedicated === false && !mergedBusiness) {
      return { code: 400, body: { error: 'invalid', fields: { business_phone: 'Enter the business number you want to forward.' } } };
    }
    await tenants.update(tenant.id, t => {
      t.setup.data = { ...(t.setup.data || {}), ...values };
      return t;
    });
    await provisioning.syncClient(tenant.id);
    return { code: 200, body: { ok: true } };
  },
  async set_line_mode(tenant, body) {
    const dedicated = body.use_dedicated_number === true || body.use_dedicated_number === 'true';
    await tenants.update(tenant.id, t => {
      t.setup.data = { ...(t.setup.data || {}), use_dedicated_number: dedicated };
      return t;
    });
    await provisioning.syncClient(tenant.id);
    return { code: 200, body: { ok: true, use_dedicated_number: dedicated } };
  },
  async confirm_dedicated_number(tenant, body) {
    const res = await provisioning.confirmDedicatedNumber(tenant.id, { autoActivate: !!(body && body.auto_activate) });
    if (!res.ok) return { code: 409, body: res };
    return { code: 200, body: res };
  },
  async auto_test_dedicated(tenant, body) {
    if (!tenant.provisioning.number) return { code: 409, body: { error: 'no_number' } };
    if (!tenant.setup || !tenant.setup.data || tenant.setup.data.use_dedicated_number !== true) {
      return { code: 409, body: { error: 'dedicated_mode_not_enabled' } };
    }
    const from = setup.usPhone(process.env.OWNER_ALERT_FROM_NUMBER || '');
    const sid = process.env.TWILIO_ACCOUNT_SID;
    const tok = process.env.TWILIO_AUTH_TOKEN;
    if (!sid || !tok || !from || from === tenant.provisioning.number) {
      return { code: 503, body: { error: 'Automated self-test calling is not configured yet. Dial your new number once, then confirm.' } };
    }
    if (!await session.rateLimit('ded-call-cooldown', tenant.id, 1, 120e3) ||
        !await session.rateLimit('ded-call-daily', tenant.id, 5, 24 * 3600e3)) {
      return { code: 429, body: { error: 'Please wait 2 minutes before placing another self-test call.' } };
    }
    const auth = Buffer.from(`${sid}:${tok}`).toString('base64');
    const twimlBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say>Automated Trade Toolsmith line verification check. Confirming your receptionist answers and records this call.</Say><Pause length="2"/><Hangup/></Response>';
    const r = await http.fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(sid)}/Calls.json`, {
      method: 'POST',
      headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ To: tenant.provisioning.number, From: from, Timeout: '20', Twiml: twimlBody }).toString()
    }, 8000);
    if (!r.ok) return { code: 502, body: { error: 'Could not place the automated self-test call right now.' } };
    const callData = await r.json();
    await provisioning.startForwardingCheck(tenant.id, Date.now(), {
      probeCallSid: callData && callData.sid || '',
      autoActivate: body && body.auto_activate === false ? false : true
    });
    return { code: 200, body: { ok: true, call_sid: callData && callData.sid || '', auto_activate: body && body.auto_activate === false ? false : true } };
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
