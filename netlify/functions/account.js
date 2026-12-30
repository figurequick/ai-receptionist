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
const { PERSONAL_DEMO_TTL_MS } = require('../lib/demo-check');
const QRCode = require('qrcode');
const { TERMS_VERSION } = require('../lib/terms');
const { boardSlugStrong } = require('../lib/links');
const board = require('./board');
const analytics = require('../lib/analytics');
const ladder = require('../lib/alert-ladder');
const { logError } = require('../lib/errors');

function safeHttpsUrl(value) {
  const s = String(value || '').trim();
  return /^https:\/\/[^\s"'<>]{8,600}$/i.test(s) ? s : null;
}

const LEAD_STATUSES = new Set(['NEW', 'CONTACTED', 'FOLLOW_UP', 'WON', 'LOST']);

async function status(tenant) {
  tenant = await billing.reconcileEntitlement(tenant);
  const client = await store.getJson(`clients/${tenant.id}`, null);
  const entries = client ? await store.loadBoardEntries(tenant.id) : [];
  const realEntries = entries.filter(e => !e.is_spam);
  const rawStats = client ? ((await store.getJson(`client-stats/${tenant.id}`, null)) || {}) : {};
  const leadsCaptured = realEntries.length;
  const emergenciesFromLeads = realEntries.filter(e => e.urgency === 'emergency').length;
  const spamFromEntries = entries.filter(e => e.is_spam).length;
  const bookedCount = realEntries.filter(e => e.outcome === 'booked' || e.lead_status === 'WON').length +
    realEntries.reduce((sum, e) => sum + (Array.isArray(e.outcome_history)
      ? e.outcome_history.filter(h => h && h.outcome === 'booked').length
      : 0), 0);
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
    billing: (() => {
      const trialEndsAt = tenant.billing.trial_ends_at || null;
      const trialEndMs = trialEndsAt ? Date.parse(trialEndsAt) : NaN;
      const isTrialing = tenant.billing.status === 'trialing' && Number.isFinite(trialEndMs);
      return {
        plan: tenant.billing.plan || null, status: tenant.billing.status,
        trial_ends_at: trialEndsAt, cancel_at_period_end: !!tenant.billing.cancel_at_period_end,
        // Plain countdown for the account page: whole days left, never
        // negative, null when there is no trial running.
        is_trialing: isTrialing,
        trial_days_remaining: isTrialing
          ? Math.max(0, Math.ceil((trialEndMs - Date.now()) / 86400e3)) : null,
        // First charge lands when the trial ends (founding $197/mo, no
        // setup fee); null outside a trial so nothing is implied early.
        next_charge_at: isTrialing ? trialEndsAt : null
      };
    })(),
    // For product analytics identify: shop id only, never email or phone.
    analytics: {
      distinct_id: tenant.id,
      anonymous_id: (tenant.attribution && tenant.attribution.anonymous_id) || null,
      posthog_key: String(process.env.POSTHOG_KEY || '').trim() || null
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
      activated_at: tenant.activation.activated_at || null,
      // Pre-card demo test (shared demo line, personalized). Self-confirmed;
      // it never substitutes for the provisioned-number test call that
      // activation blockers require.
      demo_prepared_at: tenant.activation.demo_prepared_at || null,
      demo_test_at: tenant.activation.demo_test_at || null
    },
    demo: {
      // Shared personalized demo line; no number is bought before the card.
      number: setup.usPhone(process.env.TT_DEMO_NUMBER || '') || null
    },
    card_last: {
      setup_done: !!tenant.setup.completed_at,
      test_done: !!(tenant.activation.demo_test_at || tenant.activation.test_passed_at),
      card_saved: tenants.entitled(tenant),
      // Research flow: setup confirm -> hear a test call -> card gate ->
      // forwarding. The card is only required to buy the receptionist
      // number and go live; the founding trial clock starts at activation
      // (billing.startFoundingSubscription), never at signup or card save.
      next: !tenant.setup.completed_at ? 'finish_setup'
        : !(tenant.activation.demo_test_at || tenant.activation.test_passed_at) && !tenants.entitled(tenant)
          ? 'hear_test_call'
        : !tenants.entitled(tenant) ? 'save_card_to_get_number'
        : !tenant.activation.activated_at ? 'forward_and_go_live' : 'live'
    },
    board_url: client && client.board_token ? `/b/${boardSlugStrong(client)}` : null,
    stats: {
      calls_answered: Math.max(Number(rawStats.calls_answered) || 0, entries.length),
      leads_captured: leadsCaptured,
      emergencies: Math.max(Number(rawStats.emergency_calls) || 0, emergenciesFromLeads),
      spam_blocked: Math.max(Number(rawStats.spam_blocked) || 0, spamFromEntries),
      booked_count: bookedCount
    },
    leads: realEntries.slice(0, 50).map(e => ({
      name: e.name,
      phone: e.phone,
      service: e.service,
      urgency: e.urgency,
      summary: e.summary,
      address: e.address || null,
      callback_time: e.callback_time || null,
      preferred_service_time: e.preferred_service_time || null,
      lead_status: board.statusFromLead(e),
      outcome: e.outcome || null,
      recording_url: safeHttpsUrl(e.recording_url),
      transcript: e.transcript || null,
      duration_sec: e.duration_sec != null ? e.duration_sec : null,
      updated_at: e.updated_at
    })),
    connections: {
      jobber: {
        connected: !!(client && client.jobber_connected_at),
        account_name: (client && client.jobber_account_name) || null,
        configured: !!process.env.JOBBER_CLIENT_ID
      },
      booking_link: sd.booking_link || '',
      lead_email: sd.lead_email || '',
      integration_request: sd.integration_request || '',
      webhook_set: !!(client && client.lead_webhook_url)
    },
    alert_history: ladder.historySummary(entries),
    notifications: failures.slice(-10).map(({ kind, reason, at }) => ({ kind, reason, at }))
  };
}

async function saveSetup(tenant, input, submit) {
  let rawInput = input && typeof input === 'object' ? { ...input } : {};
  if (submit && (rawInput.quick_start === true || rawInput.quick_start_auto_live === true)) {
    // Empty form fields must not override the smart defaults below.
    for (const key of Object.keys(rawInput)) {
      if (typeof rawInput[key] === 'string' && !rawInput[key].trim()) delete rawInput[key];
    }
    const phoneDigits = String(rawInput.owner_phone || rawInput.business_phone || '').replace(/\D/g, '');
    const d10 = phoneDigits.length === 11 && phoneDigits[0] === '1' ? phoneDigits.slice(1) : phoneDigits;
    const ac = /^[2-9]\d{2}$/.test(d10.slice(0, 3)) ? d10.slice(0, 3) : '';
    const ind = rawInput.industry || 'plumbing';
    const city = String(rawInput.city || '').trim() || 'Local';
    const emailPrefix = String((tenant && tenant.account_email) || '').split('@')[0].replace(/[^a-zA-Z]/g, '');
    const firstName = emailPrefix ? emailPrefix.charAt(0).toUpperCase() + emailPrefix.slice(1, 20).toLowerCase() : 'Owner';
    const svcDefault = ind === 'hvac'
      ? 'AC repair, heating repair, seasonal maintenance, heat pump service, and system replacement'
      : ind === 'plumbing and hvac'
        ? 'Drain cleaning, leak repair, water heater service, AC repair, heating repair, and maintenance'
        : ind === 'plumbing'
          ? 'Drain cleaning, leak repair, water heater service, sewer line repair, and general plumbing'
          : 'General ' + ind + ' service, repairs, maintenance, and estimates';
    const emergDefault = ind === 'hvac'
      ? 'Transfer no-cooling during extreme heat, no-heating during freezing weather, burning smells, or gas odor emergencies immediately.'
      : ind === 'plumbing and hvac'
        ? 'Transfer active leaks, flooding, no-cooling in extreme heat, no-heating in freezing weather, or gas odor emergencies immediately.'
        : ind === 'plumbing'
          ? 'Transfer active water leaks, flooding, backed-up main sewer lines, or no hot water immediately. Take name, callback, and address for routine requests.'
          : 'Transfer true emergencies immediately. Take name, callback, and address for routine requests.';
    rawInput = {
      owner_first_name: firstName,
      owner_email: tenant.account_email || '',
      area_code: ac,
      transfer_number: rawInput.owner_phone || rawInput.business_phone || '',
      city,
      service_area: city + ' and surrounding areas',
      business_hours: 'Mon-Fri 8am-5pm; capture urgent details after hours',
      timezone: 'America/Chicago',
      services: svcDefault,
      emergency_instructions: emergDefault,
      use_dedicated_number: true,
      quick_start_auto_live: true,
      ...rawInput
    };
  }
  const { values, errors } = setup.validate(rawInput);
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
  const firstSetup = submit && !tenant.setup.completed_at;
  await tenants.update(tenant.id, t => {
    t.setup.data = merged;
    if (submit && !t.setup.completed_at) t.setup.completed_at = new Date().toISOString();
    return t;
  });
  if (firstSetup) await analytics.track('setup_completed', { tenant_id: tenant.id, attribution: tenant.attribution, props: { quick_start: !!(input && (input.quick_start || input.quick_start_auto_live)) } });
  await provisioning.syncClient(tenant.id);
  if (await provisioning.maybeQueue(tenant.id)) await provisioning.invoke(tenant.id);
  return { code: 200, body: { ok: true, missing } };
}

const ACTIONS = {
  save_setup: (tenant, body) => saveSetup(tenant, body.data, false),
  submit_setup: (tenant, body) => saveSetup(tenant, body.data, true),

  // Pre-card test call on the shared personalized demo line: the demo greets
  // the shop by name when the owner calls from their mobile. No Twilio
  // number is bought and no provisioning happens before the card gate.
  async prepare_demo_test(tenant) {
    const sd = tenant.setup && tenant.setup.data || {};
    if (!tenant.setup.completed_at) return { code: 409, body: { error: 'finish_setup_first' } };
    const demoNumber = setup.usPhone(process.env.TT_DEMO_NUMBER || '');
    if (!demoNumber) return { code: 503, body: { error: 'demo_unavailable' } };
    const phone = setup.usPhone(sd.owner_phone || sd.business_phone);
    if (!phone) return { code: 400, body: { error: 'missing_owner_phone' } };
    if (!await session.rateLimit('demo-test-prepare', tenant.id, 10, 60 * 60e3)) {
      return { code: 429, body: { error: 'Please wait a moment before preparing another test call.' } };
    }
    const trade = sd.industry === 'hvac' ? 'hvac'
      : sd.industry === 'plumbing and hvac' ? 'plumbing_hvac' : (sd.industry || 'plumbing');
    const now = Date.now();
    await store.updateJson(`demo-personal/${phone}`, () => ({
      business_name: String(sd.business_name || 'Your shop').slice(0, 60),
      trade,
      expires_at: now + PERSONAL_DEMO_TTL_MS
    }), { consistency: 'strong' });
    await tenants.update(tenant.id, t => {
      t.activation.demo_prepared_at = new Date(now).toISOString();
      return t;
    });
    await analytics.track('test_prepared', { tenant_id: tenant.id, attribution: tenant.attribution });
    return { code: 200, body: { ok: true, demo_number: demoNumber, call_from_last4: phone.slice(-4), expires_minutes: 15 } };
  },
  async confirm_demo_test(tenant) {
    if (!tenant.setup.completed_at) return { code: 409, body: { error: 'finish_setup_first' } };
    const first = !tenant.activation.demo_test_at;
    await tenants.update(tenant.id, t => {
      if (!t.activation.demo_test_at) t.activation.demo_test_at = new Date().toISOString();
      return t;
    });
    if (first) await analytics.track('test_confirmed', { tenant_id: tenant.id, attribution: tenant.attribution });
    return { code: 200, body: { ok: true } };
  },

  async checkout(tenant, body, event) {
    if (body.accept_terms !== TERMS_VERSION) return { code: 400, body: { error: 'accept_terms' } };
    await tenants.update(tenant.id, t => {
      t.terms_acceptance = { version: TERMS_VERSION, accepted_at: new Date().toISOString(), ip: http.clientIp(event) };
      return t;
    });
    await analytics.track('checkout_started', { tenant_id: tenant.id, attribution: tenant.attribution, props: { plan: body.plan || '' } });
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
    await analytics.track('forwarding_check_started', { tenant_id: tenant.id, attribution: tenant.attribution });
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
    for (const key of [
      'greeting_style', 'custom_greeting', 'personality_tone', 'voice_choice',
      'business_phone', 'carrier_override', 'ring_seconds',
      'services', 'service_area', 'business_hours', 'timezone', 'emergency_instructions', 'faqs',
      'service_area_zips', 'spam_level', 'recording_enabled', 'recording_notice',
      'language_preference', 'booking_link', 'notification_email', 'notification_phone', 'lead_email', 'lead_webhook_url', 'integration_request',
      'owner_phone', 'owner_email'
    ]) {
      if (key in body) patch[key] = body[key];
    }
    if ('use_dedicated_number' in body) {
      patch.use_dedicated_number = body.use_dedicated_number === true || body.use_dedicated_number === 'true';
    }
    const { values, errors } = setup.validate(patch);
    if (Object.keys(errors).length) return { code: 400, body: { error: 'invalid', fields: errors } };
    const existingData = tenant.setup && tenant.setup.data || {};
    const merged = { ...existingData, ...values };
    if (Array.isArray(body.team_members)) {
      const roles = new Set(['owner','manager','office','tech']);
      const members = [];
      for (const m of body.team_members.slice(0, 10)) {
        if (!m || typeof m !== 'object') continue;
        const name = String(m.name || '').replace(/[<>]/g, '').trim().slice(0, 60);
        if (!name) continue;
        const phone = m.phone ? setup.usPhone(m.phone) : '';
        const mail = m.email ? String(m.email).trim().slice(0, 254) : '';
        if (m.phone && !phone) return { code: 400, body: { error: 'invalid', fields: { team_members: 'Check team phone numbers.' } } };
        if (mail && !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(mail)) return { code: 400, body: { error: 'invalid', fields: { team_members: 'Check team email addresses.' } } };
        members.push({ name, role: roles.has(m.role) ? m.role : 'tech', phone: phone || '', email: mail, notify: m.notify === true });
      }
      merged.team_members = members;
    }
    if (body.alert_settings && typeof body.alert_settings === 'object') {
      merged.alert_settings = ladder.settings({ alert_settings: body.alert_settings, timezone: merged.timezone });
    }
    if (merged.use_dedicated_number === false && !merged.business_phone) {
      return { code: 400, body: { error: 'invalid', fields: { business_phone: 'Enter the business number you want to forward.' } } };
    }
    for (const reqKey of ['services', 'service_area', 'business_hours', 'timezone', 'emergency_instructions']) {
      if (reqKey in values && !values[reqKey]) {
        return { code: 400, body: { error: 'invalid', fields: { [reqKey]: 'This shop detail cannot be blank.' } } };
      }
    }
    await tenants.update(tenant.id, t => {
      t.setup.data = merged;
      return t;
    });
    await provisioning.syncClient(tenant.id);
    return { code: 200, body: { ok: true } };
  },
  async jobber_connect_link(tenant) {
    if (!process.env.JOBBER_CLIENT_ID) return { code: 503, body: { error: 'Jobber is not switched on yet. Your leads still land on your Lead Board, by text and by email.' } };
    if (!await session.rateLimit('jobber-link', tenant.id, 10, 3600e3)) {
      return { code: 429, body: { error: 'Please wait a bit before trying again.' } };
    }
    const client = await store.getJson(`clients/${tenant.id}`, null);
    if (!client) return { code: 400, body: { error: 'Finish setup first, then connect Jobber.' } };
    if (!/^[a-f0-9]{32}$/.test(String(client.jobber_token || ''))) {
      client.jobber_token = require('crypto').randomBytes(16).toString('hex');
      await store.putJson(`clients/${tenant.id}`, client);
    }
    return { code: 200, body: { ok: true, url: `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?c=${encodeURIComponent(tenant.id)}&t=${client.jobber_token}` } };
  },
  async send_test_alert(tenant) {
    // One test text a minute, ten a day — enough to prove alerts work,
    // never enough to spam the owner's phone or run up the text bill.
    if (!await session.rateLimit('test-alert-cooldown', tenant.id, 1, 60e3) ||
        !await session.rateLimit('test-alert-daily', tenant.id, 10, 24 * 3600e3)) {
      return { code: 429, body: { error: 'Please wait a minute before sending another test alert.' } };
    }
    const client = await store.getJson(`clients/${tenant.id}`, null);
    if (!client || !client.owner_phone) return { code: 400, body: { error: 'no_owner_phone' } };
    const { sendOwnerAlert } = require('../lib/alerts');
    const { boardShortUrl } = require('../lib/links');
    const res = await sendOwnerAlert(client,
      `Test alert: ${client.business_name || 'Your shop'}\nAlerts are working. Emergencies always break through.\nBoard: ${boardShortUrl(client).replace(/^https:\/\//, '')}`,
      { kind: 'test-alert' });
    return { code: res && res.ok ? 200 : 502, body: { ok: !!(res && res.ok) } };
  },
  async update_lead_status(tenant, body) {
    const nextStatus = String(body && body.status || '').trim();
    if (!LEAD_STATUSES.has(nextStatus)) return { code: 400, body: { error: 'invalid_status' } };
    const client = await store.getJson(`clients/${tenant.id}`, null);
    if (!client) return { code: 404, body: { error: 'client_not_ready' } };
    const res = await board.updateLead(client, String(body && body.phone || '').trim(), { status: nextStatus });
    if (!res.ok) return { code: res.error === 'lead_not_found' ? 404 : 400, body: res };
    return { code: 200, body: res };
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
    logError('account request failed', error, { tenant_id: tenant.id });
    return http.json(502, { error: 'temporarily_unavailable' });
  }
};
