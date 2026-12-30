// Stripe checkout and subscription state. Entitlement changes only from data fetched from Stripe,
// never from a browser redirect.
const Stripe = require('stripe');
const offer = require('./offer');
const tenants = require('./tenants');
const { siteUrl } = require('./http');
const { updateJson, readStrict } = require('./store');
const analytics = require('./analytics');

const HOLD_SECONDS = 31 * 60;
const CHECKOUT_CLAIM_MS = 5 * 60e3;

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

async function claimCheckout(tenantId, plan, now) {
  const token = `${tenantId}:${plan}:${now}:${Math.random().toString(36).slice(2)}`;
  let claimed = false;
  await updateJson(`checkout-claims/${tenantId}`, current => {
    claimed = false;
    if (current && current.expires_at > now) return undefined;
    claimed = true;
    return { token, plan, expires_at: now + CHECKOUT_CLAIM_MS };
  });
  return claimed ? token : null;
}

async function clearClaim(tenantId, token) {
  await updateJson(`checkout-claims/${tenantId}`, current => {
    if (!current || current.token !== token) return undefined;
    return { ...current, expires_at: 0 };
  });
}

async function checkoutInProgress(tenantId, plan) {
  const current = await tenants.get(tenantId);
  if (current.billing.checkout_session_id && current.billing.checkout_session_url) {
    return { url: current.billing.checkout_session_url };
  }
  const claimRecord = await readStrict(`checkout-claims/${tenantId}`);
  const claim = claimRecord && claimRecord.data;
  if (claim && claim.plan === plan && claim.expires_at > Date.now()) {
    for (let attempt = 0; attempt < 20; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 50));
      const tenant = await tenants.get(tenantId);
      if (tenant.billing.checkout_session_id && tenant.billing.checkout_session_id !== current.billing.checkout_session_id) {
        return tenant.billing.checkout_session_url
          ? { url: tenant.billing.checkout_session_url }
          : { error: 'checkout_pending' };
      }
      const latestClaim = await readStrict(`checkout-claims/${tenantId}`);
      if (!latestClaim || latestClaim.data.expires_at <= Date.now()) break;
    }
    return { error: 'checkout_in_progress' };
  }
  return null;
}

// plan is what the customer was shown. A full founding offer is reported, never silently upsold.
async function startCheckout(tenantId, plan, { stripe = stripeClient(), now = Date.now() } = {}) {
  const tenant = await tenants.get(tenantId);
  if (tenants.entitled(tenant)) return { error: 'already_subscribed' };
  if (tenant.billing.checkout_session_id) {
    const previous = await stripe.checkout.sessions.retrieve(tenant.billing.checkout_session_id);
    if (previous && previous.status === 'open' && previous.url) return { url: previous.url };
    if (previous && previous.status === 'complete') {
      await applyCheckout(stripe, previous.id);
      if (tenants.entitled(await tenants.get(tenantId))) return { error: 'already_subscribed' };
    }
  }
  if (!offer.OFFERS[plan]) return { error: 'unknown_plan' };
  if (plan === 'standard' && await offer.remaining() > 0) return { error: 'founding_still_open' };
  const claim = await claimCheckout(tenantId, plan, now);
  if (!claim) return await checkoutInProgress(tenantId, plan) || { error: 'checkout_in_progress' };

  const common = {
    client_reference_id: tenant.id,
    metadata: { tenant_id: tenant.id, plan },
    success_url: `${siteUrl()}/account.html?checkout=done`,
    cancel_url: `${siteUrl()}/account.html?checkout=cancelled`,
    expires_at: Math.floor(now / 1000) + HOLD_SECONDS
  };

  if (plan === 'founding') {
    try {
      await verifiedPrice(stripe, 'STRIPE_PRICE_FOUNDING_MONTHLY', offer.OFFERS.founding.monthly_cents, true);
      const held = await offer.reserve(tenant.id, {
        now,
        expiresAt: now + (HOLD_SECONDS + 15 * 60) * 1000,
        sessionState: async id => (await stripe.checkout.sessions.retrieve(id)).status
      });
      if (!held) {
        await clearClaim(tenant.id, claim);
        return { error: 'founding_full' };
      }
      const customer = await ensureCustomer(stripe, tenant);
      const session = await stripe.checkout.sessions.create({
        ...common, mode: 'setup', customer, allowed_payment_method_types: ['card'],
        custom_text: { submit: { message:
          '$0 today. $197/month starts 30 days after your receptionist is activated. No setup fee.' } }
      }, { idempotencyKey: `checkout-${claim}` });
      await offer.attachSession(tenant.id, session.id);
      await tenants.update(tenant.id, t => {
        t.billing.checkout_session_id = session.id;
        t.billing.checkout_session_url = session.url;
        return t;
      });
      return { url: session.url };
    } catch (error) {
      await offer.release(tenant.id);
      await clearClaim(tenant.id, claim);
      throw error;
    }
  }

  try {
    const monthly = await verifiedPrice(stripe, 'STRIPE_PRICE_STANDARD_MONTHLY', offer.OFFERS.standard.monthly_cents, true);
    const customer = await ensureCustomer(stripe, tenant);
    const session = await stripe.checkout.sessions.create({
      ...common, mode: 'subscription', customer,
      line_items: [{ price: monthly, quantity: 1 }],
      subscription_data: { metadata: { tenant_id: tenant.id, plan } }
    }, { idempotencyKey: `checkout-${claim}` });
    await tenants.update(tenant.id, t => {
      t.billing.checkout_session_id = session.id;
      t.billing.checkout_session_url = session.url;
      return t;
    });
    return { url: session.url };
  } catch (error) {
    await clearClaim(tenant.id, claim);
    throw error;
  }
}

const statusFromSubscription = status =>
  ['trialing', 'active', 'past_due'].includes(status) ? status
    : ['canceled', 'unpaid', 'incomplete_expired', 'paused'].includes(status) ? 'canceled' : 'incomplete';

const idOf = value => value && typeof value === 'object' ? value.id : value;

async function reconcileEntitlement(tenant, { stripe = stripeClient() } = {}) {
  if (!tenants.entitled(tenant)) return tenant;
  let valid = false;
  let verificationUnavailable = false;
  try {
    if (tenant.billing.status === 'card_on_file' && tenant.billing.checkout_session_id &&
        tenant.billing.payment_method_id) {
      const session = await stripe.checkout.sessions.retrieve(tenant.billing.checkout_session_id, {
        expand: ['setup_intent']
      });
      const intent = session.setup_intent;
      valid = session.status === 'complete' &&
        session.mode === 'setup' &&
        ((session.metadata && session.metadata.tenant_id) === tenant.id ||
          session.client_reference_id === tenant.id) &&
        tenant.billing.customer_id === idOf(session.customer) &&
        intent && intent.status === 'succeeded' &&
        tenant.billing.payment_method_id === idOf(intent.payment_method);
    } else if (tenant.billing.subscription_id) {
      const subscription = await stripe.subscriptions.retrieve(tenant.billing.subscription_id);
      valid = subscription.metadata && subscription.metadata.tenant_id === tenant.id &&
        tenant.billing.customer_id === idOf(subscription.customer) &&
        ['trialing', 'active', 'past_due'].includes(subscription.status);
    }
  } catch (error) {
    console.error('billing entitlement reconciliation failed', tenant.id, error.message);
    verificationUnavailable = true;
  }
  if (valid) return tenant;
  // Existing active subscriptions remain safe during a transient Stripe outage.
  if (verificationUnavailable && tenant.billing.subscription_id &&
      ['trialing', 'active', 'past_due'].includes(tenant.billing.status)) {
    return tenant;
  }
  await tenants.update(tenant.id, current => {
    current.billing.status = 'payment_pending';
    current.billing.plan = null;
    current.billing.payment_method_id = null;
    current.billing.subscription_id = null;
    current.billing.trial_ends_at = null;
    return current;
  });
  return tenants.get(tenant.id);
}

async function applySubscription(subscription) {
  const tenantId = subscription.metadata && subscription.metadata.tenant_id;
  if (!tenantId) return null;
  const tenant = await tenants.get(tenantId);
  if (!tenant || tenant.billing.customer_id !== idOf(subscription.customer)) return null;
  if (tenant.billing.subscription_id && tenant.billing.subscription_id !== subscription.id) return null;
  const status = statusFromSubscription(subscription.status);
  await tenants.update(tenantId, t => {
    t.billing.subscription_id = subscription.id;
    t.billing.status = status;
    t.billing.trial_ends_at = subscription.trial_end ? new Date(subscription.trial_end * 1000).toISOString() : null;
    t.billing.cancel_at_period_end = !!subscription.cancel_at_period_end;
    return t;
  });
  if (status === 'active') await analytics.track('paid', { tenant_id: tenantId, attribution: tenant.attribution, props: { plan: tenant.billing.plan || '' } });
  else if (status === 'trialing') await analytics.track('trial_started', { tenant_id: tenantId, attribution: tenant.attribution, props: { plan: tenant.billing.plan || '' } });
  else if (status === 'canceled') await analytics.track('canceled', { tenant_id: tenantId, attribution: tenant.attribution });
  return tenantId;
}

async function applyCheckout(stripe, sessionId, expectedTenantId = null) {
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent', 'subscription'] });
  const tenantId = session.metadata && session.metadata.tenant_id;
  if (!tenantId || (expectedTenantId && tenantId !== expectedTenantId) || session.status !== 'complete') return null;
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
    if (member) await analytics.track('card_saved', { tenant_id: tenantId, attribution: tenant.attribution, props: { plan: 'founding' } });
    return tenantId;
  }

  if (session.payment_status !== 'paid' || !session.subscription) return tenantId;
  await tenants.update(tenantId, t => { t.billing.plan = 'standard'; return t; });
  return applySubscription(session.subscription);
}

// The customer can return from Checkout before the webhook arrives; confirm with Stripe directly.
async function confirmCheckout(tenant, { stripe = stripeClient() } = {}) {
  if (!['none', 'payment_pending'].includes(tenant.billing.status) || !tenant.billing.checkout_session_id) return tenant;
  try { await applyCheckout(stripe, tenant.billing.checkout_session_id, tenant.id); }
  catch (error) { console.error('checkout confirmation failed', tenant.id, error.message); }
  return tenants.get(tenant.id);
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

module.exports = { stripeClient, confirmCheckout, reconcileEntitlement, startCheckout, handleStripeEvent, startFoundingSubscription, cancel, portalUrl };
