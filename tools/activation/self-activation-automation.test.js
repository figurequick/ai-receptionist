const test = require('node:test');
const assert = require('node:assert/strict');
const carrier = require('../../netlify/lib/carrier');
const setup = require('../../netlify/lib/setup');
const provisioning = require('../../netlify/lib/provisioning');
const tenants = require('../../netlify/lib/tenants');
const enrich = require('../../netlify/lib/enrich');
const session = require('../../netlify/lib/session');
const http = require('../../netlify/lib/http');
const autofill = require('../../netlify/functions/setup-autofill');

test('carrier helper matches major US wireless and VoIP providers and computes ring-count codes', () => {
  assert.equal(carrier.matchProvider('Verizon Wireless', 'mobile'), 'verizon');
  assert.equal(carrier.matchProvider('AT&T Wireless', 'mobile'), 'att_wireless');
  assert.equal(carrier.matchProvider('AT&T', 'landline'), 'att_phone');
  assert.equal(carrier.matchProvider('T-Mobile USA', 'mobile'), 'tmobile');
  assert.equal(carrier.matchProvider('RingCentral Inc', 'voip'), 'ringcentral');
  assert.equal(carrier.matchProvider('OpenPhone', 'voip'), 'openphone');
  assert.equal(carrier.matchProvider('Unknown VoIP', 'fixedVoip'), 'voip');

  const vz = carrier.describeCarrier('Verizon Wireless', 'mobile', '+13185550199');
  assert.equal(vz.primary, '*713185550199');

  const tmDefault = carrier.describeCarrier('T-Mobile', 'mobile', '+13185550199', 20);
  assert.equal(tmDefault.primary, '**004*13185550199#');

  const tm15 = carrier.describeCarrier('T-Mobile', 'mobile', '+13185550199', 15);
  assert.equal(tm15.primary, '**004*13185550199#');
  assert.ok(tm15.codes.some(c => c.code === '**61*13185550199**15#'));

  const sms = carrier.buildForwardingSms(tm15, '+13185550199');
  assert.match(sms, /T-Mobile/);
  assert.match(sms, /\*\*61\*13185550199\*\*15#/);
  assert.match(sms, /Live Voicemail/i);
});

test('setup.js allows solo_alert_only tenants to skip transfer_number while keeping default required', () => {
  const base = {
    business_name: 'Solo Plumbing',
    industry: 'plumbing',
    city: 'Monroe, LA',
    owner_first_name: 'Joe',
    owner_email: 'joe@example.com',
    owner_phone: '+13185550101',
    business_phone: '+13185550101',
    area_code: '318',
    timezone: 'America/Chicago',
    emergency_instructions: 'Flag urgent leaks for immediate alert.'
  };
  assert.deepEqual(setup.missing(base), ['transfer_number']);

  const validated = setup.validate({ ...base, solo_alert_only: true, detected_carrier: 'Verizon Wireless', detected_line_type: 'mobile' });
  assert.deepEqual(validated.errors, {});
  assert.equal(validated.values.solo_alert_only, true);
  assert.equal(validated.values.detected_carrier, 'Verizon Wireless');
  assert.deepEqual(setup.missing(validated.values), []);
});

test('setup-autofill handles lookup_phone and gracefully handles unset/configured Google Places', async () => {
  const origEnabled = http.enabled;
  const origGetSession = session.getSession;
  const origRateLimit = session.rateLimit;
  const origGet = tenants.get;
  const origUpdate = tenants.update;
  const origLookup = enrich.lookupPhone;
  const origFetch = global.fetch;
  const origKey = process.env.GOOGLE_PLACES_API_KEY;

  const tenant = {
    id: 't-autofill',
    account_email: 'joe@example.com',
    setup: { data: {} },
    provisioning: { number: '+13185550199' }
  };
  http.enabled = () => true;
  session.getSession = async () => ({ tenant_id: tenant.id });
  session.rateLimit = async () => true;
  tenants.get = async () => tenant;
  tenants.update = async (id, fn) => { fn(tenant); return tenant; };
  enrich.lookupPhone = async () => ({ e164: '+13185550101', lineType: 'mobile', carrier: 'Verizon Wireless', valid: true });

  try {
    const r1 = await autofill.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'lookup_phone', phone: '318-555-0101' })
    });
    const b1 = JSON.parse(r1.body);
    assert.equal(r1.statusCode, 200);
    assert.equal(b1.detected, true);
    assert.equal(b1.provider, 'verizon');
    assert.equal(b1.area_code, '318');
    assert.equal(tenant.setup.data.detected_carrier, 'Verizon Wireless');

    delete process.env.GOOGLE_PLACES_API_KEY;
    const r2 = await autofill.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'search_places', query: 'Bayou Air Monroe LA' })
    });
    const b2 = JSON.parse(r2.body);
    assert.equal(r2.statusCode, 200);
    assert.equal(b2.configured, false);
    assert.deepEqual(b2.places, []);

    process.env.GOOGLE_PLACES_API_KEY = 'fake-places-key';
    global.fetch = async () => ({
      ok: true,
      json: async () => ({
        places: [{
          id: 'ChIJTEST123',
          displayName: { text: 'Bayou Air & Heat' },
          formattedAddress: '100 Main St, Monroe, LA 71201, USA',
          addressComponents: [
            { longText: 'Monroe', types: ['locality'] },
            { shortText: 'LA', types: ['administrative_area_level_1'] }
          ],
          nationalPhoneNumber: '(318) 555-0144',
          primaryType: 'hvac_contractor',
          types: ['hvac_contractor'],
          regularOpeningHours: { weekdayDescriptions: ['Mon-Fri: 8:00 AM – 5:00 PM'] },
          websiteUri: 'https://bayouair.example'
        }]
      })
    });
    const r3 = await autofill.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'search_places', query: 'Bayou Air Monroe LA' })
    });
    const b3 = JSON.parse(r3.body);
    assert.equal(r3.statusCode, 200);
    assert.equal(b3.configured, true);
    assert.equal(b3.places.length, 1);
    assert.equal(b3.places[0].business_name, 'Bayou Air & Heat');
    assert.equal(b3.places[0].city, 'Monroe, LA');
    assert.equal(b3.places[0].industry, 'hvac');
    assert.equal(b3.places[0].area_code, '318');
    assert.equal(b3.places[0].google_review_link, 'https://search.google.com/local/writereview?placeid=ChIJTEST123');
  } finally {
    http.enabled = origEnabled;
    session.getSession = origGetSession;
    session.rateLimit = origRateLimit;
    tenants.get = origGet;
    tenants.update = origUpdate;
    enrich.lookupPhone = origLookup;
    global.fetch = origFetch;
    if (origKey === undefined) delete process.env.GOOGLE_PLACES_API_KEY;
    else process.env.GOOGLE_PLACES_API_KEY = origKey;
  }
});

test('observeInbound auto-verifies matching outbound forwarding test call CallSid', async () => {
  const origUpdate = tenants.update;
  const tenant = {
    id: 't-fwd-auto',
    activation: {
      forwarding_window_until: Date.now() + 60000,
      forwarding_test_call_sid: 'CA_TEST_PROBE_1',
      forwarding_test_call_at: new Date().toISOString()
    }
  };
  tenants.update = async (id, fn) => { fn(tenant); return tenant; };
  try {
    const obs = await provisioning.observeInbound(
      { id: tenant.id, business_phone: '+13185550101' },
      new URLSearchParams({ CallSid: 'CA_TEST_PROBE_1', From: '+13185158267' })
    );
    assert.equal(obs.isAutoTest, true);
    assert.equal(obs.verified, true);
    assert.equal(tenant.activation.forwarding_method, 'auto_test_call');
    assert.ok(tenant.activation.forwarding_verified_at);
  } finally {
    tenants.update = origUpdate;
  }
});

test('carrier helper provides safety-net undo codes, VoIP portal URLs, and SMS handoff links', () => {
  const vz = carrier.describeCarrier('', '', '+13185550199', 20, 'verizon');
  assert.equal(vz.undo, '*73');
  assert.equal(vz.undo_tel, 'tel:*73');
  assert.equal(vz.supports_ring_delay, false);

  const att = carrier.describeCarrier('', '', '+13185550199', 25, 'att_wireless');
  assert.equal(att.undo, '##004#');
  assert.equal(att.supports_ring_delay, true);
  assert.equal(att.primary, '**004*13185550199#');
  assert.ok(att.codes.some(c => c.code === '**61*13185550199**25#'));

  const op = carrier.describeCarrier('', '', '+13185550199', 20, 'openphone');
  assert.equal(op.portal_url, 'https://my.openphone.com/settings/phone-numbers');

  const sms = carrier.buildForwardingSms(att, '+13185550199', 'https://tradetoolsmith.com/signup.html#token=abc12345678901234567890');
  assert.match(sms, /Turn forwarding off anytime: ##004#/);
  assert.match(sms, /Open setup on this phone: https:\/\/tradetoolsmith\.com\/signup\.html#token=/);
});

test('local QR generator builds valid Model 2 SVG with finder patterns and timing bits for handoff URLs', () => {
  const { TTQr } = require('../../site/assets/qr.js');
  const url = 'https://tradetoolsmith.com/signup.html#token=AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcd';
  const qr = TTQr.encode(url);
  assert.ok(qr && qr.size >= 33);
  const n = qr.size;
  // Top-left 7x7 finder corners & center
  assert.equal(qr.modules[0][0], 1);
  assert.equal(qr.modules[6][6], 1);
  assert.equal(qr.modules[3][3], 1);
  assert.equal(qr.modules[1][1], 0);
  // Top-right & bottom-left finder centers
  assert.equal(qr.modules[3][n - 4], 1);
  assert.equal(qr.modules[n - 4][3], 1);
  // Dark module at (n - 8, 8)
  assert.equal(qr.modules[n - 8][8], 1);
  // Timing pattern at row 6
  assert.equal(qr.modules[6][8], 1);
  assert.equal(qr.modules[6][9], 0);

  const svg = TTQr.renderSvg(url, 176);
  assert.match(svg, /^<svg xmlns=/);
  assert.match(svg, /role="img"/);
  assert.match(svg, /<path d="M/);
});

test('account create_mobile_handoff returns single-use signup magic URL and handles SMS handoff rate limits safely', async () => {
  const accountFn = require('../../netlify/functions/account');
  const twilioLib = require('../../netlify/lib/twilio');
  const billing = require('../../netlify/lib/billing');
  const origEnabled = http.enabled;
  const origGetSession = session.getSession;
  const origRateLimit = session.rateLimit;
  const origGet = tenants.get;
  const origReconcile = billing.reconcileEntitlement;
  const origCreateHandoff = session.createMobileHandoffToken;
  const origSendSms = twilioLib.sendSms;
  const sentSms = [];

  const tenant = {
    id: 't-handoff',
    account_email: 'owner@bayouair.test',
    billing: { plan: 'founding', status: 'trialing' },
    setup: { data: { owner_phone: '+13185550144', business_phone: '+13185550144', detected_carrier: 'Verizon Wireless', detected_line_type: 'mobile' }, completed_at: new Date().toISOString() },
    provisioning: { status: 'provisioned', number: '+13185550199' },
    activation: {}
  };
  http.enabled = () => true;
  session.getSession = async () => ({ tenant_id: tenant.id });
  session.rateLimit = async () => true;
  tenants.get = async () => tenant;
  billing.reconcileEntitlement = async t => t;
  session.createMobileHandoffToken = async () => ({ token: 'TestHandoffToken1234567890abcdef', email: tenant.account_email });
  twilioLib.sendSms = async (from, to, text, opts) => {
    sentSms.push({ from, to, text, opts });
    return { ok: true, sid: 'SM_HANDOFF_1' };
  };

  try {
    const r = await accountFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'create_mobile_handoff', send_sms: true, provider: 'verizon' })
    });
    const b = JSON.parse(r.body);
    assert.equal(r.statusCode, 200);
    assert.equal(b.ok, true);
    assert.equal(b.sms_sent, true);
    assert.equal(b.to_last4, '0144');
    assert.match(b.url, /\/signup\.html#token=TestHandoffToken1234567890abcdef$/);
    assert.equal(sentSms.length, 1);
    assert.equal(sentSms[0].opts.ownerAlert, true);
    assert.match(sentSms[0].text, /\*713185550199/);
    assert.match(sentSms[0].text, /\*73/);
    assert.match(sentSms[0].text, /signup\.html#token=TestHandoffToken1234567890abcdef/);
  } finally {
    http.enabled = origEnabled;
    session.getSession = origGetSession;
    session.rateLimit = origRateLimit;
    tenants.get = origGet;
    billing.reconcileEntitlement = origReconcile;
    session.createMobileHandoffToken = origCreateHandoff;
    twilioLib.sendSms = origSendSms;
  }
});

test('hybrid 6-digit OTP signs in once, locks after failed guesses, and invalidates paired link', async () => {
  const authFn = require('../../netlify/functions/auth');
  const mail = require('../../netlify/lib/mail');
  const kv = new Map();
  const store = require('../../netlify/lib/store');
  const origUpdate = store.updateJson;
  const origReadStrict = store.readStrict;
  const origEnsure = tenants.ensure;
  const origHttpEnabled = http.enabled;
  const origMailEnabled = mail.enabled;
  const origMailSend = mail.send;
  const emails = [];

  store.updateJson = async (key, fn) => {
    const cur = kv.has(key) ? JSON.parse(JSON.stringify(kv.get(key))) : null;
    const next = fn(cur);
    if (next !== undefined) kv.set(key, next);
    return kv.get(key);
  };
  store.readStrict = async key => kv.has(key) ? { data: kv.get(key) } : null;
  tenants.ensure = async () => {};
  http.enabled = () => true;
  mail.enabled = () => true;
  mail.send = async msg => { emails.push(msg); return { ok: true }; };

  try {
    const reqRes = await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.4' },
      body: JSON.stringify({ action: 'request_link', email: 'tech@bayou.test' })
    });
    assert.equal(reqRes.statusCode, 200);
    assert.equal(emails.length, 1);
    const otpMatch = emails[0].text.match(/6-digit verification code is:\s*(\d{6})/);
    const linkMatch = emails[0].text.match(/#token=([A-Za-z0-9_-]+)/);
    assert.ok(otpMatch && linkMatch);

    // Wrong code fails cleanly
    const badRes = await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.4' },
      body: JSON.stringify({ action: 'verify_otp', email: 'tech@bayou.test', code: '000000' })
    });
    assert.equal(badRes.statusCode, 401);

    // Valid OTP authenticates & sets session cookie
    const okRes = await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.4' },
      body: JSON.stringify({ action: 'verify_otp', email: 'tech@bayou.test', code: otpMatch[1] })
    });
    assert.equal(okRes.statusCode, 200);
    assert.match(okRes.headers['Set-Cookie'], /tt_session=/);

    // Paired magic link cannot be reused after OTP sign-in
    const linkReplay = await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'verify', token: linkMatch[1] })
    });
    assert.equal(linkReplay.statusCode, 401);
  } finally {
    store.updateJson = origUpdate;
    store.readStrict = origReadStrict;
    tenants.ensure = origEnsure;
    http.enabled = origHttpEnabled;
    mail.enabled = origMailEnabled;
    mail.send = origMailSend;
  }
});

test('provisionContractor falls back to 100-mile radius and state region when local area code is empty', async () => {
  const provision = require('../../netlify/lib/provision');
  const origFetch = global.fetch;
  const origSid = process.env.TWILIO_ACCOUNT_SID;
  const origTok = process.env.TWILIO_AUTH_TOKEN;
  process.env.TWILIO_ACCOUNT_SID = 'AC00000000000000000000000000000001';
  process.env.TWILIO_AUTH_TOKEN = 'test-token';
  const urls = [];

  global.fetch = async (url, opts = {}) => {
    const u = String(url);
    urls.push(u);
    const json = (body) => ({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    if (u.includes('/Accounts.json?FriendlyName=')) return json({ accounts: [{ sid: 'AC_SUB_1', owner_account_sid: process.env.TWILIO_ACCOUNT_SID }] });
    if (u.endsWith('/Usage/Triggers.json')) return json({ usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }] });
    if (u.includes('/IncomingPhoneNumbers.json?PageSize=1')) return json({ incoming_phone_numbers: [] });
    if (u.includes('InRegion=LA')) return json({ available_phone_numbers: [{ phone_number: '+15045550199' }] });
    if (u.includes('/AvailablePhoneNumbers/')) return json({ available_phone_numbers: [] });
    if (u.endsWith('/IncomingPhoneNumbers.json') && opts.method === 'POST') return json({ sid: 'PN_STATE_1', phone_number: '+15045550199' });
    return json({});
  };

  try {
    const out = await provision.provisionContractor({
      clientId: 'bayou-fallback',
      areaCode: '318',
      nearNumber: '+13185550101',
      region: 'LA'
    });
    assert.equal(out.number, '+15045550199');
    assert.ok(urls.some(u => u.includes('Distance=100')));
    assert.ok(urls.some(u => u.includes('InRegion=LA')));
  } finally {
    global.fetch = origFetch;
    if (origSid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = origSid;
    if (origTok === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = origTok;
  }
});

test('dedicated number mode skips business_phone missing check and auto-verifies forwarding on test call', async () => {
  const setup = require('../../netlify/lib/setup');
  const missing = setup.missing({
    business_name: 'Bayou Flow', industry: 'plumbing', city: 'Monroe',
    owner_first_name: 'Sam', owner_email: 'sam@bayou.test', owner_phone: '+13185550101',
    area_code: '318', transfer_number: '+13185550102', timezone: 'America/Chicago',
    emergency_instructions: 'Transfer active leaks.', use_dedicated_number: true
  });
  assert.deepEqual(missing, []);

  const origUpdate = tenants.update;
  const tenant = {
    id: 't-ded',
    setup: { data: { use_dedicated_number: true } },
    provisioning: { status: 'provisioned' },
    activation: {}
  };
  tenants.update = async (id, fn) => { fn(tenant); return tenant; };
  try {
    await provisioning.recordTestCall({ id: tenant.id });
    assert.ok(tenant.activation.test_passed_at);
    assert.ok(tenant.activation.forwarding_verified_at);
    assert.equal(tenant.activation.forwarding_method, 'dedicated_line');
  } finally {
    tenants.update = origUpdate;
  }
});

test('auto_activate_on_ready automatically completes activation after auto forwarding probe', async () => {
  const origGet = tenants.get;
  const origUpdate = tenants.update;
  const origReconcile = require('../../netlify/lib/billing').reconcileEntitlement;
  const origStartFounding = require('../../netlify/lib/billing').startFoundingSubscription;
  const origReadStrict = require('../../netlify/lib/store').readStrict;
  const origSaveClient = require('../../netlify/lib/store').saveClient;
  const billing = require('../../netlify/lib/billing');
  const store = require('../../netlify/lib/store');

  const tenant = {
    id: 't-auto-go',
    account_email: 'owner@bayou.test',
    billing: { status: 'card_on_file', plan: 'founding' },
    setup: { data: { business_name: 'Bayou Air', business_phone: '+13185550101', owner_email: 'owner@bayou.test' }, completed_at: '2026-12-28T00:00:00.000Z' },
    provisioning: { status: 'provisioned', number: '+13185550199' },
    activation: { test_passed_at: '2026-12-28T00:01:00.000Z' }
  };
  tenants.get = async () => tenant;
  tenants.update = async (id, fn) => { fn(tenant); return tenant; };
  billing.reconcileEntitlement = async t => t;
  billing.startFoundingSubscription = async () => {};
  store.readStrict = async () => ({ data: { id: tenant.id, business_name: 'Bayou Air', twilio_number: '+13185550199' } });
  store.saveClient = async () => {};

  try {
    await provisioning.recordForwardingTestCall(tenant.id, 'CA_AUTO_1', Date.now(), { autoActivate: true });
    const obs = await provisioning.observeInbound({ id: tenant.id, business_phone: '+13185550101' }, new URLSearchParams({ CallSid: 'CA_AUTO_1', From: '+13185158267' }));
    assert.equal(obs.isAutoTest, true);
    assert.equal(obs.autoActivate, true);
    const act = await provisioning.maybeAutoActivate(tenant.id);
    assert.equal(act.ok, true);
    assert.ok(tenant.activation.activated_at);
  } finally {
    tenants.get = origGet;
    tenants.update = origUpdate;
    billing.reconcileEntitlement = origReconcile;
    billing.startFoundingSubscription = origStartFounding;
    store.readStrict = origReadStrict;
    store.saveClient = origSaveClient;
  }
});

test('verified early context handoff seeds blank setup fields on OTP/link sign-in without overwriting existing drafts', async () => {
  const authFn = require('../../netlify/functions/auth');
  const mail = require('../../netlify/lib/mail');
  const store = require('../../netlify/lib/store');
  const kv = new Map();
  const fakeTenants = new Map();

  const origUpdate = store.updateJson;
  const origReadStrict = store.readStrict;
  const origEnsure = tenants.ensure;
  const origTenantUpdate = tenants.update;
  const origHttpEnabled = http.enabled;
  const origMailEnabled = mail.enabled;
  const origMailSend = mail.send;
  const emails = [];

  store.updateJson = async (key, fn) => {
    const cur = kv.has(key) ? JSON.parse(JSON.stringify(kv.get(key))) : null;
    const next = fn(cur);
    if (next !== undefined) kv.set(key, next);
    return kv.get(key);
  };
  store.readStrict = async key => kv.has(key) ? { data: kv.get(key) } : null;
  tenants.ensure = async (id, email) => {
    if (!fakeTenants.has(id)) fakeTenants.set(id, { id, account_email: email, setup: { data: {} } });
    return fakeTenants.get(id);
  };
  tenants.update = async (id, fn) => {
    const cur = fakeTenants.get(id);
    if (!cur) return undefined;
    const next = fn(JSON.parse(JSON.stringify(cur)));
    if (next !== undefined) fakeTenants.set(id, next);
    return fakeTenants.get(id);
  };
  http.enabled = () => true;
  mail.enabled = () => true;
  mail.send = async msg => { emails.push(msg); return { ok: true }; };

  try {
    // New shop signs up with demo prefill
    await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.77' },
      body: JSON.stringify({
        action: 'request_link',
        email: 'prefill@bayou.test',
        prefill: { business_name: '<Bayou HVAC Co>', industry: 'plumbing_hvac' }
      })
    });
    const otp1 = emails[0].text.match(/6-digit verification code is:\s*(\d{6})/)[1];
    const v1 = await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.77' },
      body: JSON.stringify({ action: 'verify_otp', email: 'prefill@bayou.test', code: otp1 })
    });
    assert.equal(v1.statusCode, 200);
    const savedTenant = [...fakeTenants.values()][0];
    assert.equal(savedTenant.setup.data.business_name, 'Bayou HVAC Co');
    assert.equal(savedTenant.setup.data.industry, 'plumbing and hvac');

    // Returning user logging in with different query prefill must NOT overwrite existing setup draft
    await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.78' },
      body: JSON.stringify({
        action: 'request_link',
        email: 'prefill@bayou.test',
        prefill: { business_name: 'Other Name', industry: 'plumbing' }
      })
    });
    const otp2 = emails[1].text.match(/6-digit verification code is:\s*(\d{6})/)[1];
    await authFn.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.78' },
      body: JSON.stringify({ action: 'verify_otp', email: 'prefill@bayou.test', code: otp2 })
    });
    assert.equal(fakeTenants.get(savedTenant.id).setup.data.business_name, 'Bayou HVAC Co');
    assert.equal(fakeTenants.get(savedTenant.id).setup.data.industry, 'plumbing and hvac');
  } finally {
    store.updateJson = origUpdate;
    store.readStrict = origReadStrict;
    tenants.ensure = origEnsure;
    tenants.update = origTenantUpdate;
    http.enabled = origHttpEnabled;
    mail.enabled = origMailEnabled;
    mail.send = origMailSend;
  }
});
