require('./harness');
const test = require('node:test');
const assert = require('node:assert/strict');
const retell = require('../../netlify/lib/retell');
const carrier = require('../../netlify/lib/carrier');
const store = require('../../netlify/lib/store');
const autofill = require('../../netlify/functions/setup-autofill');
const twilioVoice = require('../../netlify/functions/twilio-voice');
const termsAccept = require('../../netlify/functions/terms-accept');

test('retell.registerPhoneCall injects full voice_profile and gates booking_link', async () => {
  let captured = null;
  const mockFetch = async (url, opts) => {
    captured = JSON.parse(opts.body);
    return { ok: true, json: async () => ({ call_id: 'call_prof_1' }) };
  };
  const client = {
    id: 'shop-prof',
    business_name: 'Bayou Comfort',
    trade: 'hvac',
    city: 'Monroe, LA',
    booking_enabled: false,
    booking_link: 'https://cal.example.test/bayou',
    voice_profile: {
      services: 'AC repair, heat pumps, duct cleaning',
      service_area: 'Monroe, West Monroe, Ouachita Parish',
      business_hours: 'Mon-Fri 7am-6pm',
      timezone: 'America/Chicago',
      emergency_instructions: 'Transfer active refrigerant leaks or no-heat under 40F',
      faqs: 'Q: Free estimates? A: Yes on system replacements.'
    }
  };
  const callId = await retell.registerPhoneCall({
    client,
    caller: '+13185550111',
    toNumber: '+13185550199',
    callSid: 'CA123',
    textOk: false,
    env: { RETELL_API_KEY: 'rk', RETELL_AGENT_ID: 'ag' },
    fetchImpl: mockFetch
  });
  assert.equal(callId, 'call_prof_1');
  const vars = captured.retell_llm_dynamic_variables;
  assert.equal(vars.services, 'AC repair, heat pumps, duct cleaning');
  assert.equal(vars.service_area, 'Monroe, West Monroe, Ouachita Parish');
  assert.equal(vars.business_hours, 'Mon-Fri 7am-6pm');
  assert.equal(vars.timezone, 'America/Chicago');
  assert.equal(vars.emergency_instructions, 'Transfer active refrigerant leaks or no-heat under 40F');
  assert.equal(vars.faqs, 'Q: Free estimates? A: Yes on system replacements.');
  assert.equal(vars.booking_link, '');

  // Enabled booking_link with https:// should pass through
  await retell.registerPhoneCall({
    client: { ...client, booking_enabled: true },
    caller: '+13185550111',
    toNumber: '+13185550199',
    callSid: 'CA124',
    textOk: false,
    env: { RETELL_API_KEY: 'rk', RETELL_AGENT_ID: 'ag' },
    fetchImpl: mockFetch
  });
  assert.equal(captured.retell_llm_dynamic_variables.booking_link, 'https://cal.example.test/bayou');
});

test('carrier helper uses **004*1[number]# for T-Mobile and AT&T Wireless with iOS timer option', () => {
  const tm = carrier.describeCarrier('T-Mobile USA', 'mobile', '+13185158267');
  assert.equal(tm.provider, 'tmobile');
  assert.equal(tm.primary, '**004*13185158267#');
  assert.equal(tm.primary_tel, 'tel:**004*13185158267%23');
  assert.equal(tm.undo, '##004#');
  assert.ok(tm.codes.some(c => c.code === '**61*13185158267**15#'));
  assert.match(tm.note, /Settings > Apps > Phone > Live Voicemail/);

  const att = carrier.describeCarrier('AT&T Mobility', 'mobile', '+13185158267', 15);
  assert.equal(att.provider, 'att_wireless');
  assert.equal(att.primary, '**004*13185158267#');
  assert.ok(att.codes.some(c => c.code === '**61*13185158267**15#'));

  const vz = carrier.describeCarrier('Verizon Wireless', 'mobile', '+13185158267');
  assert.equal(vz.primary, '*713185158267');
  assert.equal(vz.undo, '*73');
});

test('setup-autofill SSRF guard blocks private hosts and extracts website signals safely', async () => {
  const { assertSafePublicUrl, extractWebsiteSignals, handleScrapeWebsite } = autofill._internals;
  const pubLookup = async () => [{ address: '93.184.216.34' }];
  const privLookup = async () => [{ address: '169.254.169.254' }];

  assert.equal(await assertSafePublicUrl('http://127.0.0.1/admin', pubLookup), null);
  assert.equal(await assertSafePublicUrl('http://localhost:3000/', pubLookup), null);
  assert.equal(await assertSafePublicUrl('http://169.254.169.254/latest/meta-data', pubLookup), null);
  assert.equal(await assertSafePublicUrl('file:///etc/passwd', pubLookup), null);
  assert.equal(await assertSafePublicUrl('https://evil.example.test', privLookup), null);
  assert.ok(await assertSafePublicUrl('https://bayoucomfort.example.com', pubLookup));

  // Redirect to private IP must be blocked
  const blocked = await handleScrapeWebsite(
    { url: 'https://bayoucomfort.example.com' },
    {
      lookupImpl: pubLookup,
      fetchImpl: async () => ({
        status: 302,
        ok: false,
        headers: { get: k => (k.toLowerCase() === 'location' ? 'http://127.0.0.1/secret' : null) }
      })
    }
  );
  assert.equal(blocked.code, 400);
  assert.equal(blocked.body.error, 'blocked_redirect');

  const html = `
    <html><head><title>Bayou Comfort HVAC</title><script>alert(1)</script></head>
    <body>
      <h1>Proudly serving Monroe, West Monroe, and Ruston.</h1>
      <p>Services: AC repair, heating repair, duct cleaning, and water heater installs.</p>
      <p>Hours: Mon-Fri 7am-6pm, Sat 8am-2pm</p>
      <p>Call (318) 555-0144 for same-day emergency HVAC service.</p>
      <p>Do you offer financing?</p>
      <p>Yes, we offer flexible financing on new installations.</p>
    </body></html>
  `;
  const signals = extractWebsiteSignals(html, 'https://bayoucomfort.example.com');
  assert.equal(signals.title, 'Bayou Comfort HVAC');
  assert.match(signals.services, /ac repair/);
  assert.match(signals.services, /water heater/);
  assert.match(signals.service_area, /Monroe/);
  assert.match(signals.business_hours, /Mon-Fri/);
  assert.match(signals.faqs, /Do you offer financing\?/);
  assert.equal(signals.business_phone, '+13185550144');
});

test('twilio-voice runs Retell registration concurrently and returns SIP TwiML', async () => {
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const prevRk = process.env.RETELL_API_KEY;
  const prevRa = process.env.RETELL_AGENT_ID;
  const origFetch = global.fetch;

  process.env.TWILIO_ACCOUNT_SID = 'ACmain';
  process.env.TWILIO_AUTH_TOKEN = 'maintoken';
  process.env.RETELL_API_KEY = 'rk_test';
  process.env.RETELL_AGENT_ID = 'ag_test';

  let sentVars = null;
  global.fetch = async (url, opts) => {
    if (String(url).includes('/v2/register-phone-call')) {
      sentVars = JSON.parse(opts.body).retell_llm_dynamic_variables;
      return { ok: true, json: async () => ({ call_id: 'call_parallel_1' }) };
    }
    throw new Error('unexpected fetch: ' + url);
  };

  try {
    await store.saveClient({
      id: 'shop-fast',
      business_name: 'Delta Plumbing',
      trade: 'plumbing',
      city: 'Shreveport, LA',
      twilio_number: '+13185550188',
      owner_phone: '+13185550101',
      ai_receptionist: true,
      voice_profile: {
        services: 'drain cleaning, leak repair',
        business_hours: 'Mon-Fri 8am-5pm'
      }
    });
    const params = { AccountSid: 'ACmain', CallSid: 'CA_FAST_1', From: '+13185550222', To: '+13185550188' };
    const rawUrl = 'https://app.test/.netlify/functions/twilio-voice';
    const data = rawUrl + Object.keys(params).sort().map(k => k + params[k]).join('');
    const signature = require('node:crypto').createHmac('sha1', 'maintoken').update(data).digest('base64');
    const res = await twilioVoice.handler({
      httpMethod: 'POST', rawUrl,
      headers: { host: 'app.test', 'x-twilio-signature': signature },
      body: new URLSearchParams(params).toString()
    });
    assert.equal(res.statusCode, 200);
    assert.match(res.body, /sip:call_parallel_1@sip\.retellai\.com;transport=tcp/);
    assert.equal(sentVars.services, 'drain cleaning, leak repair');
    assert.equal(sentVars.business_hours, 'Mon-Fri 8am-5pm');
  } finally {
    global.fetch = origFetch;
    if (prevSid !== undefined) process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok !== undefined) process.env.TWILIO_AUTH_TOKEN = prevTok;
    if (prevRk === undefined) delete process.env.RETELL_API_KEY; else process.env.RETELL_API_KEY = prevRk;
    if (prevRa === undefined) delete process.env.RETELL_AGENT_ID; else process.env.RETELL_AGENT_ID = prevRa;
  }
});

test('terms-accept shows approved 30-day activation trial copy without legacy job-booked promise', async () => {
  await store.saveClient({
    id: 'shop-terms',
    business_name: 'Red River HVAC',
    terms_token: 'tok_123',
    twilio_number: '+13185550177'
  });
  const res = await termsAccept.handler({
    httpMethod: 'GET',
    queryStringParameters: { c: 'shop-terms', t: 'tok_123' },
    headers: {}
  });
  assert.equal(res.statusCode, 200);
  assert.match(res.body, /The first 10 shops pay \$197\/month, locked in as long as you stay\./);
  assert.match(res.body, /Your first 30 days are free after activation/);
  assert.match(res.body, /\$297\/month with no setup fee/);
  assert.doesNotMatch(res.body, /first real job is booked/i);
});

test('session + auth support single-use 6-digit OTP, 5-attempt lockout, and paired magic-link invalidation', async () => {
  const session = require('../../netlify/lib/session');
  const auth = require('../../netlify/functions/auth');
  const prevResend = process.env.RESEND_API_KEY;
  const prevFrom = process.env.LEAD_FROM;
  const prevEnabled = process.env.SELF_SERVE_ENABLED;
  const prevApproved = process.env.SELF_SERVE_RELEASE_APPROVED;
  const origFetch = global.fetch;

  process.env.SELF_SERVE_ENABLED = 'true';
  process.env.SELF_SERVE_RELEASE_APPROVED = 'true';
  process.env.RESEND_API_KEY = 're_test';
  process.env.LEAD_FROM = 'noreply@tradetoolsmith.com';

  const sentEmails = [];
  global.fetch = async (url, opts) => {
    if (String(url).includes('api.resend.com')) {
      sentEmails.push(JSON.parse(opts.body));
      return { ok: true, json: async () => ({ id: 'em_1' }) };
    }
    throw new Error('unexpected fetch: ' + url);
  };

  try {
    // 1. Valid OTP works once and invalidates paired magic link
    const email1 = 'otp1@bayou.test';
    const issued1 = await session.createLoginToken(email1, '198.51.100.1');
    assert.match(issued1.otp, /^\d{6}$/);
    const wrong = await session.redeemLoginOtp(email1, issued1.otp === '000000' ? '111111' : '000000', '198.51.100.1');
    assert.equal(wrong, null);
    const okOtp = await session.redeemLoginOtp(email1, issued1.otp, '198.51.100.1');
    assert.ok(okOtp && okOtp.session);
    assert.equal(await session.redeemLoginOtp(email1, issued1.otp, '198.51.100.1'), null, 'OTP must be single-use');
    assert.equal(await session.redeemLoginToken(issued1.token), null, 'paired magic link must be invalidated');

    // 2. Magic link works once and invalidates paired OTP
    const email2 = 'otp2@bayou.test';
    const issued2 = await session.createLoginToken(email2, '198.51.100.2');
    const okLink = await session.redeemLoginToken(issued2.token);
    assert.ok(okLink && okLink.session);
    assert.equal(await session.redeemLoginOtp(email2, issued2.otp, '198.51.100.2'), null, 'paired OTP must be invalidated');

    // 3. 5 wrong attempts lock out the OTP
    const email3 = 'otp3@bayou.test';
    const issued3 = await session.createLoginToken(email3, '198.51.100.3');
    const badCode = issued3.otp === '000000' ? '999999' : '000000';
    for (let i = 0; i < 5; i++) {
      assert.equal(await session.redeemLoginOtp(email3, badCode, '198.51.100.3'), null);
    }
    assert.equal(await session.redeemLoginOtp(email3, issued3.otp, '198.51.100.3'), null, 'locked out after 5 wrong tries');

    // 4. auth.js request_link sends both 6-digit code and link; verify_otp signs in
    const email4 = 'otp4@bayou.test';
    const reqRes = await auth.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.4' },
      body: JSON.stringify({ action: 'request_link', email: email4 })
    });
    assert.equal(reqRes.statusCode, 200);
    const mailBody = sentEmails.at(-1);
    const codeMatch = /code is:\s*(\d{6})/.exec(mailBody.text);
    assert.ok(codeMatch, 'email text must contain 6-digit code');
    assert.match(mailBody.text, /#token=[\w-]+/);

    const verifyRes = await auth.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '198.51.100.4' },
      body: JSON.stringify({ action: 'verify_otp', email: email4, code: codeMatch[1] })
    });
    assert.equal(verifyRes.statusCode, 200);
    assert.match(verifyRes.headers['Set-Cookie'], /^tt_session=/);
  } finally {
    global.fetch = origFetch;
    if (prevResend === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = prevResend;
    if (prevFrom === undefined) delete process.env.LEAD_FROM; else process.env.LEAD_FROM = prevFrom;
    if (prevEnabled === undefined) delete process.env.SELF_SERVE_ENABLED; else process.env.SELF_SERVE_ENABLED = prevEnabled;
    if (prevApproved === undefined) delete process.env.SELF_SERVE_RELEASE_APPROVED; else process.env.SELF_SERVE_RELEASE_APPROVED = prevApproved;
  }
});

test('setup.missing skips business_phone only when use_dedicated_number is true', () => {
  const setup = require('../../netlify/lib/setup');
  const base = {
    business_name: 'Delta Plumbing',
    industry: 'plumbing',
    city: 'Monroe, LA',
    owner_first_name: 'Sam',
    owner_email: 'sam@delta.test',
    owner_phone: '+13185550101',
    area_code: '318',
    transfer_number: '+13185550102',
    services: 'Leak repair, drain cleaning',
    service_area: 'Monroe',
    business_hours: 'Mon-Fri 8am-5pm',
    timezone: 'America/Chicago',
    emergency_instructions: 'Transfer active leaks'
  };
  assert.deepEqual(setup.missing(base), ['business_phone']);
  assert.deepEqual(setup.missing({ ...base, use_dedicated_number: false }), ['business_phone']);
  assert.deepEqual(setup.missing({ ...base, use_dedicated_number: true }), []);
});

test('provision.js falls back through 50mi, 100mi NearNumber, and optional region pool', async () => {
  const provision = require('../../netlify/lib/provision');
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const prevRegion = process.env.PROVISION_REGION_FALLBACK;
  const origFetch = global.fetch;

  process.env.TWILIO_ACCOUNT_SID = 'ACmain123';
  process.env.TWILIO_AUTH_TOKEN = 'tok123';

  const makeMock = ({ hitAt }) => {
    const calls = [];
    const fn = async (url, opts) => {
      const u = String(url);
      calls.push({ url: u, method: opts && opts.method || 'GET', body: opts && opts.body });
      if (u.includes('/Accounts.json?')) return { ok: true, json: async () => ({ accounts: [] }) };
      if (u.endsWith('/Accounts.json') && opts && opts.method === 'POST') return { ok: true, json: async () => ({ sid: 'ACsub123' }) };
      if (u.includes('/Usage/Triggers.json')) return { ok: true, json: async () => ({ usage_triggers: [{ callback_url: `${(process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '')}/.netlify/functions/usage-alert` }] }) };
      if (u.includes('/AvailablePhoneNumbers/US/Local.json')) {
        if (hitAt === '100' && u.includes('Distance=100')) return { ok: true, json: async () => ({ available_phone_numbers: [{ phone_number: '+13185550910' }] }) };
        if (hitAt === 'region' && !u.includes('AreaCode=') && !u.includes('NearNumber=')) return { ok: true, json: async () => ({ available_phone_numbers: [{ phone_number: '+15125550999' }] }) };
        return { ok: true, json: async () => ({ available_phone_numbers: [] }) };
      }
      if (u.endsWith('/IncomingPhoneNumbers.json') && opts && opts.method === 'POST') {
        const bought = new URLSearchParams(opts.body).get('PhoneNumber');
        return { ok: true, json: async () => ({ sid: 'PN123', phone_number: bought }) };
      }
      throw new Error('unexpected twilio call: ' + u);
    };
    return { calls, fn };
  };

  try {
    // 1. Distance=50 empty -> Distance=100 succeeds
    delete process.env.PROVISION_REGION_FALLBACK;
    const m1 = makeMock({ hitAt: '100' });
    global.fetch = m1.fn;
    const res1 = await provision.provisionContractor({ clientId: 'shop-wide1', areaCode: '318', nearNumber: '+13185550101' });
    assert.equal(res1.number, '+13185550910');
    assert.ok(m1.calls.some(c => c.url.includes('Distance=50')));
    assert.ok(m1.calls.some(c => c.url.includes('Distance=100')));

    // 2. AreaCode + 50 + 100 empty, PROVISION_REGION_FALLBACK=true -> local US pool succeeds
    process.env.PROVISION_REGION_FALLBACK = 'true';
    const m2 = makeMock({ hitAt: 'region' });
    global.fetch = m2.fn;
    const res2 = await provision.provisionContractor({ clientId: 'shop-wide2', areaCode: '318', nearNumber: '+13185550101' });
    assert.equal(res2.number, '+15125550999');
    assert.ok(m2.calls.some(c => c.url.includes('/AvailablePhoneNumbers/US/Local.json?VoiceEnabled=true')));
  } finally {
    global.fetch = origFetch;
    if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = prevTok;
    if (prevRegion === undefined) delete process.env.PROVISION_REGION_FALLBACK; else process.env.PROVISION_REGION_FALLBACK = prevRegion;
  }
});

test('provisioning pre-provisions early, verifies probeCallSid with auto-activate, and enforces dedicated confirmation', async () => {
  const tenants = require('../../netlify/lib/tenants');
  const billing = require('../../netlify/lib/billing');
  const provisioning = require('../../netlify/lib/provisioning');
  const origReconcile = billing.reconcileEntitlement;
  billing.reconcileEntitlement = async t => t;
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const prevRk = process.env.RETELL_API_KEY;
  const prevRa = process.env.RETELL_AGENT_ID;
  const origFetch = global.fetch;

  process.env.TWILIO_ACCOUNT_SID = 'ACmain123';
  process.env.TWILIO_AUTH_TOKEN = 'tok123';
  process.env.RETELL_API_KEY = 'rk_test';
  process.env.RETELL_AGENT_ID = 'ag_test';

  global.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes('/Accounts.json?')) return { ok: true, json: async () => ({ accounts: [] }) };
    if (u.endsWith('/Accounts.json') && opts && opts.method === 'POST') return { ok: true, json: async () => ({ sid: 'ACsubP' }) };
    if (u.includes('/Usage/Triggers.json')) return { ok: true, json: async () => ({ usage_triggers: [{ callback_url: `${(process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '')}/.netlify/functions/usage-alert` }] }) };
    if (u.includes('/AvailablePhoneNumbers/US/Local.json')) return { ok: true, json: async () => ({ available_phone_numbers: [{ phone_number: '+13185550777' }] }) };
    if (u.endsWith('/IncomingPhoneNumbers.json') && opts && opts.method === 'POST') return { ok: true, json: async () => ({ sid: 'PNP', phone_number: '+13185550777' }) };
    if (u.includes('/IncomingPhoneNumbers/PNP.json')) {
      return { ok: true, json: async () => ({ voice_url: `${(process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '')}/.netlify/functions/twilio-voice` }) };
    }
    throw new Error('unexpected fetch: ' + u);
  };

  try {
    // 1. Pre-provision when entitled + area_code, even before setup.completed_at
    const tid = 'shop-preprov-1';
    await tenants.ensure(tid, 'pre@bayou.test');
    await tenants.update(tid, t => {
      t.billing = { ...t.billing, status: 'card_on_file', plan: 'standard' };
      t.setup = { data: { area_code: '318', business_phone: '+13185550111' }, completed_at: null };
      return t;
    });
    assert.equal(provisioning.preProvisionReady(await tenants.get(tid)), true);
    assert.equal(await provisioning.maybeQueue(tid), true);
    assert.equal(await provisioning.run(tid), 'provisioned');
    const preClient = await store.readStrict(`clients/${tid}`);
    assert.equal(preClient.data.active, false, 'must stay inactive until setup is completed');
    assert.equal(preClient.data.ai_receptionist, false, 'must stay ai_receptionist:false until setup is completed');

    // 2. probeCallSid match + auto_activate_on_ready triggers activation once test_passed_at is set
    await tenants.update(tid, t => {
      t.setup.completed_at = new Date().toISOString();
      t.activation.test_passed_at = new Date().toISOString();
      return t;
    });
    await provisioning.startForwardingCheck(tid, Date.now(), { probeCallSid: 'CA_PROBE_99', autoActivate: true });
    await provisioning.observeInbound({ id: tid, business_phone: '+13185550111' }, new URLSearchParams({ CallSid: 'CA_PROBE_99' }));
    const afterProbe = await tenants.get(tid);
    assert.equal(afterProbe.activation.forwarding_method, 'auto_probe');
    assert.ok(afterProbe.activation.forwarding_verified_at);
    assert.ok(afterProbe.activation.activated_at);

    // 3. confirmDedicatedNumber enforces use_dedicated_number and test_passed_at
    const tid2 = 'shop-ded-1';
    await tenants.ensure(tid2, 'ded@bayou.test');
    await tenants.update(tid2, t => {
      t.billing = { ...t.billing, status: 'card_on_file', plan: 'standard' };
      t.provisioning = { ...t.provisioning, status: 'provisioned', number: '+13185550888' };
      t.setup = { data: { use_dedicated_number: false }, completed_at: new Date().toISOString() };
      return t;
    });
    assert.equal((await provisioning.confirmDedicatedNumber(tid2)).error, 'dedicated_mode_not_enabled');
    await tenants.update(tid2, t => { t.setup.data.use_dedicated_number = true; return t; });
    assert.equal((await provisioning.confirmDedicatedNumber(tid2)).error, 'test_call_required');
    await tenants.update(tid2, t => { t.activation.test_passed_at = new Date().toISOString(); return t; });
    const dedOk = await provisioning.confirmDedicatedNumber(tid2, { autoActivate: true });
    assert.equal(dedOk.ok, true);
    assert.equal(dedOk.auto_activated, true);
    assert.equal((await tenants.get(tid2)).activation.forwarding_method, 'dedicated_line');
  } finally {
    billing.reconcileEntitlement = origReconcile;
    global.fetch = origFetch;
    if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = prevTok;
    if (prevRk === undefined) delete process.env.RETELL_API_KEY; else process.env.RETELL_API_KEY = prevRk;
    if (prevRa === undefined) delete process.env.RETELL_AGENT_ID; else process.env.RETELL_AGENT_ID = prevRa;
  }
});

test('account API exposes carrier block, toggles line mode/prefs, and handles SMS/probe gracefully', async () => {
  const session = require('../../netlify/lib/session');
  const tenants = require('../../netlify/lib/tenants');
  const billing = require('../../netlify/lib/billing');
  const account = require('../../netlify/functions/account');
  const origReconcile = billing.reconcileEntitlement;
  billing.reconcileEntitlement = async t => t;
  const prevEnabled = process.env.SELF_SERVE_ENABLED;
  const prevApproved = process.env.SELF_SERVE_RELEASE_APPROVED;
  const prevFrom = process.env.OWNER_ALERT_FROM_NUMBER;
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const origFetch = global.fetch;

  process.env.SELF_SERVE_ENABLED = 'true';
  process.env.SELF_SERVE_RELEASE_APPROVED = 'true';
  delete process.env.OWNER_ALERT_FROM_NUMBER;
  process.env.TWILIO_ACCOUNT_SID = 'ACmain';
  process.env.TWILIO_AUTH_TOKEN = 'maintoken';

  try {
    const issued = await session.createLoginToken('acct-upg@bayou.test', '198.51.100.9');
    const signed = await session.redeemLoginOtp('acct-upg@bayou.test', issued.otp, '198.51.100.9');
    const cookie = `tt_session=${signed.session}`;
    await tenants.update(signed.tenant_id, t => {
      t.billing = { ...t.billing, status: 'card_on_file', plan: 'standard' };
      t.provisioning = { ...t.provisioning, status: 'provisioned', number: '+13185158267' };
      t.setup = {
        data: {
          business_phone: '+13185550111',
          owner_phone: '+13185550101',
          detected_carrier: 'T-Mobile USA',
          detected_line_type: 'mobile',
          use_dedicated_number: false
        },
        completed_at: new Date().toISOString()
      };
      t.activation.test_passed_at = new Date().toISOString();
      return t;
    });

    const getRes = await account.handler({ httpMethod: 'GET', headers: { cookie }, queryStringParameters: {} });
    assert.equal(getRes.statusCode, 200);
    const body = JSON.parse(getRes.body);
    assert.equal(body.carrier.provider, 'tmobile');
    assert.equal(body.carrier.primary, '**004*13185158267#');

    const postAcct = async payload => {
      const r = await account.handler({
        httpMethod: 'POST',
        headers: { cookie, 'content-type': 'application/json', origin: 'https://tradetoolsmith.com' },
        body: JSON.stringify(payload)
      });
      return { code: r.statusCode, body: JSON.parse(r.body) };
    };

    // Unconfigured OWNER_ALERT_FROM_NUMBER returns graceful 503
    assert.equal((await postAcct({ action: 'send_forwarding_sms' })).code, 503);
    assert.equal((await postAcct({ action: 'auto_test_forwarding' })).code, 503);

    // Carrier prefs override & ring seconds
    assert.equal((await postAcct({ action: 'set_carrier_prefs', carrier_override: 'att_wireless', ring_seconds: '15' })).code, 200);
    const afterPrefs = JSON.parse((await account.handler({ httpMethod: 'GET', headers: { cookie }, queryStringParameters: {} })).body);
    assert.equal(afterPrefs.carrier.provider, 'att_wireless');
    assert.equal(afterPrefs.carrier.ring_seconds, 15);

    // Mocked Twilio for SMS handoff and outbound probe
    process.env.OWNER_ALERT_FROM_NUMBER = '+13185550900';
    process.env.TWILIO_ACCOUNT_SID = 'ACmain123';
    process.env.TWILIO_AUTH_TOKEN = 'tok123';
    global.fetch = async url => {
      if (String(url).includes('/Messages.json')) return { ok: true, json: async () => ({ sid: 'SM_FWD_1' }) };
      if (String(url).includes('/Calls.json')) return { ok: true, json: async () => ({ sid: 'CA_FWD_1' }) };
      throw new Error('unexpected fetch: ' + url);
    };
    const smsRes = await postAcct({ action: 'send_forwarding_sms' });
    assert.equal(smsRes.code, 200);
    assert.equal(smsRes.body.to_last4, '0101');
    const probeRes = await postAcct({ action: 'auto_test_forwarding', auto_activate: true });
    assert.equal(probeRes.code, 200);
    assert.equal(probeRes.body.call_sid, 'CA_FWD_1');

    // Toggle line mode to dedicated and confirm
    const modeRes = await postAcct({ action: 'set_line_mode', use_dedicated_number: true });
    assert.equal(modeRes.code, 200);
    assert.equal(modeRes.body.use_dedicated_number, true);
    const confRes = await postAcct({ action: 'confirm_dedicated_number', auto_activate: true });
    assert.equal(confRes.code, 200);
    assert.equal(confRes.body.auto_activated, true);
  } finally {
    billing.reconcileEntitlement = origReconcile;
    global.fetch = origFetch;
    if (prevEnabled === undefined) delete process.env.SELF_SERVE_ENABLED; else process.env.SELF_SERVE_ENABLED = prevEnabled;
    if (prevApproved === undefined) delete process.env.SELF_SERVE_RELEASE_APPROVED; else process.env.SELF_SERVE_RELEASE_APPROVED = prevApproved;
    if (prevFrom === undefined) delete process.env.OWNER_ALERT_FROM_NUMBER; else process.env.OWNER_ALERT_FROM_NUMBER = prevFrom;
    if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = prevTok;
  }
});

test('merged single-call verification auto-activates in reverse order (forwarding first, recordTestCall second)', async () => {
  const tenants = require('../../netlify/lib/tenants');
  const billing = require('../../netlify/lib/billing');
  const provisioning = require('../../netlify/lib/provisioning');
  const origReconcile = billing.reconcileEntitlement;
  billing.reconcileEntitlement = async t => t;

  try {
    const tid = 'shop-merge-1';
    await tenants.ensure(tid, 'merge@bayou.test');
    await tenants.update(tid, t => {
      t.billing = { ...t.billing, status: 'card_on_file', plan: 'standard' };
      t.provisioning = { ...t.provisioning, status: 'provisioned', number: '+13185550666' };
      t.setup = { data: { business_phone: '+13185550122' }, completed_at: new Date().toISOString() };
      return t;
    });

    // Step 1: Probe call fires forwarding webhook first (no test_passed_at yet)
    await provisioning.startForwardingCheck(tid, Date.now(), { probeCallSid: 'CA_MERGE_1', autoActivate: true });
    await provisioning.observeInbound({ id: tid, business_phone: '+13185550122' }, new URLSearchParams({ CallSid: 'CA_MERGE_1' }));
    const mid = await tenants.get(tid);
    assert.ok(mid.activation.forwarding_verified_at);
    assert.equal(mid.activation.activated_at, undefined, 'must wait for real Retell webhook test call');

    // Step 2: Retell webhook completes same call -> recordTestCall auto-activates immediately
    await provisioning.recordTestCall({ id: tid });
    const done = await tenants.get(tid);
    assert.ok(done.activation.test_passed_at);
    assert.ok(done.activation.activated_at);
  } finally {
    billing.reconcileEntitlement = origReconcile;
  }
});

test('account status emits scannable PNG QR data URL and auto_test_dedicated verifies dedicated line', async () => {
  const session = require('../../netlify/lib/session');
  const tenants = require('../../netlify/lib/tenants');
  const billing = require('../../netlify/lib/billing');
  const account = require('../../netlify/functions/account');
  const origReconcile = billing.reconcileEntitlement;
  billing.reconcileEntitlement = async t => t;
  const prevEnabled = process.env.SELF_SERVE_ENABLED;
  const prevApproved = process.env.SELF_SERVE_RELEASE_APPROVED;
  const prevFrom = process.env.OWNER_ALERT_FROM_NUMBER;
  const prevSid = process.env.TWILIO_ACCOUNT_SID;
  const prevTok = process.env.TWILIO_AUTH_TOKEN;
  const origFetch = global.fetch;

  process.env.SELF_SERVE_ENABLED = 'true';
  process.env.SELF_SERVE_RELEASE_APPROVED = 'true';
  delete process.env.OWNER_ALERT_FROM_NUMBER;

  try {
    const issued = await session.createLoginToken('qr-ded@bayou.test', '198.51.100.12');
    const signed = await session.redeemLoginOtp('qr-ded@bayou.test', issued.otp, '198.51.100.12');
    const cookie = `tt_session=${signed.session}`;
    await tenants.update(signed.tenant_id, t => {
      t.billing = { ...t.billing, status: 'card_on_file', plan: 'standard' };
      t.provisioning = { ...t.provisioning, status: 'provisioned', number: '+13185158267' };
      t.setup = {
        data: { detected_carrier: 'T-Mobile USA', detected_line_type: 'mobile', use_dedicated_number: false },
        completed_at: new Date().toISOString()
      };
      return t;
    });

    const getRes = await account.handler({ httpMethod: 'GET', headers: { cookie }, queryStringParameters: {} });
    assert.equal(getRes.statusCode, 200);
    const body = JSON.parse(getRes.body);
    assert.match(body.carrier.primary_qr_url, /^data:image\/png;base64,/);

    const postAcct = async payload => {
      const r = await account.handler({
        httpMethod: 'POST',
        headers: { cookie, 'content-type': 'application/json', origin: 'https://tradetoolsmith.com' },
        body: JSON.stringify(payload)
      });
      return { code: r.statusCode, body: JSON.parse(r.body) };
    };

    // auto_test_dedicated rejects when dedicated mode is off
    assert.equal((await postAcct({ action: 'auto_test_dedicated' })).code, 409);

    // Enable dedicated mode; returns 503 when OWNER_ALERT_FROM_NUMBER missing
    await postAcct({ action: 'set_line_mode', use_dedicated_number: true });
    assert.equal((await postAcct({ action: 'auto_test_dedicated' })).code, 503);

    // Mocked Twilio succeeds and returns call_sid with auto_activate true
    process.env.OWNER_ALERT_FROM_NUMBER = '+13185550900';
    process.env.TWILIO_ACCOUNT_SID = 'ACmain123';
    process.env.TWILIO_AUTH_TOKEN = 'tok123';
    global.fetch = async url => {
      if (String(url).includes('/Calls.json')) return { ok: true, json: async () => ({ sid: 'CA_DED_1' }) };
      throw new Error('unexpected fetch: ' + url);
    };
    const dedRes = await postAcct({ action: 'auto_test_dedicated', auto_activate: true });
    assert.equal(dedRes.code, 200);
    assert.equal(dedRes.body.call_sid, 'CA_DED_1');
    assert.equal(dedRes.body.auto_activate, true);
  } finally {
    billing.reconcileEntitlement = origReconcile;
    global.fetch = origFetch;
    if (prevEnabled === undefined) delete process.env.SELF_SERVE_ENABLED; else process.env.SELF_SERVE_ENABLED = prevEnabled;
    if (prevApproved === undefined) delete process.env.SELF_SERVE_RELEASE_APPROVED; else process.env.SELF_SERVE_RELEASE_APPROVED = prevApproved;
    if (prevFrom === undefined) delete process.env.OWNER_ALERT_FROM_NUMBER; else process.env.OWNER_ALERT_FROM_NUMBER = prevFrom;
    if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID; else process.env.TWILIO_ACCOUNT_SID = prevSid;
    if (prevTok === undefined) delete process.env.TWILIO_AUTH_TOKEN; else process.env.TWILIO_AUTH_TOKEN = prevTok;
  }
});

test('setup-autofill allows read-only pre-signup preview_places while keeping lookup_phone authenticated', async () => {
  const prevEnabled = process.env.SELF_SERVE_ENABLED;
  const prevApproved = process.env.SELF_SERVE_RELEASE_APPROVED;
  const prevPlaces = process.env.GOOGLE_PLACES_API_KEY;
  process.env.SELF_SERVE_ENABLED = 'true';
  process.env.SELF_SERVE_RELEASE_APPROVED = 'true';
  delete process.env.GOOGLE_PLACES_API_KEY;

  try {
    const previewRes = await autofill.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '203.0.113.44' },
      body: JSON.stringify({ action: 'preview_places', query: 'Bayou Plumbing Monroe LA' })
    });
    assert.equal(previewRes.statusCode, 200);
    assert.equal(JSON.parse(previewRes.body).configured, false);

    const lookupRes = await autofill.handler({
      httpMethod: 'POST',
      headers: { 'content-type': 'application/json', 'x-nf-client-connection-ip': '203.0.113.44' },
      body: JSON.stringify({ action: 'lookup_phone', phone: '3185550101' })
    });
    assert.equal(lookupRes.statusCode, 401);
  } finally {
    if (prevEnabled === undefined) delete process.env.SELF_SERVE_ENABLED; else process.env.SELF_SERVE_ENABLED = prevEnabled;
    if (prevApproved === undefined) delete process.env.SELF_SERVE_RELEASE_APPROVED; else process.env.SELF_SERVE_RELEASE_APPROVED = prevApproved;
    if (prevPlaces === undefined) delete process.env.GOOGLE_PLACES_API_KEY; else process.env.GOOGLE_PLACES_API_KEY = prevPlaces;
  }
});


