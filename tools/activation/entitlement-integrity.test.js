const w = require('./fakes');
const test = require('node:test');
const assert = require('node:assert');
const tenants = require('../../netlify/lib/tenants');
const billing = require('../../netlify/lib/billing');
const provisioning = require('../../netlify/lib/provisioning');
const { TERMS_VERSION } = require('../../netlify/lib/terms');

test.beforeEach(() => w.reset());

async function tenantOf(cookie) {
  const email = (await w.view(cookie)).email;
  for (const id of await tenants.listIds()) {
    const tenant = await tenants.get(id);
    if (tenant.account_email === email) return tenant;
  }
}

async function checkout(cookie) {
  const result = await w.act(cookie, 'checkout', { plan: 'founding', accept_terms: TERMS_VERSION });
  assert.strictEqual(result.code, 200, JSON.stringify(result.body));
  return { id: result.body.url.split('/').pop(), tenant: await tenantOf(cookie) };
}

test('completed checkout for the correct tenant is eligible only after webhook verification', async () => {
  const { cookie } = await w.signIn('correct@x.test');
  const started = await checkout(cookie);
  assert.strictEqual((await w.view(cookie)).state, 'PAYMENT_PENDING');
  w.completeCheckout(started.id);
  assert.strictEqual((await w.stripeEvent('checkout.session.completed', { id: started.id })).statusCode, 200);
  assert.strictEqual((await w.view(cookie)).billing.status, 'card_on_file');
  assert.strictEqual((await billing.reconcileEntitlement(await tenantOf(cookie), { stripe: new w.FakeStripe() })).billing.status, 'card_on_file');
});

test('open checkout cannot establish entitlement', async () => {
  const { cookie } = await w.signIn('open@x.test');
  await checkout(cookie);
  assert.strictEqual((await w.act(cookie, 'submit_setup', { data: w.SETUP })).code, 200);
  assert.strictEqual((await tenantOf(cookie)).billing.status, 'none');
  assert.strictEqual(await provisioning.maybeQueue((await tenantOf(cookie)).id), false);
});

test('wrong-tenant completed checkout cannot verify another tenant', async () => {
  const owner = await w.signIn('owner@x.test');
  const other = await w.signIn('other@x.test');
  const started = await checkout(owner.cookie);
  w.completeCheckout(started.id);
  await w.stripeEvent('checkout.session.completed', { id: started.id });
  const otherTenant = await tenantOf(other.cookie);
  await tenants.update(otherTenant.id, tenant => {
    tenant.billing = {
      ...tenant.billing,
      status: 'card_on_file',
      plan: 'founding',
      checkout_session_id: started.id,
      customer_id: w.world.stripe.sessions.get(started.id).customer,
      payment_method_id: 'pm_card'
    };
    return tenant;
  });
  const reconciled = await billing.reconcileEntitlement(await tenants.get(otherTenant.id), { stripe: new w.FakeStripe() });
  assert.strictEqual(reconciled.billing.status, 'payment_pending');
  assert.strictEqual(await provisioning.maybeQueue(otherTenant.id), false);
});

test('stale card_on_file and missing payment method cannot provision', async () => {
  const { cookie } = await w.signIn('stale@x.test');
  const started = await checkout(cookie);
  const tenant = await tenantOf(cookie);
  await tenants.update(tenant.id, value => {
    value.billing.status = 'card_on_file';
    value.billing.plan = 'founding';
    value.billing.customer_id = w.world.stripe.sessions.get(started.id).customer;
    value.billing.checkout_session_id = started.id;
    value.billing.payment_method_id = 'pm_card';
    return value;
  });
  assert.strictEqual((await w.view(cookie)).billing.status, 'payment_pending');
  assert.strictEqual(await provisioning.maybeQueue(tenant.id), false);
});

test('temporary Stripe outage preserves an active subscription but blocks unactivated card-on-file', async () => {
  const { cookie } = await w.signIn('outage@x.test');
  const started = await checkout(cookie);
  const tenant = await tenantOf(cookie);
  w.completeCheckout(started.id);
  await w.stripeEvent('checkout.session.completed', { id: started.id });
  const down = { checkout: { sessions: { retrieve: async () => { throw new Error('offline'); } } } };
  const before = await tenantOf(cookie);
  assert.strictEqual(before.billing.status, 'card_on_file');
  const reconciled = await billing.reconcileEntitlement(before, { stripe: down });
  assert.strictEqual(reconciled.billing.status, 'payment_pending');
  await tenants.update(tenant.id, value => {
    value.billing.status = 'trialing';
    value.billing.subscription_id = 'sub_existing';
    value.billing.customer_id = 'cus_existing';
    return value;
  });
  const activeDown = {
    subscriptions: { retrieve: async () => { throw new Error('offline'); } }
  };
  const active = await billing.reconcileEntitlement(await tenants.get(tenant.id), { stripe: activeDown });
  assert.strictEqual(active.billing.status, 'trialing');
});

test('repeated eligibility checks and duplicate webhooks create no Stripe resources', async () => {
  const { cookie } = await w.signIn('repeat@x.test');
  const started = await checkout(cookie);
  w.completeCheckout(started.id);
  const event = 'evt-repeat';
  await w.stripeEvent('checkout.session.completed', { id: started.id }, event);
  await w.stripeEvent('checkout.session.completed', { id: started.id }, event);
  const stripe = new w.FakeStripe();
  await billing.reconcileEntitlement(await tenantOf(cookie), { stripe });
  await billing.reconcileEntitlement(await tenantOf(cookie), { stripe });
  assert.strictEqual(w.world.stripe.created.length, 0);
  assert.strictEqual(w.world.stripe.sessions.size, 1);
});
