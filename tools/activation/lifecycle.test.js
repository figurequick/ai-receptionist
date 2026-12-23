const w = require('./fakes');
const test = require('node:test');
const assert = require('node:assert');
const tenants = require('../../netlify/lib/tenants');
const offer = require('../../netlify/lib/offer');
const provisioning = require('../../netlify/lib/provisioning');
const { TERMS_VERSION } = require('../../netlify/lib/terms');

test.beforeEach(() => w.reset());

const tenantOf = async cookie => {
  const email = (await w.view(cookie)).email;
  for (const id of await tenants.listIds()) if ((await tenants.get(id)).account_email === email) return tenants.get(id);
};
const soon = days => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date(Date.now() + days * 864e5));

async function subscribe(cookie, plan = 'founding') {
  const checkout = await w.act(cookie, 'checkout', { plan, accept_terms: TERMS_VERSION });
  assert.strictEqual(checkout.code, 200, JSON.stringify(checkout.body));
  const id = checkout.body.url.split('/').pop();
  w.completeCheckout(id);
  const result = await w.stripeEvent('checkout.session.completed', { id });
  assert.strictEqual(result.statusCode, 200, result.body);
  return id;
}

async function provisionedTenant(email = 'sam@bayou.test', extra = {}) {
  const { cookie } = await w.signIn(email);
  await subscribe(cookie);
  assert.strictEqual((await w.act(cookie, 'submit_setup', { data: { ...w.SETUP, owner_email: email, ...extra } })).code, 200);
  const tenant = await tenantOf(cookie);
  await provisioning.run(tenant.id);
  return { cookie, id: tenant.id };
}

async function connectBooking(cookie) {
  const start = await w.fn('zoho-oauth')(w.get(cookie));
  const state = new URL(start.headers.Location).searchParams.get('state');
  const done = await w.fn('zoho-oauth')(w.get(cookie, { code: 'c', state }));
  assert.match(done.headers.Location, /booking=connected/);
  assert.strictEqual((await w.act(cookie, 'select_booking', { workspace_id: 'ws1', service_id: 'svc1', staff_id: 'st1' })).code, 200);
}

const testCall = client => w.fn('retell-webhook')(w.retellSigned({ event: 'call_analyzed', call: {
  call_id: 'call_test_' + client.id, from_number: '+13182220009', to_number: client.twilio_number,
  metadata: { client_id: client.id, call_sid: 'CA' + 'a'.repeat(32) },
  call_analysis: { call_summary: 'Leaking heater', custom_analysis_data: { caller_name: 'Pat', job_description: 'Water heater leak' } }
} }));

const inbound = (client, params = {}) => w.fn('twilio-voice')(w.twilioSigned(
  { From: '+13182220009', To: client.twilio_number, CallSid: 'CA' + Math.random().toString(16).slice(2), ...params },
  client.twilio_subaccount_sid));

const bookingCall = (client, name, args, callId = 'call_book') => w.fn('retell-booking')(w.retellSigned({
  name, args, call: { call_id: callId, from_number: '+13182220009', to_number: client.twilio_number, metadata: { client_id: client.id } }
})).then(r => JSON.parse(r.body));

test('signup to active: pay, set up, provision, test, forward, activate, book, cancel', async () => {
  const { cookie } = await w.signIn('sam@bayou.test');
  assert.strictEqual((await w.view(cookie)).state, 'ACCOUNT_CREATED');

  await subscribe(cookie);
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_VERIFIED');
  assert.strictEqual(w.world.stripe.created.length, 0, 'no subscription or charge before activation');

  await w.act(cookie, 'save_setup', { data: { business_name: 'Bayou Plumbing' } });
  assert.strictEqual((await w.view(cookie)).state, 'SETUP_IN_PROGRESS');
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const { id } = await tenantOf(cookie);
  assert.deepStrictEqual(w.world.dispatched, [id]);
  assert.strictEqual(await provisioning.run(id), 'provisioned');
  let client = w.h.peek(`clients/${id}`);
  assert.strictEqual(client.terms, 'self_serve_founding');
  assert.strictEqual((await w.view(cookie)).state, 'AGENT_CONFIGURED');
  assert.strictEqual((await w.act(cookie, 'activate')).code, 409);

  await connectBooking(cookie);
  client = w.h.peek(`clients/${id}`);
  assert.strictEqual(client.booking_enabled, true);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');

  assert.strictEqual((await testCall(client)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'ACTIVATION_READY');
  assert.deepStrictEqual((await w.act(cookie, 'activate')).body.blockers, ['forwarding']);

  await w.act(cookie, 'verify_forwarding');
  assert.strictEqual((await inbound(client, { ForwardedFrom: client.business_phone })).statusCode, 200);
  assert.strictEqual((await w.act(cookie, 'activate')).code, 200);

  const [{ input }] = w.world.stripe.created;
  assert.strictEqual(input.trial_period_days, 30);
  assert.deepStrictEqual(input.items, [{ price: 'price_founding' }]);
  let now = await w.view(cookie);
  assert.strictEqual(now.state, 'ACTIVE');
  assert.strictEqual(now.billing.status, 'trialing');

  const day = soon(2);
  assert.deepStrictEqual((await bookingCall(client, 'check_availability', { date: day })).open_times, ['09:00', '10:00', '14:30']);
  const booked = await bookingCall(client, 'book_appointment', { date: day, time: '14:30', caller_name: 'Pat', address: '1 Elm', job_description: 'Leak' });
  assert.strictEqual(booked.status, 'confirmed');
  now = await w.view(cookie);
  assert.strictEqual(now.appointments[0].status, 'confirmed');
  assert.ok(now.leads.some(l => l.name === 'Pat'));
  assert.ok(w.world.emails.some(m => m.to[0] === 'sam@bayou.test' && /Appointment booked/.test(m.subject)));

  const sub = [...w.world.stripe.subscriptions.values()][0];
  sub.status = 'canceled';
  await w.stripeEvent('customer.subscription.deleted', { id: sub.id });
  assert.strictEqual((await w.view(cookie)).state, 'SUSPENDED');
  const passthrough = await inbound(client);
  assert.match(passthrough.body, /<Dial timeout="25">\+13182220001<\/Dial>/);
});

test('booking is never reported confirmed unless Zoho accepted it', async () => {
  const { cookie, id } = await provisionedTenant();
  await connectBooking(cookie);
  const client = w.h.peek(`clients/${id}`);
  const ask = (time, callId) => bookingCall(client, 'book_appointment', { date: soon(3), time, caller_name: 'Pat' }, callId);

  const [first, second] = await Promise.all([ask('09:00', 'call_a'), ask('09:00', 'call_b')]);
  assert.deepStrictEqual([first.status, second.status].sort(), ['confirmed', 'taken']);
  assert.strictEqual(w.world.zoho.bookCalls, 1);

  w.world.zoho.declines = true;
  assert.strictEqual((await ask('10:00', 'call_c')).status, 'taken');
  w.world.zoho.declines = false;
  assert.strictEqual((await ask('16:00', 'call_d')).status, 'taken');

  w.world.zoho.down = true;
  assert.strictEqual((await ask('10:00', 'call_e')).status, 'pending');
  assert.ok(w.world.emails.some(m => /CONFIRM BY PHONE/.test(m.subject)));
  assert.strictEqual((await bookingCall(client, 'check_availability', { date: soon(3) })).status, 'error');
});

test('a retried booking call does not create a second appointment', async () => {
  const { cookie, id } = await provisionedTenant();
  await connectBooking(cookie);
  const client = w.h.peek(`clients/${id}`);
  const args = { date: soon(1), time: '09:00', caller_name: 'Pat' };
  const one = await bookingCall(client, 'book_appointment', args);
  const two = await bookingCall(client, 'book_appointment', args);
  assert.strictEqual(two.booking_id, one.booking_id);
  assert.strictEqual(w.world.zoho.bookCalls, 1);
});

for (const provider of ['google', 'outlook']) {
  test(`${provider} OAuth connection checks real calendar free/busy and confirms events`, async () => {
    const { cookie, id } = await provisionedTenant(`${provider}@x.test`);
    assert.strictEqual((await w.act(cookie, 'choose_provider', { provider })).code, 200);
    const start = await w.fn('provider-oauth')(w.get(cookie, { provider }));
    const authorize = new URL(start.headers.Location);
    const redirectUri = authorize.searchParams.get('redirect_uri');
    const expectedRedirectUri = provider === 'outlook'
      ? 'https://app.test/.netlify/functions/provider-oauth-outlook'
      : 'https://app.test/.netlify/functions/provider-oauth?provider=google';
    assert.strictEqual(redirectUri, expectedRedirectUri);
    if (provider === 'outlook') assert.ok(!redirectUri.includes('?'));
    const state = authorize.searchParams.get('state');
    const originalFetch = global.fetch;
    let tokenRequest;
    global.fetch = async (input, options = {}) => {
      const url = new URL(String(input));
      if (provider === 'outlook' && url.hostname === 'login.microsoftonline.com' && options.method === 'POST') {
        tokenRequest = new URLSearchParams(options.body);
      }
      return originalFetch(input, options);
    };
    let complete;
    try {
      const callback = provider === 'outlook' ? w.fn('provider-oauth-outlook') : w.fn('provider-oauth');
      const query = provider === 'outlook'
        ? { code: 'oauth-code', state }
        : { provider, code: 'oauth-code', state };
      complete = await callback(w.get(cookie, query));
    } finally {
      global.fetch = originalFetch;
    }
    assert.match(complete.headers.Location, /provider=connected/);
    if (provider === 'outlook') assert.strictEqual(tokenRequest.get('redirect_uri'), expectedRedirectUri);
    assert.strictEqual((await w.act(cookie, 'select_booking')).code, 200);

    const client = w.h.peek(`clients/${id}`);
    const day = soon(2);
    const slots = await bookingCall(client, 'check_availability', { date: day });
    assert.strictEqual(slots.status, 'ok');
    assert.ok(slots.open_times.includes('09:00'));
    const booked = await bookingCall(client, 'book_appointment', {
      date: day, time: '09:00', caller_name: 'Pat', address: '1 Elm St',
      job_description: 'No cooling', email: 'pat@example.com'
    }, `call-${provider}`);
    assert.strictEqual(booked.status, 'confirmed');
    assert.strictEqual(w.world.calendars.bookCalls, 1);
    assert.strictEqual((await w.view(cookie)).appointments[0].status, 'confirmed');
  });
}

test('Housecall Pro MAX API checks booking windows and creates a verified scheduled job', async () => {
  const { cookie, id } = await provisionedTenant('housecall@x.test');
  assert.strictEqual((await w.act(cookie, 'choose_provider', { provider: 'housecall' })).code, 200);
  assert.strictEqual((await w.act(cookie, 'connect_provider', {
    provider: 'housecall', api_key: 'hcp_test_full_access_key_12345'
  })).code, 200);
  const options = await w.act(cookie, 'booking_options');
  assert.strictEqual((await w.act(cookie, 'select_booking', {
    service_id: options.body.services[0].id,
    employee_id: options.body.employees[0].id,
    job_type_id: options.body.job_types[0].id
  })).code, 200);
  const client = w.h.peek(`clients/${id}`);
  const day = soon(2);
  const slots = await bookingCall(client, 'check_availability', { date: day });
  assert.strictEqual(slots.status, 'ok');
  const booked = await bookingCall(client, 'book_appointment', {
    date: day, time: slots.open_times[0], caller_name: 'Pat Smith',
    address: '1 Elm St, Monroe, LA 71201', job_description: 'Leaking pipe'
  }, 'call-hcp');
  assert.strictEqual(booked.status, 'confirmed');
  assert.strictEqual(w.world.housecall.bookCalls, 1);
  assert.match([...w.world.housecall.jobs.values()][0].notes, /Leaking pipe/);
});

test('Jobber never claims an appointment is confirmed without a verified adapter', async () => {
  const { cookie, id } = await provisionedTenant('fallback@x.test');
  for (const provider of ['jobber']) {
    assert.strictEqual((await w.act(cookie, 'choose_provider', { provider })).code, 200);
    assert.strictEqual((await w.act(cookie, 'select_booking')).code, 400);
    const client = w.h.peek(`clients/${id}`);
    const result = await bookingCall(client, 'check_availability', { date: soon(1) });
    assert.strictEqual(result.status, 'unavailable');
  }
});

test('unsigned booking requests and mismatched tenants are refused', async () => {
  const { id } = await provisionedTenant();
  const client = w.h.peek(`clients/${id}`);
  const event = w.retellSigned({ name: 'book_appointment', args: {}, call: {} });
  event.headers['x-retell-signature'] = 'v=1,d=00';
  assert.strictEqual((await w.fn('retell-booking')(event)).statusCode, 401);
  const other = await bookingCall({ ...client, id: 'shop-other' }, 'check_availability', { date: soon(1) });
  assert.strictEqual(other.status, 'unavailable');
});

test('founding membership never exceeds 10 under simultaneous signups', async () => {
  const sessions = [];
  for (let i = 0; i < 14; i++) {
    sessions.push((await w.signIn(`s${i}@x.test`, { ip: `203.0.113.${10 + i}` })).cookie);
  }
  // The per-IP link limit is real; spread the sign-ins across addresses.
  const results = await Promise.all(sessions.map(c => w.act(c, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION })));
  assert.strictEqual(results.filter(r => r.code === 200).length, 10);
  assert.ok(results.filter(r => r.code !== 200).every(r => r.body.error === 'founding_full'));
  assert.strictEqual(await offer.remaining(), 0);
});

test('abandoned holds expire only when Stripe says checkout cannot complete', async () => {
  const hold = (id, now, state) => offer.reserve(id, { now, expiresAt: now + 1000, sessionState: async () => state });
  for (let i = 0; i < 10; i++) { await hold('t' + i, 0, 'open'); await offer.attachSession('t' + i, 'cs' + i); }
  assert.strictEqual(await hold('late', 5000, 'open'), false);
  assert.strictEqual(await hold('late', 5000, 'complete'), false, 'completed checkouts become members');
  assert.strictEqual((await offer.read()).members.t0.state, 'confirmed');

  w.h.reset();
  for (let i = 0; i < 10; i++) { await hold('t' + i, 0, 'open'); await offer.attachSession('t' + i, 'cs' + i); }
  assert.strictEqual(await hold('late', 5000, 'expired'), true);
  assert.strictEqual(await offer.remaining(), 9);
});

test('standard pricing applies only once founding is full: $297 + $499, no trial', async () => {
  const { cookie } = await w.signIn('std@x.test');
  let result = await w.act(cookie, 'checkout', { plan: 'standard', accept_terms: TERMS_VERSION });
  assert.strictEqual(result.body.error, 'founding_still_open');
  for (let i = 0; i < 10; i++) await offer.confirm('member-' + i);
  result = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(result.body.error, 'founding_full');

  const id = await subscribe(cookie, 'standard');
  const session = w.world.stripe.sessions.get(id);
  assert.strictEqual(session.mode, 'subscription');
  assert.deepStrictEqual(session.line_items.map(l => l.price), ['price_standard', 'price_setup']);
  assert.strictEqual(session.subscription_data.trial_period_days, undefined);
  assert.strictEqual((await w.view(cookie)).billing.status, 'active');
});

test('a Stripe price that differs from the approved offer blocks checkout', async () => {
  w.world.stripe.prices.price_founding.unit_amount = 29700;
  const { cookie } = await w.signIn('a@x.test');
  const result = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(result.code, 502);
  assert.strictEqual(w.world.stripe.sessions.size, 0);
});

test('access is granted only by the webhook, and repeated events change nothing', async () => {
  const { cookie } = await w.signIn('a@x.test');
  const checkout = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  const id = checkout.body.url.split('/').pop();
  const session = w.world.stripe.sessions.get(id);
  assert.deepStrictEqual(session.allowed_payment_method_types, ['card']);
  w.completeCheckout(id);
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_PENDING', 'redirect alone grants nothing');
  for (const event of ['evt_1', 'evt_1', 'evt_2']) {
    const result = await w.stripeEvent('checkout.session.completed', { id }, event);
    assert.strictEqual(result.statusCode, 200, result.body);
  }
  assert.strictEqual((await w.view(cookie)).billing.status, 'card_on_file');
  assert.strictEqual(Object.keys((await offer.read()).members).length, 1);
});

test('clicking checkout twice resumes one open Stripe session', async () => {
  const { cookie } = await w.signIn('twice@x.test');
  const one = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  const two = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(one.body.url, two.body.url);
  assert.strictEqual(w.world.stripe.sessions.size, 1);
});

test('concurrent standard checkout requests create only one Stripe session', async () => {
  for (let i = 0; i < 10; i++) await offer.confirm('member-' + i);
  const { cookie } = await w.signIn('racing@x.test');
  const results = await Promise.all([
    w.act(cookie, 'checkout', { plan: 'standard', accept_terms: TERMS_VERSION }),
    w.act(cookie, 'checkout', { plan: 'standard', accept_terms: TERMS_VERSION }),
    w.act(cookie, 'checkout', { plan: 'standard', accept_terms: TERMS_VERSION })
  ]);
  assert.strictEqual(w.world.stripe.sessions.size, 1);
  assert.ok(results.every(result => result.code === 200));
  assert.strictEqual(new Set(results.map(result => result.body.url)).size, 1);
});

test('self-service Jobber connection returns an absolute, not concatenated, URL', async () => {
  const { cookie, id } = await provisionedTenant('jobber-url@x.test');
  await w.act(cookie, 'choose_provider', { provider: 'jobber' });
  const connected = await w.act(cookie, 'connect_provider', { provider: 'jobber' });
  assert.strictEqual(connected.code, 200);
  assert.match(connected.body.url, /^https:\/\/tradetoolsmith\.com\/\.netlify\/functions\/jobber-oauth\?/);
  assert.doesNotMatch(connected.body.url, /comhttps:\/\//);
  assert.ok((await tenants.get(id)).setup.completed_at);
});

test('a failed payment is visible; the service continues while Stripe retries', async () => {
  const { cookie } = await w.signIn('a@x.test');
  for (let i = 0; i < 10; i++) await offer.confirm('member-' + i);
  await subscribe(cookie, 'standard');
  const sub = [...w.world.stripe.subscriptions.values()][0];
  sub.status = 'past_due';
  await w.stripeEvent('invoice.payment_failed', { subscription: sub.id });
  assert.strictEqual((await w.view(cookie)).billing.status, 'past_due');
});

test('customers only ever see and change their own account', async () => {
  const a = await provisionedTenant('a@x.test', { business_name: 'Alpha Plumbing' });
  const b = await w.signIn('b@x.test');
  const seen = await w.view(b.cookie);
  assert.strictEqual(seen.number, null);
  assert.ok(!JSON.stringify(seen).includes('Alpha'));
  await w.act(b.cookie, 'save_setup', { data: { business_name: 'Bravo' }, tenant_id: a.id });
  assert.strictEqual((await tenants.get(a.id)).setup.data.business_name, 'Alpha Plumbing');
  assert.strictEqual((await w.act('tt_session=forged', 'activate')).code, 401);
});

test('links work once, sessions expire, sign-out and foreign origins are honoured', async () => {
  const { cookie, token } = await w.signIn('a@x.test');
  assert.strictEqual((await w.fn('auth')(w.post({ action: 'verify', token }))).statusCode, 401);
  const session = require('../../netlify/lib/session');
  assert.strictEqual(await session.getSession({ headers: { cookie } }, Date.now() + 8 * 864e5), null);
  const foreign = await w.fn('account')(w.post({ action: 'activate' }, { cookie, headers: { origin: 'https://evil.test' } }));
  assert.strictEqual(foreign.statusCode, 400);
  await w.fn('auth')(w.post({ action: 'logout' }, { cookie }));
  assert.strictEqual((await w.fn('account')(w.get(cookie))).statusCode, 401);
});

test('transfer number cannot equal the forwarded business line', async () => {
  const { cookie } = await w.signIn('a@x.test');
  const result = await w.act(cookie, 'save_setup', { data: { business_phone: '318-222-0002', transfer_number: '318-222-0002' } });
  assert.ok(result.body.fields.transfer_number);
});

test('provisioning retries after an outage and never buys a second number', async () => {
  const { cookie } = await w.signIn('a@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const { id } = await tenantOf(cookie);
  w.world.twilio.fail = 1;
  assert.strictEqual(await provisioning.run(id), 'retry_wait');
  assert.deepStrictEqual(await provisioning.sweep({ now: Date.now() + 120e3, dispatch: async () => {} }), [id]);
  const later = Date.now() + 120e3;
  const results = await Promise.all([provisioning.run(id, { now: later }), provisioning.run(id, { now: later })]);
  assert.deepStrictEqual(results.sort(), ['provisioned', 'skipped']);
  assert.strictEqual(w.world.twilio.purchases, 1);
  assert.strictEqual(w.world.twilio.accounts.size, 1);
});

test('a crash after buying the number resumes with the same number', async () => {
  const { id } = await provisionedTenant();
  const before = w.h.peek(`clients/${id}`);
  w.h.poke(`clients/${id}`, { id, twilio_subaccount_sid: before.twilio_subaccount_sid });
  await tenants.update(id, t => { t.provisioning = { status: 'running', lease_until: 0, attempts: 1 }; return t; });
  assert.strictEqual(await provisioning.run(id), 'provisioned');
  assert.strictEqual(w.h.peek(`clients/${id}`).twilio_number, before.twilio_number);
  assert.strictEqual(w.world.twilio.purchases, 1);
});

test('no numbers asks the customer; repeated failures alert the administrator', async () => {
  const { cookie } = await w.signIn('a@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const { id } = await tenantOf(cookie);
  w.world.twilio.noNumbers = true;
  assert.strictEqual(await provisioning.run(id), 'needs_input');
  assert.strictEqual((await w.view(cookie)).state, 'NEEDS_INPUT');
  w.world.twilio.noNumbers = false;
  await w.act(cookie, 'save_setup', { data: { area_code: '225' } });
  w.world.twilio.fail = 99;
  let result;
  for (let i = 0; i < 5; i++) result = await provisioning.run(id, { now: Date.now() + i * 3600e3 });
  assert.strictEqual(result, 'failed');
  assert.ok(w.world.emails.some(m => m.to[0] === 'admin@tt.test' && /FAILED/.test(m.subject)));
  assert.strictEqual(w.world.twilio.purchases, 0);
});

test('nothing is exposed while self-service is switched off', async () => {
  process.env.SELF_SERVE_ENABLED = 'false';
  try {
    for (const name of ['auth', 'account', 'zoho-oauth', 'provision-background']) {
      assert.strictEqual((await w.fn(name)(w.get())).statusCode, 404, name);
    }
    assert.strictEqual((await w.fn('provision-sweep')()).body, 'disabled');
  } finally { process.env.SELF_SERVE_ENABLED = 'true'; }
});
