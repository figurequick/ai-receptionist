const w = require('./fakes');
const test = require('node:test');
const assert = require('node:assert');
const tenants = require('../../netlify/lib/tenants');
const offer = require('../../netlify/lib/offer');
const provisioning = require('../../netlify/lib/provisioning');
const store = require('../../netlify/lib/store');
const { TERMS_VERSION } = require('../../netlify/lib/terms');

test.beforeEach(() => w.reset());

const tenantOf = async cookie => {
  const email = (await w.view(cookie)).email;
  for (const id of await tenants.listIds()) {
    const tenant = await tenants.get(id);
    if (tenant.account_email === email) return tenant;
  }
};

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
  assert.strictEqual((await w.act(cookie, 'submit_setup', {
    data: { ...w.SETUP, owner_email: email, ...extra }
  })).code, 200);
  const tenant = await tenantOf(cookie);
  await provisioning.run(tenant.id);
  return { cookie, id: tenant.id };
}

const testCall = (client, callId = 'call_test_' + client.id) => w.fn('retell-webhook')(w.retellSigned({
  event: 'call_analyzed',
  call: {
    call_id: callId,
    from_number: '+13182220009',
    to_number: client.twilio_number,
    metadata: { client_id: client.id, call_sid: 'CA' + 'a'.repeat(32) },
    call_analysis: {
      call_summary: 'Leaking heater',
      custom_analysis_data: {
        caller_name: 'Pat',
        job_description: 'Water heater leak',
        service_address: '1 Elm St',
        urgency: 'urgent'
      }
    }
  }
}));

const deliverOwnerSms = client => w.fn('sms-status')(w.twilioSigned({
  MessageSid: 'SM' + w.world.twilio.seq,
  MessageStatus: 'delivered',
  To: client.owner_phone
}, client.twilio_subaccount_sid, 'sms-status'));

const inbound = (client, params = {}) => w.fn('twilio-voice')(w.twilioSigned(
  {
    From: '+13182220009',
    To: client.twilio_number,
    CallSid: 'CA' + Math.random().toString(16).slice(2),
    ...params
  },
  client.twilio_subaccount_sid
));

test('signup to active without booking integrations, then suspend safely', async () => {
  const { cookie } = await w.signIn('sam@bayou.test');
  assert.strictEqual((await w.view(cookie)).state, 'ACCOUNT_CREATED');

  await subscribe(cookie);
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_VERIFIED');
  assert.strictEqual(w.world.stripe.created.length, 0, 'no subscription before activation');

  await w.act(cookie, 'save_setup', { data: { business_name: 'Bayou Plumbing' } });
  assert.strictEqual((await w.view(cookie)).state, 'SETUP_IN_PROGRESS');
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  assert.deepStrictEqual(w.world.dispatched, [tenant.id]);
  assert.strictEqual(await provisioning.run(tenant.id), 'provisioned');

  let client = w.h.peek(`clients/${tenant.id}`);
  assert.strictEqual(client.terms, 'self_serve_founding');
  assert.strictEqual(client.booking_enabled, false);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');
  assert.strictEqual((await w.act(cookie, 'activate')).code, 409);

  assert.strictEqual((await testCall(client)).statusCode, 200);
  assert.strictEqual((await deliverOwnerSms(client)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'ACTIVATION_READY');
  assert.deepStrictEqual((await w.act(cookie, 'activate')).body.blockers, ['forwarding']);

  await w.act(cookie, 'verify_forwarding');
  assert.strictEqual((await inbound(client, { ForwardedFrom: client.business_phone })).statusCode, 200);
  assert.strictEqual((await w.act(cookie, 'activate')).code, 200);
  const [{ input }] = w.world.stripe.created;
  assert.strictEqual(input.trial_period_days, 30);
  assert.deepStrictEqual(input.items, [{ price: 'price_founding' }]);

  const active = await w.view(cookie);
  assert.strictEqual(active.state, 'ACTIVE');
  assert.strictEqual(active.billing.status, 'trialing');
  assert.ok(active.leads.some(lead => lead.name === 'Pat'));
  assert.strictEqual('appointments' in active, false);
  assert.strictEqual('booking' in active, false);

  const bookingOutcome = {
    httpMethod: 'GET',
    queryStringParameters: {
      client: client.id,
      token: client.board_token,
      phone: '+13182220009',
      outcome: 'booked',
      json: '1'
    }
  };
  assert.strictEqual((await w.fn('lead-outcome')(bookingOutcome)).statusCode, 200);
  assert.strictEqual((await w.fn('lead-outcome')(bookingOutcome)).statusCode, 200);
  assert.strictEqual(w.world.stripe.created.length, 1, 'booked outcomes never create a subscription');
  assert.strictEqual([...w.world.stripe.subscriptions.values()][0].trial_period_days, undefined);

  const subscription = [...w.world.stripe.subscriptions.values()][0];
  subscription.status = 'canceled';
  await w.stripeEvent('customer.subscription.deleted', { id: subscription.id });
  assert.strictEqual((await w.view(cookie)).state, 'SUSPENDED');
  const passthrough = await inbound(client);
  assert.match(passthrough.body, /<Dial timeout="25">\+13182220001<\/Dial>/);
});

test('minimal setup provisions once for each industry and activates only after the existing gates', async () => {
  const optionalFields = ['services', 'service_area', 'business_hours', 'faqs'];
  const industries = ['plumbing', 'hvac', 'plumbing and hvac'];
  for (const [index, industry] of industries.entries()) {
    const email = `minimal-${index}@x.test`;
    const { cookie } = await w.signIn(email);
    await subscribe(cookie);
    const data = { ...w.SETUP, industry, owner_email: email };
    for (const name of optionalFields) delete data[name];

    const submitted = await w.act(cookie, 'submit_setup', { data });
    assert.strictEqual(submitted.code, 200, JSON.stringify(submitted.body));
    const tenant = await tenantOf(cookie);
    assert.ok(tenant.setup.completed_at);
    for (const name of optionalFields) assert.strictEqual(Object.hasOwn(tenant.setup.data, name), false);
    assert.strictEqual(w.world.dispatched.filter(id => id === tenant.id).length, 1);
    assert.notStrictEqual((await w.view(cookie)).state, 'ACTIVE');

    const repeated = await w.act(cookie, 'submit_setup', { data });
    assert.strictEqual(repeated.code, 200, JSON.stringify(repeated.body));
    assert.strictEqual(w.world.dispatched.filter(id => id === tenant.id).length, 1);
    assert.strictEqual(await provisioning.run(tenant.id), 'provisioned');
    assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');
    assert.notStrictEqual((await w.view(cookie)).state, 'ACTIVE');

    const client = w.h.peek(`clients/${tenant.id}`);
    assert.strictEqual((await w.act(cookie, 'activate')).code, 409);
    assert.strictEqual((await testCall(client, `minimal_call_${index}`)).statusCode, 200);
    assert.strictEqual((await deliverOwnerSms(client)).statusCode, 200);
    assert.strictEqual((await w.view(cookie)).state, 'ACTIVATION_READY');
    assert.deepStrictEqual((await w.act(cookie, 'activate')).body.blockers, ['forwarding']);

    await w.act(cookie, 'verify_forwarding');
    const callSid = `CA${String(index + 1).padStart(32, '0')}`;
    assert.strictEqual((await inbound(client, {
      ForwardedFrom: client.business_phone,
      CallSid: callSid
    })).statusCode, 200);
    assert.notStrictEqual((await w.view(cookie)).state, 'ACTIVE');
    assert.strictEqual((await w.act(cookie, 'activate')).code, 200);
    assert.strictEqual((await w.view(cookie)).state, 'ACTIVE');
  }
});

test('saving an existing customer preserves optional setup data and client voice profile', async () => {
  const extra = {
    services: 'Drain cleaning and leak repair',
    service_area: 'Monroe and West Monroe',
    business_hours: 'Mon-Fri 8-5; after hours urgent calls transfer',
    faqs: 'Do you offer maintenance?'
  };
  const { cookie, id } = await provisionedTenant('legacy-data@x.test', extra);
  const original = await tenants.get(id);
  const originalClient = w.h.peek(`clients/${id}`);
  for (const name of Object.keys(extra)) {
    assert.strictEqual(original.setup.data[name], extra[name]);
    assert.strictEqual(originalClient.voice_profile[name], extra[name]);
  }

  const saved = await w.act(cookie, 'save_setup', { data: { city: 'West Monroe' } });
  assert.strictEqual(saved.code, 200, JSON.stringify(saved.body));
  const updated = await tenants.get(id);
  const updatedClient = w.h.peek(`clients/${id}`);
  assert.strictEqual(updated.setup.data.city, 'West Monroe');
  for (const name of Object.keys(extra)) {
    assert.strictEqual(updated.setup.data[name], extra[name]);
    assert.strictEqual(updatedClient.voice_profile[name], originalClient.voice_profile[name]);
  }
});

test('HVAC and plumbing tenants provision independently with distinct resources', async () => {
  const plumbing = await provisionedTenant('plumbing-independent@x.test', { industry: 'plumbing' });
  const hvac = await provisionedTenant('hvac-independent@x.test', {
    industry: 'hvac',
    business_name: 'Delta HVAC',
    services: 'Cooling, heating'
  });
  const p = w.h.peek(`clients/${plumbing.id}`);
  const h = w.h.peek(`clients/${hvac.id}`);
  assert.notStrictEqual(p.twilio_number, h.twilio_number);
  assert.notStrictEqual(p.twilio_subaccount_sid, h.twilio_subaccount_sid);
  assert.notStrictEqual(p.board_token, h.board_token);
  assert.strictEqual(p.trade, 'plumbing');
  assert.strictEqual(h.trade, 'hvac');
  assert.strictEqual(w.world.twilio.purchases, 2);
});

test('missing setup and returning login resume the same tenant', async () => {
  const { cookie, token } = await w.signIn('resume@x.test');
  await subscribe(cookie);
  assert.strictEqual((await w.act(cookie, 'submit_setup', { data: { business_name: 'Resume Plumbing' } })).code, 400);
  assert.strictEqual((await w.view(cookie)).state, 'SETUP_IN_PROGRESS');
  const again = await w.signIn('resume@x.test');
  assert.notStrictEqual(again.cookie, cookie);
  const view = await w.view(again.cookie);
  assert.strictEqual(view.email, 'resume@x.test');
  assert.strictEqual(view.setup.data.business_name, 'Resume Plumbing');
  assert.strictEqual((await tenantOf(cookie)).id, (await tenantOf(again.cookie)).id);
  assert.ok(token);
});

test('founding membership never exceeds 10 under simultaneous signups', async () => {
  const sessions = [];
  for (let i = 0; i < 12; i++) {
    sessions.push((await w.signIn(`s${i}@x.test`, { ip: `203.0.113.${10 + i}` })).cookie);
  }
  const results = await Promise.all(sessions.map(cookie =>
    w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION })));
  assert.strictEqual(results.filter(result => result.code === 200).length, 10);
  assert.strictEqual(results.filter(result => result.body.error === 'founding_full').length, 2);
  assert.strictEqual(await offer.remaining(), 0);
});

test('abandoned holds expire only when Stripe says checkout cannot complete', async () => {
  const expired = await offer.reserve('late', {
    now: 0,
    expiresAt: 1000,
    sessionState: async () => 'expired'
  });
  assert.strictEqual(expired, true);
  assert.strictEqual(await offer.reserve('open', {
    now: 5000,
    expiresAt: 9000,
    sessionState: async () => 'open'
  }), true);
  assert.strictEqual(await offer.remaining(), 9);
});

test('a Stripe price that differs from the approved offer blocks checkout', async () => {
  const { cookie } = await w.signIn('a@x.test');
  w.world.stripe.prices.price_founding.unit_amount = 123;
  const result = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(result.code, 502);
});

test('access is granted only by Stripe webhook and repeated events change nothing', async () => {
  const { cookie } = await w.signIn('a@x.test');
  const checkout = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  const session = w.world.stripe.sessions.get(checkout.body.url.split('/').pop());
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_PENDING');
  w.completeCheckout(session.id);
  await w.stripeEvent('checkout.session.completed', { id: session.id });
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_VERIFIED');
  await w.stripeEvent('checkout.session.completed', { id: session.id });
  assert.strictEqual(w.world.stripe.created.length, 0);
});

test('standard checkout charges only the approved subscription and setup prices', async () => {
  for (let i = 0; i < 10; i++) assert.strictEqual(await offer.confirm(`founder-${i}`), true);
  const { cookie } = await w.signIn('standard@x.test');
  const checkout = await w.act(cookie, 'checkout', { plan: 'standard', accept_terms: TERMS_VERSION });
  assert.strictEqual(checkout.code, 200, JSON.stringify(checkout.body));
  const sessionId = checkout.body.url.split('/').pop();
  const session = w.world.stripe.sessions.get(sessionId);
  assert.strictEqual(session.mode, 'subscription');
  assert.deepStrictEqual(session.line_items, [
    { price: 'price_standard', quantity: 1 },
    { price: 'price_setup', quantity: 1 }
  ]);
  assert.strictEqual(w.world.stripe.created.length, 0, 'standard checkout does not create a second subscription locally');
  w.completeCheckout(sessionId);
  const eventId = 'evt-standard-duplicate';
  assert.strictEqual((await w.stripeEvent('checkout.session.completed', { id: sessionId }, eventId)).statusCode, 200);
  const stateAfterFirst = await w.view(cookie);
  assert.strictEqual(stateAfterFirst.billing.plan, 'standard');
  assert.strictEqual(stateAfterFirst.billing.status, 'active');
  assert.strictEqual((await w.stripeEvent('checkout.session.completed', { id: sessionId }, eventId)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).billing.status, 'active');
});

test('clicking checkout twice resumes one open Stripe session', async () => {
  const { cookie } = await w.signIn('twice@x.test');
  const one = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  const two = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(one.body.url, two.body.url);
  assert.strictEqual(w.world.stripe.sessions.size, 1);
});

test('payment-pending and concurrent checkout requests reuse one open Stripe session', async () => {
  const { cookie } = await w.signIn('pending-checkout@x.test');
  const [one, two] = await Promise.all([
    w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION }),
    w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION })
  ]);
  assert.strictEqual(one.code, 200, JSON.stringify(one.body));
  assert.strictEqual(two.code, 200, JSON.stringify(two.body));
  assert.strictEqual(one.body.url, two.body.url);
  assert.strictEqual(w.world.stripe.sessions.size, 1);

  const tenant = await tenantOf(cookie);
  await tenants.update(tenant.id, value => {
    value.billing.status = 'payment_pending';
    value.billing.plan = null;
    return value;
  });
  const [three, four] = await Promise.all([
    w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION }),
    w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION })
  ]);
  assert.strictEqual(three.code, 200, JSON.stringify(three.body));
  assert.strictEqual(four.code, 200, JSON.stringify(four.body));
  assert.strictEqual(three.body.url, one.body.url);
  assert.strictEqual(four.body.url, one.body.url);
  assert.strictEqual(w.world.stripe.sessions.size, 1);
});

test('checkout return reconciles only a verified completed Stripe session', async () => {
  const { cookie } = await w.signIn('return@x.test');
  const checkout = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  const sessionId = checkout.body.url.split('/').pop();

  const pending = await w.fn('account')(w.get(cookie, { checkout: 'done' }));
  assert.strictEqual(JSON.parse(pending.body).billing.status, 'none');

  w.completeCheckout(sessionId);
  const verified = await w.fn('account')(w.get(cookie, { checkout: 'done' }));
  assert.strictEqual(JSON.parse(verified.body).billing.status, 'card_on_file');
  const repeated = await w.fn('account')(w.get(cookie, { checkout: 'done' }));
  assert.strictEqual(JSON.parse(repeated.body).billing.status, 'card_on_file');
  assert.strictEqual(w.world.stripe.created.length, 0);
});

test('customers only see and change their own account', async () => {
  const a = await provisionedTenant('a@x.test', { business_name: 'Alpha Plumbing' });
  await w.signIn('b@x.test');
  const view = await w.fn('account')(w.get(a.cookie));
  assert.strictEqual(JSON.parse(view.body).setup.data.business_name, 'Alpha Plumbing');
  assert.strictEqual((await w.act('tt_session=forged', 'activate')).code, 401);
});

test('transfer number cannot equal the forwarded business line', async () => {
  const { cookie } = await w.signIn('loop@x.test');
  await subscribe(cookie);
  const result = await w.act(cookie, 'submit_setup', {
    data: { ...w.SETUP, business_phone: w.SETUP.transfer_number }
  });
  assert.strictEqual(result.code, 400);
  assert.strictEqual(result.body.fields.transfer_number, 'Use a different number from your business line, or transferred calls would loop.');
});

test('transfer number cannot equal the provisioned receptionist number', async () => {
  const { cookie, id } = await provisionedTenant('receptionist-loop@x.test');
  const client = w.h.peek(`clients/${id}`);
  const originalTransferNumber = (await tenants.get(id)).setup.data.transfer_number;
  const result = await w.act(cookie, 'save_setup', {
    data: { transfer_number: client.twilio_number }
  });
  assert.strictEqual(result.code, 400);
  assert.strictEqual(result.body.fields.transfer_number, 'Use a phone you answer, not your receptionist number.');
  assert.strictEqual((await tenants.get(id)).setup.data.transfer_number, originalTransferNumber);
});

test('supplied optional setup values still pass their validators', async () => {
  const { cookie } = await w.signIn('invalid-optional@x.test');
  const result = await w.act(cookie, 'save_setup', { data: { services: 'x' } });
  assert.strictEqual(result.code, 400);
  assert.ok(result.body.fields.services);
});

test('saving one tenant never changes another tenant setup', async () => {
  const a = await w.signIn('tenant-a@x.test');
  const b = await w.signIn('tenant-b@x.test');
  assert.strictEqual((await w.act(a.cookie, 'save_setup', {
    data: { business_name: 'Alpha Plumbing', city: 'Shreveport' }
  })).code, 200);
  assert.strictEqual((await w.act(b.cookie, 'save_setup', {
    data: { business_name: 'Bravo Plumbing', city: 'Monroe' }
  })).code, 200);

  assert.strictEqual((await w.act(a.cookie, 'save_setup', {
    data: { city: 'West Monroe' }
  })).code, 200);
  const tenantA = await tenantOf(a.cookie);
  const tenantB = await tenantOf(b.cookie);
  assert.strictEqual(tenantA.setup.data.city, 'West Monroe');
  assert.strictEqual(tenantB.setup.data.business_name, 'Bravo Plumbing');
  assert.strictEqual(tenantB.setup.data.city, 'Monroe');
});

test('provisioning retries and never buys a second number', async () => {
  const { cookie } = await w.signIn('retry@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  w.world.twilio.fail = 1;
  assert.strictEqual(await provisioning.run(tenant.id), 'retry_wait');
  assert.strictEqual(w.world.twilio.purchases, 0);
  assert.strictEqual(await provisioning.run(tenant.id, { now: Date.now() + 120e3 }), 'provisioned');
  assert.strictEqual(w.world.twilio.purchases, 1);
  assert.strictEqual(await provisioning.run(tenant.id), 'skipped');
});

test('no available number becomes actionable needs-input without a purchase', async () => {
  const { cookie } = await w.signIn('no-number@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  w.world.twilio.noNumbers = true;
  assert.strictEqual(await provisioning.run(tenant.id), 'needs_input');
  assert.strictEqual(w.world.twilio.purchases, 0);
  assert.strictEqual((await w.view(cookie)).state, 'NEEDS_INPUT');
});

test('invalid Twilio credentials stop provisioning without paid operations', async () => {
  const { cookie } = await w.signIn('invalid-credentials@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  const prior = process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_AUTH_TOKEN;
  try {
    assert.strictEqual(await provisioning.run(tenant.id), 'retry_wait');
    assert.strictEqual(w.world.twilio.purchases, 0);
    assert.strictEqual(w.world.twilio.accounts.size, 0);
  } finally {
    process.env.TWILIO_AUTH_TOKEN = prior;
  }
});

test('routing and Retell credential failures preserve prior paid resources', async () => {
  const tenantInfo = await provisionedTenant('routing-repair@x.test');
  const tenant = await tenants.get(tenantInfo.id);
  const purchases = w.world.twilio.purchases;
  await tenants.update(tenant.id, t => {
    t.provisioning = { ...t.provisioning, status: 'queued', lease_until: 0 };
    return t;
  });
  const oldAgent = process.env.RETELL_AGENT_ID;
  delete process.env.RETELL_AGENT_ID;
  assert.strictEqual(await provisioning.run(tenant.id), 'retry_wait');
  assert.strictEqual(w.world.twilio.purchases, purchases);
  process.env.RETELL_AGENT_ID = oldAgent;
  await tenants.update(tenant.id, t => {
    t.provisioning.status = 'retry_wait';
    t.provisioning.next_attempt_at = Date.now();
    return t;
  });
  w.world.twilio.routingFail = 1;
  assert.strictEqual(await provisioning.run(tenant.id, { now: Date.now() + 1 }), 'retry_wait');
  assert.strictEqual(w.world.twilio.purchases, purchases);
});

test('concurrent provisioning claims create one tenant resource set', async () => {
  const { cookie } = await w.signIn('concurrent-provision@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  const results = await Promise.all([
    provisioning.run(tenant.id),
    provisioning.run(tenant.id)
  ]);
  assert.deepStrictEqual(results.sort(), ['provisioned', 'skipped']);
  assert.strictEqual(w.world.twilio.purchases, 1);
  assert.strictEqual(w.world.twilio.accounts.size, 1);
});

test('a lost Twilio purchase response is reconciled without another purchase', async () => {
  const { cookie } = await w.signIn('lost-purchase@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  w.world.twilio.purchaseLost = 1;
  assert.strictEqual(await provisioning.run(tenant.id), 'retry_wait');
  assert.strictEqual(w.world.twilio.purchases, 1);
  assert.strictEqual((await w.view(cookie)).state, 'PROVISIONING_QUEUED');
  assert.strictEqual(await provisioning.run(tenant.id, { now: Date.now() + 120e3 }), 'provisioned');
  assert.strictEqual(w.world.twilio.purchases, 1);
  assert.strictEqual(w.world.twilio.numbers.size, 1);
});

test('cancellation while setup is queued prevents any paid provisioning operation', async () => {
  const { cookie } = await w.signIn('cancel-queued@x.test');
  await subscribe(cookie);
  await w.act(cookie, 'submit_setup', { data: w.SETUP });
  const tenant = await tenantOf(cookie);
  assert.strictEqual((await w.act(cookie, 'cancel_subscription')).code, 200);
  assert.strictEqual(await provisioning.run(tenant.id), 'skipped');
  assert.strictEqual(w.world.twilio.purchases, 0);
  assert.strictEqual(w.world.twilio.accounts.size, 0);
  assert.strictEqual((await w.view(cookie)).state, 'SUSPENDED');
});

test('a subaccount from another tenant is rejected before reconciliation', async () => {
  const first = await provisionedTenant('subaccount-owner@x.test');
  const second = await w.signIn('subaccount-other@x.test');
  await subscribe(second.cookie);
  await w.act(second.cookie, 'submit_setup', { data: { ...w.SETUP, owner_email: 'subaccount-other@x.test' } });
  const secondTenant = await tenantOf(second.cookie);
  const firstClient = w.h.peek(`clients/${first.id}`);
  await store.saveClient({
    id: secondTenant.id,
    self_serve: true,
    business_name: 'Other Plumbing',
    owner_email: 'subaccount-other@x.test',
    twilio_subaccount_sid: firstClient.twilio_subaccount_sid
  });
  const purchases = w.world.twilio.purchases;
  assert.strictEqual(await provisioning.run(secondTenant.id), 'retry_wait');
  assert.strictEqual(w.world.twilio.purchases, purchases);
  assert.notStrictEqual((await tenants.get(secondTenant.id)).provisioning.number, firstClient.twilio_number);
});

test('test verification waits for lead persistence, owner SMS and owner email', async () => {
  const { cookie, id } = await provisionedTenant('notification-gate@x.test');
  const client = w.h.peek(`clients/${id}`);
  assert.strictEqual(w.h.peek(`tenants/${id}`).activation.test_passed_at, undefined);

  w.h.failWrites(`leads/${id}/%2B13182220009`, 1);
  assert.strictEqual((await testCall(client, `call_lead_fail_${id}`)).statusCode, 500);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');

  w.world.twilio.messagesFail = 1;
  assert.strictEqual((await testCall(client, `call_sms_fail_${id}`)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');

  w.world.emailFail = 2;
  assert.strictEqual((await testCall(client, `call_email_fail_${id}`)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');

  assert.strictEqual((await testCall(client, `call_notifications_ok_${id}`)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'TEST_READY');
  const delivered = await deliverOwnerSms(client);
  assert.strictEqual(delivered.statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'ACTIVATION_READY');
  assert.ok(w.h.peek(`tenants/${id}`).activation.test_passed_at);
});

test('a crash after buying the number resumes with the same number', async () => {
  const { id } = await provisionedTenant('crash@x.test');
  const tenant = await tenants.get(id);
  const number = tenant.provisioning.number;
  await tenants.update(id, value => {
    value.provisioning = { status: 'running', lease_until: 0, attempts: 1 };
    return value;
  });
  assert.strictEqual(await provisioning.run(id), 'provisioned');
  assert.strictEqual((await tenants.get(id)).provisioning.number, number);
  assert.strictEqual(w.world.twilio.purchases, 1);
});

test('disabled self-service exposes no action', async () => {
  const prior = process.env.SELF_SERVE_ENABLED;
  process.env.SELF_SERVE_ENABLED = 'false';
  try {
    for (const name of ['auth', 'account', 'provision-background']) {
      assert.strictEqual((await w.fn(name)()).statusCode, 404);
    }
    assert.strictEqual((await w.fn('provision-sweep')()).body, 'disabled');
  } finally {
    process.env.SELF_SERVE_ENABLED = prior;
  }
});

test('duplicate cancellation events preserve one canceled subscription state', async () => {
  const { cookie, id } = await provisionedTenant('cancel@x.test');
  const client = w.h.peek(`clients/${id}`);
  assert.strictEqual((await testCall(client)).statusCode, 200);
  assert.strictEqual((await deliverOwnerSms(client)).statusCode, 200);
  await w.act(cookie, 'verify_forwarding');
  await w.fn('twilio-voice')(inboundPayload(client, { ForwardedFrom: client.business_phone }));
  assert.strictEqual((await w.act(cookie, 'activate')).code, 200);
  const subscription = [...w.world.stripe.subscriptions.values()][0];
  const eventId = 'evt-cancel-duplicate';
  subscription.status = 'canceled';
  assert.strictEqual((await w.stripeEvent('customer.subscription.deleted', { id: subscription.id }, eventId)).statusCode, 200);
  assert.strictEqual((await w.stripeEvent('customer.subscription.deleted', { id: subscription.id }, eventId)).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).state, 'SUSPENDED');
});

test('duplicate activation and transient trial creation failure never duplicate subscriptions', async () => {
  const { cookie, id } = await provisionedTenant('activation-retry@x.test');
  const client = w.h.peek(`clients/${id}`);
  assert.strictEqual((await testCall(client)).statusCode, 200);
  assert.strictEqual((await deliverOwnerSms(client)).statusCode, 200);
  await w.act(cookie, 'verify_forwarding');
  await w.fn('twilio-voice')(inboundPayload(client, { ForwardedFrom: client.business_phone }));
  w.world.stripe.subscriptionCreateFail = 1;
  assert.strictEqual((await w.act(cookie, 'activate')).code, 502);
  assert.strictEqual(w.h.peek(`tenants/${id}`).activation.activated_at, undefined);
  assert.strictEqual(w.world.stripe.created.length, 0);
  assert.strictEqual((await w.act(cookie, 'activate')).code, 200);
  assert.strictEqual((await w.act(cookie, 'activate')).code, 200);
  assert.strictEqual(w.world.stripe.created.length, 1);
});

test('legacy founding booked outcomes remain non-billing compatible', async () => {
  const legacy = {
    id: 'legacy-founding',
    business_name: 'Legacy Plumbing',
    terms: 'founding',
    active: true,
    twilio_number: '+13185559999',
    owner_phone: '+13185550001',
    board_token: 'legacy-token'
  };
  await store.saveClient(legacy);
  await store.saveConvo(legacy.id, '+13185550002', {
    client_id: legacy.id,
    customer_phone: '+13185550002',
    status: 'active',
    messages: []
  });
  await store.saveLead(legacy.id, '+13185550002', {
    client_id: legacy.id,
    customer_phone: '+13185550002'
  });
  const event = {
    httpMethod: 'GET',
    queryStringParameters: {
      client: legacy.id,
      token: legacy.board_token,
      phone: '+13185550002',
      outcome: 'booked',
      json: '1'
    }
  };
  assert.strictEqual((await w.fn('lead-outcome')(event)).statusCode, 200);
  assert.strictEqual((await w.fn('lead-outcome')(event)).statusCode, 200);
  assert.strictEqual(w.world.stripe.created.length, 0);
  assert.strictEqual((await store.getConvo(legacy.id, '+13185550002')).status, 'closed');
});

function inboundPayload(client, params = {}) {
  return w.twilioSigned(
    {
      From: '+13182220009',
      To: client.twilio_number,
      CallSid: 'CA' + Math.random().toString(16).slice(2),
      ...params
    },
    client.twilio_subaccount_sid
  );
}

test('a partial setup draft survives sign-out and the next sign-in', async () => {
  const first = await w.signIn('returning@x.test');
  assert.strictEqual((await w.act(first.cookie, 'save_setup', { data: { business_name: 'Draft Plumbing' } })).code, 200);
  await w.fn('auth')(w.post({ action: 'logout' }, { cookie: first.cookie }));
  const second = await w.signIn('returning@x.test');
  assert.strictEqual((await w.view(second.cookie)).setup.data.business_name, 'Draft Plumbing');
});
