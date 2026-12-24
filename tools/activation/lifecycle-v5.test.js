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

const testCall = client => w.fn('retell-webhook')(w.retellSigned({
  event: 'call_analyzed',
  call: {
    call_id: 'call_test_' + client.id,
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
