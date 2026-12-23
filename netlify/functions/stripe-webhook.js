// Stripe webhook: verifies the signature, dedupes events, and emails the owner.
const Stripe = require('stripe');
const { getStore, connectLambda } = require('@netlify/blobs');
const { send } = require('../lib/mail');
const { sendFounderText } = require('../lib/alerts');
const selfServe = require('../lib/http');
const billing = require('../lib/billing');
const provisioning = require('../lib/provisioning');

const usd = (c) => `$${((c || 0) / 100).toFixed(2)}`;

function client() {
  const opts = {};
  if (process.env.STRIPE_CONTEXT) opts.stripeContext = process.env.STRIPE_CONTEXT;
  return new Stripe(process.env.STRIPE_API_KEY, opts);
}

async function describe(stripe, event) {
  const o = event.data.object;
  switch (event.type) {
    case 'checkout.session.completed':
    case 'checkout.session.async_payment_succeeded': {
      const s = await stripe.checkout.sessions.retrieve(o.id, { expand: ['line_items'] });
      if (s.payment_status === 'unpaid') return null;
      if (s.mode === 'setup') {
        const who = s.customer_details || {};
        return { subject: 'Card saved at signup (no charge)', text: `Founding signup saved a card. Nothing was charged.\n${who.name || ''} ${who.email || ''}` };
      }
      const item = s.line_items?.data?.[0]?.description || 'Checkout';
      const who = s.customer_details || {};
      return { subject: `Paid: ${item} ${usd(s.amount_total)}`, text: `${item} paid: ${usd(s.amount_total)}\n${who.name || ''} ${who.email || ''} ${who.phone || ''}\nMode: ${s.mode}\nhttps://dashboard.stripe.com/payments/${s.payment_intent || ''}` };
    }
    case 'checkout.session.async_payment_failed':
      return { subject: 'Payment failed at checkout', text: `Checkout ${o.id} payment failed (${o.customer_details?.email || 'unknown email'}).` };
    case 'customer.subscription.created':
    case 'customer.subscription.deleted': {
      const sub = await stripe.subscriptions.retrieve(o.id);
      const verb = event.type.endsWith('created') ? 'New subscription' : 'Subscription canceled';
      return { subject: `${verb}: ${sub.id}`, text: `${verb}\nStatus: ${sub.status}\nCustomer: ${sub.customer}\nhttps://dashboard.stripe.com/subscriptions/${sub.id}` };
    }
    case 'customer.subscription.updated': {
      const sub = await stripe.subscriptions.retrieve(o.id);
      if (!sub.cancel_at_period_end || event.data.previous_attributes?.cancel_at_period_end !== false) return null;
      return { subject: `Cancellation scheduled: ${sub.id}`, text: `Customer ${sub.customer} will cancel at period end.\nhttps://dashboard.stripe.com/subscriptions/${sub.id}` };
    }
    case 'invoice.payment_failed': {
      const inv = await stripe.invoices.retrieve(o.id);
      return { subject: `Payment failed: ${usd(inv.amount_due)}`, text: `Invoice ${inv.number || inv.id} for ${inv.customer_email || inv.customer} failed. Stripe will retry automatically.\n${inv.hosted_invoice_url || ''}` };
    }
    case 'charge.refunded':
      return { subject: `Refunded: ${usd(o.amount_refunded)}`, text: `Charge ${o.id} refunded ${usd(o.amount_refunded)} (${o.billing_details?.email || ''}).` };
    case 'charge.dispute.created':
      return { subject: `DISPUTE: ${usd(o.amount)}`, text: `A customer disputed ${usd(o.amount)}. Respond before the deadline:\nhttps://dashboard.stripe.com/disputes/${o.id}` };
    default:
      return null;
  }
}

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method not allowed' };
  if (!process.env.STRIPE_API_KEY || !process.env.STRIPE_WEBHOOK_SECRET) return { statusCode: 503, body: 'not configured' };
  const sig = event.headers['stripe-signature'];
  const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '';
  const stripe = client();
  let evt;
  try {
    evt = stripe.webhooks.constructEvent(raw, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (e) {
    return { statusCode: 400, body: 'bad signature' };
  }

  connectLambda(event);
  const store = getStore('stripe-events');
  if (await store.get(evt.id)) return { statusCode: 200, body: 'duplicate' };

  try {
    if (selfServe.enabled()) {
      const tenantId = await billing.handleStripeEvent(evt);
      if (tenantId) await provisioning.onBillingChange(tenantId);
    }
    const msg = await describe(stripe, evt);
    if (msg) {
      try {
        await sendFounderText(`[Stripe] ${msg.subject}`);
      } catch (error) {
        console.error('stripe founder text failed', error);
      }
      if (process.env.OWNER_EMAIL) {
        const r = await send({ to: process.env.OWNER_EMAIL, subject: `[Stripe] ${msg.subject}`, text: msg.text });
        if (r && r.ok === false) return { statusCode: 500, body: 'email failed' };
      }
    }
  } catch (e) {
    console.error('stripe webhook failed', evt.type, e.message);
    return { statusCode: 500, body: 'error' };
  }
  await store.set(evt.id, evt.type);
  return { statusCode: 200, body: 'ok' };
};
