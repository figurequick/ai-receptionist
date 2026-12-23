// Stripe checkout and subscription state. Entitlement changes only from data fetched from Stripe,
// never from a browser redirect.
const Stripe = require('stripe');
const offer = require('./offer');
const tenants = require('./tenants');
const { siteUrl } = require('./http');

const HOLD_SECONDS = 31 * 60;

function stripeClient() {
  const key = process.env.STRIPE_BILLING_KEY || process.env.STRIPE_API_KEY;
  if (!key) throw new Error('Stripe billing is not configured');
  const options = {};
  if (process.env.STRIPE_CONTEXT) options.stripeContext = process.env.STRIPE_CONTEXT;
  return new Stripe(key, options);
}

// Refuse to sell anything whose configured price differs from the approved offer.
async function verifiedPrice(stripe, envName, cents, recurring) {
  const id = process.env[envName];
  if (!id) throw new Error(`${envName} is not configured`);
  const price = await stripe.prices.retrieve(id);
  const interval = price.recurring ? price.recurring.interval : null;
  const count = price.recurring ? price.recurring.interval_count : 1;
  if (!price.active || price.currency !== 'usd' || price.unit_amount !== cents ||
      interval !== (recurring ? 'month' : null) || count !== 1) {
    throw new Error(`${envName} does not match the approved offer`);
  }
  return id;
}

async function ensureCustomer(stripe, tenant) {
  if (tenant.billing.customer_id) return tenant.billing.customer_id;
  const customer = await stripe.customers.create(
    { email: tenant.account_email, metadata: { tenant_id: tenant.id } },
    { idempotencyKey: `customer-${tenant.id}` });
  await tenants.update(tenant.id, t => { t.billing.customer_id = customer.id; return t; });
  return customer.id;
}

// plan is what the customer was shown. A full founding offer is reported, never silently upsold.
async function startCheckout(tenantId, plan, { stripe = stripeClient(), now = Date.now() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (tenants.entitled(tenant)) return { error: 'already_subscribed' };
  if (!offer.OFFERS[plan]) return { error: 'unknown_plan' };
  if (plan === 'standard' && await offer.remaining() > 0) return { error: 'founding_still_open' };

  const common = {
    client_reference_id: tenant.id,
    metadata: { tenant_id: tenant.id, plan },
    success_url: `${siteUrl()}/account.html?checkout=done`,
    cancel_url: `${siteUrl()}/account.html?checkout=cancelled`,
    expires_at: Math.floor(now / 1000) + HOLD_SECONDS
  };

  if (plan === 'founding') {
    await verifiedPrice(stripe, 'STRIPE_PRICE_FOUNDING_MONTHLY', offer.OFFERS.founding.monthly_cents, true);
    const held = await offer.reserve(tenant.id, {
      now,
      expiresAt: now + (HOLD_SECONDS + 15 * 60) * 1000,
      sessionState: async id => (await stripe.checkout.sessions.retrieve(id)).status
    });
    if (!held) return { error: 'founding_full' };
    try {
      const customer = await ensureCustomer(stripe, tenant);
      const session = await stripe.checkout.sessions.create({
        ...common, mode: 'setup', customer, payment_method_types: ['card'],
        custom_text: { submit: { message:
          '$0 today. $197/month starts 30 days after your receptionist is activated. No setup fee.' } }
      });
      await offer.attachSession(tenant.id, session.id);
      await tenants.update(tenant.id, t => { t.billing.checkout_session_id = session.id; return t; });
      return { url: session.url };
    } catch (error) {
      await offer.release(tenant.id);
      throw error;
    }
  }

  const monthly = await verifiedPrice(stripe, 'STRIPE_PRICE_STANDARD_MONTHLY', offer.OFFERS.standard.monthly_cents, true);
  const setup = await verifiedPrice(stripe, 'STRIPE_PRICE_STANDARD_SETUP', offer.OFFERS.standard.setup_cents, false);
  const customer = await ensureCustomer(stripe, tenant);
  const session = await stripe.checkout.sessions.create({
    ...common, mode: 'subscription', customer,
    line_items: [{ price: monthly, quantity: 1 }, { price: setup, quantity: 1 }],
    subscription_data: { metadata: { tenant_id: tenant.id, plan } }
  });
  await tenants.update(tenant.id, t => { t.billing.checkout_session_id = session.id; return t; });
  return { url: session.url };
}

const statusFromSubscription = status =>
  ['trialing', 'active', 'past_due'].includes(status) ? status
    : ['canceled', 'unpaid', 'incomplete_expired', 'paused'].includes(status) ? 'canceled' : 'incomplete';

const idOf = value => value && typeof value === 'object' ? value.id : value;

async function applySubscription(subscription) {
  const tenantId = subscription.metadata && subscription.metadata.tenant_id;
  if (!tenantId) return null;
  const tenant = await tenants.get(tenantId);
  if (!tenant || tenant.billing.customer_id !== idOf(subscription.customer)) return null;
  if (tenant.billing.subscription_id && tenant.billing.subscription_id !== subscription.id) return null;
  await tenants.update(tenantId, t => {
    t.billing.subscription_id = subscription.id;
    t.billing.status = statusFromSubscription(subscription.status);
    t.billing.trial_ends_at = subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null;
    t.billing.cancel_at_period_end = !!subscription.cancel_at_period_end;
    return t;
  });
  return tenantId;
}

async function applyCheckout(stripe, sessionId) {
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent', 'subscription'] });
  const tenantId = session.metadata && session.metadata.tenant_id;
  if (!tenantId || session.status !== 'complete') return null;
  const tenant = await tenants.get(tenantId);
  if (!tenant || tenant.billing.customer_id !== idOf(session.customer)) return null;

  if (session.mode === 'setup') {
    const intent = session.setup_intent;
    if (!intent || intent.status !== 'succeeded' || tenants.entitled(tenant) || tenant.billing.subscription_id) return tenantId;
    const member = await offer.confirm(tenantId);
    await tenants.update(tenantId, t => {
      t.billing.plan = member ? 'founding' : null;
      t.billing.status = member ? 'card_on_file' : 'founding_unavailable';
      t.billing.payment_method_id = idOf(intent.payment_method);
      return t;
    });
    return tenantId;
  }

  if (session.payment_status !== 'paid' || !session.subscription) return tenantId;
  await tenants.update(tenantId, t => { t.billing.plan = 'standard'; return t; });
  return applySubscription(session.subscription);
}

// Safe to run repeatedly and out of order. Returns the affected tenant id, if any.
async function handleStripeEvent(event, stripe = stripeClient()) {
  const object = event.data.object;
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    return applyCheckout(stripe, object.id);
  }
  if (event.type === 'checkout.session.expired') {
    const tenantId = object.metadata && object.metadata.tenant_id;
    const tenant = tenantId && await tenants.get(tenantId);
    if (tenant && tenant.billing.checkout_session_id === object.id) await offer.release(tenantId);
    return null;
  }
  let subscriptionId = null;
  if (event.type.startsWith('customer.subscription.')) subscriptionId = object.id;
  if (event.type === 'invoice.payment_failed' || event.type === 'invoice.paid') {
    subscriptionId = idOf(object.subscription ||
      (object.parent && object.parent.subscription_details && object.parent.subscription_details.subscription));
  }
  if (!subscriptionId) return null;
  return applySubscription(await stripe.subscriptions.retrieve(subscriptionId));
}

// Founding members: the 30-day trial starts now, at verified activation.
async function startFoundingSubscription(tenantId, { stripe = stripeClient() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (tenant.billing.plan !== 'founding' || tenant.billing.subscription_id) return;
  if (tenant.billing.status !== 'card_on_file') throw new Error('no card on file');
  const existing = await stripe.subscriptions.list({ customer: tenant.billing.customer_id, status: 'all', limit: 10 });
  let subscription = existing.data.find(s => s.metadata && s.metadata.tenant_id === tenantId &&
    !['canceled', 'incomplete_expired'].includes(s.status));
  if (!subscription) {
    const price = await verifiedPrice(stripe, 'STRIPE_PRICE_FOUNDING_MONTHLY', offer.OFFERS.founding.monthly_cents, true);
    subscription = await stripe.subscriptions.create({
      customer: tenant.billing.customer_id,
      items: [{ price }],
      trial_period_days: offer.OFFERS.founding.trial_days,
      default_payment_method: tenant.billing.payment_method_id,
      trial_settings: { end_behavior: { missing_payment_method: 'cancel' } },
      metadata: { tenant_id: tenantId, plan: 'founding' }
    }, { idempotencyKey: `activate-${tenantId}` });
  }
  await applySubscription(subscription);
}

async function cancel(tenantId, { stripe = stripeClient() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (tenant.billing.subscription_id) {
    await applySubscription(await stripe.subscriptions.update(tenant.billing.subscription_id, { cancel_at_period_end: true }));
  } else if (tenant.billing.status === 'card_on_file') {
    await tenants.update(tenantId, t => { t.billing.status = 'canceled'; return t; });
  }
}

async function portalUrl(tenantId, { stripe = stripeClient() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (!tenant.billing.customer_id) return null;
  const session = await stripe.billingPortal.sessions.create(
    { customer: tenant.billing.customer_id, return_url: `${siteUrl()}/account.html` });
  return session.url;
}

module.exports = { stripeClient, startCheckout, handleStripeEvent, startFoundingSubscription, cancel, portalUrl };
