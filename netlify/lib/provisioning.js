// Automated activation: provisioning job, test call, forwarding check, activation and suspension.
// The lifecycle shown to customers is derived from recorded facts so it cannot drift from them.
const store = require('./store');
const tenants = require('./tenants');
const billing = require('./billing');
const provision = require('./provision');
const mail = require('./mail');
const setup = require('./setup');
const { siteUrl } = require('./http');
const analytics = require('./analytics');

const LEASE_MS = 5 * 60e3;
const MAX_ATTEMPTS = 5;
const FORWARDING_WINDOW_MS = 10 * 60e3;

const iso = now => new Date(now).toISOString();
const areaCodeFor = t => {
  const d = t && t.setup && t.setup.data || {};
  if (/^[2-9]\d{2}$/.test(String(d.area_code || ''))) return String(d.area_code);
  const phone = setup.usPhone(d.business_phone || d.owner_phone || '');
  return phone ? phone.slice(2, 5) : '';
};
const preProvisionReady = t => tenants.entitled(t) && !!areaCodeFor(t) && !t.activation.suspended;
const ready = t => tenants.entitled(t) && (!!t.setup.completed_at || !!areaCodeFor(t)) && !t.activation.suspended;

function lifecycle(t) {
  const { provisioning: p, activation: a, billing: b } = t;
  if (a.suspended) return 'SUSPENDED';
  if (a.activated_at) return b.status === 'past_due' ? 'PAST_DUE' : 'ACTIVE';
  if (!tenants.entitled(t)) return b.checkout_session_id ? 'PAYMENT_PENDING' : 'ACCOUNT_CREATED';
  if (!t.setup.completed_at) return Object.keys(t.setup.data).length ? 'SETUP_IN_PROGRESS' : 'PAYMENT_VERIFIED';
  if (p.status === 'failed') return 'FAILED_NEEDS_ADMIN';
  if (p.status === 'needs_input') return 'NEEDS_INPUT';
  if (p.status === 'running') return 'PROVISIONING_RUNNING';
  if (p.status !== 'provisioned') return p.status ? 'PROVISIONING_QUEUED' : 'SETUP_COMPLETE';
  if (!a.test_passed_at) return 'TEST_READY';
  return 'ACTIVATION_READY';
}

async function alertAdmin(subject, text) {
  if (!process.env.OWNER_EMAIL) return;
  try { await mail.send({ to: process.env.OWNER_EMAIL, subject, text }); }
  catch (error) { console.error('admin alert failed', error.message); }
}

function clientRecord(tenant, existing = {}, number) {
  const d = tenant.setup.data;
  return {
    ...existing,
    id: tenant.id,
    self_serve: true,
    business_name: d.business_name,
    trade: d.industry,
    city: d.city,
    owner_first_name: d.owner_first_name,
    owner_phone: d.owner_phone,
    owner_email: d.owner_email,
    transfer_number: d.transfer_number,
    business_phone: d.business_phone || (d.use_dedicated_number === true ? d.owner_phone : ''),
    use_dedicated_number: d.use_dedicated_number === true,
    google_review_link: d.google_review_link || existing.google_review_link || '',
    // Not "founding": that value drives the older first-booked-job billing trigger.
    terms: `self_serve_${tenant.billing.plan}`,
    voice_profile: {
      services: d.services, service_area: d.service_area, business_hours: d.business_hours,
      timezone: d.timezone,
      emergency_instructions: d.emergency_instructions, faqs: d.faqs || '',
      greeting_style: d.greeting_style || 'standard',
      custom_greeting: d.custom_greeting || '',
      personality_tone: d.personality_tone || 'warm',
      voice_choice: d.voice_choice || 'cleo',
      service_area_zips: d.service_area_zips || '',
      spam_level: d.spam_level || 'standard',
      recording_enabled: d.recording_enabled !== false,
      recording_notice: d.recording_notice !== false,
      language_preference: d.language_preference || 'en'
    },
    service_area_zips: d.service_area_zips || '',
    spam_level: d.spam_level || 'standard',
    recording_enabled: d.recording_enabled !== false,
    recording_notice: d.recording_notice !== false,
    language_preference: d.language_preference || 'en',
    booking_link: d.booking_link || existing.booking_link || '',
    notification_email: d.notification_email || '',
    lead_email: d.lead_email || existing.lead_email || '',
    notification_phone: d.notification_phone || '',
    team_members: Array.isArray(d.team_members) ? d.team_members : (existing.team_members || []),
    alert_settings: d.alert_settings || existing.alert_settings || undefined,
    timezone: d.timezone,
    booking_enabled: !!(d.booking_link || existing.booking_link),
    // Customer texting ON for self-serve shops (owner can turn it off with
    // customer_sms_enabled=false in setup). This only opens the door: a
    // customer is still never texted without their own consent on file.
    sms_disabled: d.customer_sms_enabled === false,
    missed_call_sms: d.customer_sms_enabled !== false,
    lead_webhook_url: d.lead_webhook_url || existing.lead_webhook_url || '',
    lead_webhook_secret: d.lead_webhook_secret || existing.lead_webhook_secret || '',
    ai_receptionist: !!tenant.setup.completed_at,
    active: !!tenant.setup.completed_at && !tenant.activation.suspended,
    board_token: existing.board_token || require('crypto').randomBytes(16).toString('hex'),
    created_at: existing.created_at || new Date().toISOString(),
    ...(number && {
      twilio_number: number.number,
      twilio_number_sid: number.numberSid,
      twilio_subaccount_sid: number.subaccountSid
    })
  };
}

const readClient = async id => {
  const found = await store.readStrict(`clients/${id}`);
  return found ? found.data : null;
};

// Re-applies setup changes to an already provisioned receptionist.
async function syncClient(tenantId) {
  const tenant = await tenants.get(tenantId);
  const existing = await readClient(tenantId);
  if (!tenant.setup.completed_at) return;
  if (!existing) {
    await store.saveClient({
      ...clientRecord(tenant, {}),
      active: false,
      ai_receptionist: false
    });
    return;
  }
  await store.saveClient({
    ...clientRecord(tenant, existing),
    active: !!existing.twilio_number && !tenant.activation.suspended,
    ai_receptionist: !!existing.twilio_number,
    service_suspended: !!existing.service_suspended
  });
}

async function maybeQueue(tenantId, now = Date.now()) {
  let queued = false;
  await billing.reconcileEntitlement(await tenants.get(tenantId));
  await tenants.update(tenantId, t => {
    queued = false;
    if (!ready(t) || ['queued', 'running', 'retry_wait', 'provisioned', 'failed'].includes(t.provisioning.status)) return undefined;
    t.provisioning = { ...t.provisioning, status: 'queued', attempts: 0, queued_at: iso(now) };
    queued = true;
    return t;
  });
  return queued;
}

// Fire and forget: the scheduled sweep picks up anything this misses.
async function invoke(tenantId) {
  try {
    await fetch(`${siteUrl()}/.netlify/functions/provision-background`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: process.env.INTERNAL_WEBHOOK_SECRET || '', tenant_id: tenantId })
    });
  } catch (error) { console.error('provision invoke failed', tenantId, error.message); }
}

const webhooks = () => ({
  voiceUrl: `${siteUrl()}/.netlify/functions/twilio-voice`,
  smsUrl: `${siteUrl()}/.netlify/functions/twilio-sms`
});

async function run(tenantId, { now = Date.now() } = {}) {
  let claimed = false;
  await tenants.update(tenantId, t => {
    claimed = false;
    const p = t.provisioning;
    const due = p.status === 'queued' || (p.status === 'retry_wait' && p.next_attempt_at <= now) ||
      (p.status === 'running' && p.lease_until <= now);
    if (!due || !ready(t)) return undefined;
    t.provisioning = { ...p, status: 'running', lease_until: now + LEASE_MS, attempts: (p.attempts || 0) + 1 };
    claimed = true;
    return t;
  });
  if (!claimed) return 'skipped';

  try {
    if (!process.env.RETELL_API_KEY || !process.env.RETELL_AGENT_ID) throw new Error('voice agent is not configured');
    const tenant = await tenants.get(tenantId);
    const existing = await readClient(tenantId) || {};
    const data = tenant.setup.data || {};
    const areaCode = areaCodeFor(tenant);
    const number = await provision.provisionContractor({
      clientId: tenantId,
      areaCode,
      nearNumber: data.business_phone || data.owner_phone,
      existing,
      onSubaccount: sid => store.saveClient({
        ...clientRecord(tenant, existing), twilio_subaccount_sid: sid, active: false, ai_receptionist: false
      })
    }, webhooks());
    await store.saveClient(clientRecord(tenant, await readClient(tenantId) || existing, number));
    await provision.verifyNumber(number.subaccountSid, number.numberSid, webhooks());
    const autoLive = data.use_dedicated_number === true && data.quick_start_auto_live === true;
    await tenants.update(tenantId, t => {
      t.provisioning = {
        ...t.provisioning, status: 'provisioned', error: null, lease_until: 0, number: number.number,
        phone_assigned_at: iso(now), agent_configured_at: iso(now)
      };
      if (autoLive) {
        if (!t.activation.test_passed_at) t.activation.test_passed_at = iso(now);
        if (!t.activation.forwarding_verified_at) {
          t.activation.forwarding_verified_at = iso(now);
          t.activation.forwarding_method = 'dedicated_auto_verified';
        }
      }
      return t;
    });
    await analytics.track('number_provisioned', { tenant_id: tenantId, props: { auto_live: autoLive } });
    if (autoLive) await analytics.track('forwarding_verified', { tenant_id: tenantId, props: { method: 'dedicated_auto_verified' } });
    if (autoLive) {
      try { await activate(tenantId, { now }); }
      catch (actErr) { console.error('quick-start auto-activate failed', tenantId, actErr.message); }
    }
    return 'provisioned';
  } catch (error) {
    const message = String(error && error.message || error).slice(0, 500);
    console.error('provisioning failed', tenantId, message);
    try { await require('./metrics').incr({ provisioning_failures: 1 }); } catch (metricError) {}
    let status;
    await tenants.update(tenantId, t => {
      const attempts = t.provisioning.attempts;
      status = message.startsWith('no local numbers available') ? 'needs_input'
        : attempts >= MAX_ATTEMPTS ? 'failed' : 'retry_wait';
      t.provisioning = {
        ...t.provisioning, status, error: message, lease_until: 0,
        next_attempt_at: now + 60e3 * 2 ** (attempts - 1)
      };
      return t;
    });
    if (status === 'failed') await alertAdmin(`Provisioning FAILED: ${tenantId}`, `Attempts exhausted.\nLast error: ${message}`);
    return status;
  }
}

async function sweep({ now = Date.now(), dispatch = invoke } = {}) {
  const dispatched = [];
  for (const id of await tenants.listIds()) {
    try {
      const t = await tenants.get(id);
      const p = t.provisioning;
      const due = p.status === 'queued' || (p.status === 'retry_wait' && p.next_attempt_at <= now) ||
        (p.status === 'running' && p.lease_until <= now);
      if ((ready(t) && !p.status && await maybeQueue(id, now)) || (ready(t) && due)) {
        await dispatch(id);
        dispatched.push(id);
      }
      if (p.status === 'provisioned' && !t.activation.activated_at && !t.activation.stale_alerted &&
          now - Date.parse(p.phone_assigned_at) > 7 * 24 * 3600e3) {
        await alertAdmin(`Not activated after 7 days: ${id}`, `${t.account_email} has a number but has not activated, so no trial or billing has started.`);
        await tenants.update(id, x => { x.activation.stale_alerted = true; return x; });
      }
    } catch (error) { console.error('sweep failed', id, error.message); }
  }
  return dispatched;
}

async function recordTestCall(client, now = Date.now()) {
  let shouldAutoActivate = false;
  await tenants.update(client.id, t => {
    if (t.provisioning.status !== 'provisioned') return undefined;
    if (!t.activation.test_passed_at) t.activation.test_passed_at = iso(now);
    if (t.setup && t.setup.data && t.setup.data.use_dedicated_number === true && !t.activation.forwarding_verified_at) {
      t.activation.forwarding_verified_at = iso(now);
      t.activation.forwarding_method = 'dedicated_line';
    }
    shouldAutoActivate = !!(t.activation.forwarding_verified_at && t.activation.auto_activate_on_ready && !t.activation.activated_at);
    return t;
  });
  if (shouldAutoActivate) {
    try { await activate(client.id, { now }); }
    catch (error) { console.error('auto-activate after test call failed', client.id, error.message); }
  }
}

async function startForwardingCheck(tenantId, now = Date.now(), { probeCallSid = '', autoActivate = false } = {}) {
  await tenants.update(tenantId, t => {
    t.activation.forwarding_window_until = now + FORWARDING_WINDOW_MS;
    t.activation.forwarding_call_at = null;
    if (probeCallSid) t.activation.forwarding_probe_call_sid = String(probeCallSid);
    if (autoActivate) t.activation.auto_activate_on_ready = true;
    return t;
  });
}

async function observeInbound(client, params, now = Date.now()) {
  let result = { isAutoTest: false, verified: false, autoActivate: false };
  let shouldAutoActivate = false;
  const fromPhone = setup.usPhone(params.get('From'));
  const probeFrom = setup.usPhone(process.env.OWNER_ALERT_FROM_NUMBER || '');
  const callSid = String(params.get('CallSid') || '');
  await tenants.update(client.id, t => {
    result = { isAutoTest: false, verified: false, autoActivate: false };
    shouldAutoActivate = false;
    const inWindow = t.activation.forwarding_window_until > now;
    const isTestSid = !!callSid && !!t.activation.forwarding_test_call_sid && callSid === t.activation.forwarding_test_call_sid;
    const isProbeCaller = inWindow && !!probeFrom && fromPhone === probeFrom && !!t.activation.forwarding_test_call_at;
    if (isTestSid || isProbeCaller) {
      result = { isAutoTest: true, verified: true, autoActivate: !!t.activation.auto_activate_on_ready };
      t.activation.forwarding_call_at = iso(now);
      if (!t.activation.forwarding_verified_at) {
        t.activation.forwarding_verified_at = iso(now);
        t.activation.forwarding_method = 'auto_test_call';
      }
      shouldAutoActivate = !!t.activation.auto_activate_on_ready && !!t.activation.test_passed_at;
      return t;
    }
    if (!inWindow || t.activation.forwarding_verified_at) return undefined;
    t.activation.forwarding_call_at = iso(now);
    const fwdFrom = setup.usPhone(params.get('ForwardedFrom'));
    const probeMatch = !!(t.activation.forwarding_probe_call_sid && callSid &&
      (callSid === t.activation.forwarding_probe_call_sid || fwdFrom === client.business_phone));
    if (fwdFrom === client.business_phone || probeMatch) {
      t.activation.forwarding_verified_at = iso(now);
      t.activation.forwarding_method = probeMatch ? 'auto_probe' : 'carrier';
      result = { isAutoTest: false, verified: true };
      shouldAutoActivate = !!t.activation.auto_activate_on_ready && !!t.activation.test_passed_at;
    } else if (client.use_dedicated_number === true || (t.setup.data && t.setup.data.use_dedicated_number === true)) {
      t.activation.forwarding_verified_at = iso(now);
      t.activation.forwarding_method = 'dedicated_line';
      result = { isAutoTest: false, verified: true };
      shouldAutoActivate = !!t.activation.auto_activate_on_ready && !!t.activation.test_passed_at;
    }
    return t;
  });
  if (shouldAutoActivate) {
    try { await activate(client.id, { now }); }
    catch (error) { console.error('auto-activate after forwarding failed', client.id, error.message); }
  }
  return result;
}

async function confirmDedicatedNumber(tenantId, { autoActivate = false, now = Date.now() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (!tenant || !tenant.setup || !tenant.setup.data || tenant.setup.data.use_dedicated_number !== true) {
    return { ok: false, error: 'dedicated_mode_not_enabled' };
  }
  if (!tenant.activation.test_passed_at) {
    return { ok: false, error: 'test_call_required' };
  }
  await tenants.update(tenantId, t => {
    if (!t.activation.forwarding_verified_at) {
      t.activation.forwarding_verified_at = iso(now);
      t.activation.forwarding_method = 'dedicated_line';
    }
    return t;
  });
  if (autoActivate) {
    const act = await activate(tenantId, { now });
    return { ok: act.ok, auto_activated: act.ok, blockers: act.blockers || [] };
  }
  return { ok: true };
}

// Some carriers omit ForwardedFrom. A call must still have arrived during the check window.
async function confirmForwarding(tenantId, now = Date.now()) {
  let ok = false;
  await tenants.update(tenantId, t => {
    ok = false;
    ok = !!t.activation.forwarding_verified_at;
    if (ok || !t.activation.forwarding_call_at || !(t.activation.forwarding_window_until > now)) return undefined;
    t.activation.forwarding_verified_at = iso(now);
    t.activation.forwarding_method = 'customer_confirmed';
    ok = true;
    return t;
  });
  return ok;
}

function blockers(t) {
  return [
    !tenants.entitled(t) && 'billing',
    t.provisioning.status !== 'provisioned' && 'number',
    !t.activation.test_passed_at && 'test_call',
    !t.activation.forwarding_verified_at && 'forwarding'
  ].filter(Boolean);
}

async function activate(tenantId, { stripe, now = Date.now(), override = false } = {}) {
  const adminOverride = override === true;
  let tenant = await tenants.get(tenantId);
  tenant = await billing.reconcileEntitlement(tenant, stripe ? { stripe } : {});
  if (tenant.activation.activated_at) return { ok: true };
  const open = blockers(tenant);
  const remaining = adminOverride ? open.filter(b => !['test_call', 'forwarding'].includes(b)) : open;
  if (tenant.activation.suspended || remaining.length) {
    return { ok: false, blockers: adminOverride && tenant.activation.suspended ? [...remaining, 'suspended'] : remaining };
  }
  if (tenant.billing.plan === 'founding') await billing.startFoundingSubscription(tenantId, stripe ? { stripe } : {});
  await tenants.update(tenantId, t => {
    if (t.activation.activated_at) return undefined;
    t.activation.activated_at = iso(now);
    if (adminOverride) t.activation.admin_override_at = iso(now);
    return t;
  });
  await syncClient(tenantId);
  await analytics.track('forwarding_verified', { tenant_id: tenantId, attribution: tenant.attribution, props: { method: tenant.activation.forwarding_method || '' } });
  await analytics.track('live', { tenant_id: tenantId, attribution: tenant.attribution, props: { plan: tenant.billing.plan || '' } });
  return { ok: true };
}

// A suspended number keeps forwarding callers to the business, so cancellation never loses calls.
async function setSuspended(tenantId, suspended) {
  let changed = false;
  await tenants.update(tenantId, t => {
    changed = false;
    changed = !!t.activation.suspended !== suspended;
    if (!changed) return undefined;
    t.activation.suspended = suspended;
    return t;
  });
  const client = await readClient(tenantId);
  if (client && !!client.service_suspended !== suspended) await store.saveClient({ ...client, service_suspended: suspended });
  return changed;
}

// Called after any billing change.
async function onBillingChange(tenantId, { dispatch = invoke } = {}) {
  const tenant = await tenants.get(tenantId);
  if (!tenant) return;
  if (tenant.billing.status === 'canceled') { await setSuspended(tenantId, true); return; }
  if (!tenants.entitled(tenant)) return;
  await setSuspended(tenantId, false);
  if (await maybeQueue(tenantId)) await dispatch(tenantId);
}


async function recordForwardingTestCall(tenantId, callSid, now = Date.now(), { autoActivate = false } = {}) {
  await tenants.update(tenantId, t => {
    t.activation.forwarding_window_until = now + FORWARDING_WINDOW_MS;
    t.activation.forwarding_call_at = null;
    t.activation.forwarding_test_call_sid = callSid || null;
    t.activation.forwarding_test_call_at = iso(now);
    t.activation.auto_activate_on_ready = !!autoActivate;
    return t;
  });
}

async function maybeAutoActivate(tenantId, { now = Date.now() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (!tenant || !tenant.activation || !tenant.activation.auto_activate_on_ready) return { ok: false, skipped: true };
  if (tenant.activation.activated_at || tenant.activation.suspended) return { ok: !!tenant.activation.activated_at };
  if (blockers(tenant).length) return { ok: false, blockers: blockers(tenant) };
  return activate(tenantId, { now });
}

async function retryProvisioning(tenantId, { now = Date.now(), dispatch = invoke } = {}) {
  const current = await tenants.get(tenantId);
  if (!current || !ready(current)) return { ok: false, status: 'not_ready' };
  if (current.provisioning.status === 'provisioned') return { ok: true, status: 'provisioned' };
  await tenants.update(tenantId, t => {
    const p = t.provisioning || {};
    const staleRunning = p.status === 'running' && (!p.lease_until || p.lease_until <= now || (now - (p.lease_until - LEASE_MS)) > 30e3);
    if (!p.status || p.status === 'retry_wait' || p.status === 'needs_input' || p.status === 'failed' || staleRunning) {
      t.provisioning = { ...p, status: 'queued', lease_until: 0, next_attempt_at: 0, queued_at: iso(now) };
      return t;
    }
    return undefined;
  });
  await dispatch(tenantId);
  const updated = await tenants.get(tenantId);
  return { ok: true, status: updated && updated.provisioning ? updated.provisioning.status : 'queued' };
}

module.exports = {
  lifecycle, blockers, areaCodeFor, preProvisionReady, maybeQueue, invoke, run, sweep, syncClient, recordTestCall,
  startForwardingCheck, recordForwardingTestCall, maybeAutoActivate, retryProvisioning, observeInbound, confirmDedicatedNumber, confirmForwarding, activate, setSuspended, onBillingChange
};
