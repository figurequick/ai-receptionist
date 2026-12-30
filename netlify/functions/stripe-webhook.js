// Stripe webhook: verifies the signature, dedupes events, and emails the owner.
const Stripe = require('stripe');
const { formatPhone } = require('../lib/phone');
const { getStore, connectLambda } = require('@netlify/blobs');
const { send } = require('../lib/mail');
const { sendFounderText } = require('../lib/alerts');
const selfServe = require('../lib/http');
const billing = require('../lib/billing');
const provisioning = require('../lib/provisioning');
const { putJsonIfNew, deleteKey, getJson } = require('../lib/store');
const tenants = require('../lib/tenants');
const { sendSms } = require('../lib/twilio');
const { logError } = require('../lib/errors');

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
      return { subject: `Paid: ${item} ${usd(s.amount_total)}`, text: `${item} paid: ${usd(s.amount_total)}\n${who.name || ''} ${who.email || ''} ${formatPhone(who.phone)}\nMode: ${s.mode}\nhttps://dashboard.stripe.com/payments/${s.payment_intent || ''}` };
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
    case 'customer.subscription.trial_will_end': {
      const end = o.trial_end ? new Date(o.trial_end * 1000).toISOString().slice(0, 10) : 'soon';
      return { subject: `Trial ending ${end}: ${o.id}`, text: `A founding trial ends ${end}. The customer gets one plain reminder by email and text.\nhttps://dashboard.stripe.com/subscriptions/${o.id}` };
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

// Trial ending soon (Stripe fires ~3 days out): one plain reminder, email
// plus a text to the owner phone, claimed once per subscription and trial
// end so retries or duplicate events never double-send.
async function notifyTrialEnding(stripe, evt) {
  const sub = evt.data && evt.data.object;
  if (!sub || !sub.id) return false;
  const trialEnd = sub.trial_end ? new Date(sub.trial_end * 1000) : null;
  const claimKey = `trial-reminder/${sub.id}/${sub.trial_end || 'na'}`;
  if (!await putJsonIfNew(claimKey, { at: new Date().toISOString() })) return false;
  try {
    const tenantId = sub.metadata && sub.metadata.tenant_id;
    const tenant = tenantId ? await tenants.get(tenantId) : null;
    // Tenant isolation: only remind when the subscription is really theirs.
    if (tenantId && (!tenant || (tenant.billing.subscription_id &&
        tenant.billing.subscription_id !== sub.id))) {
      await deleteKey(claimKey);
      return false;
    }
    const customer = sub.customer
      ? await stripe.customers.retrieve(typeof sub.customer === 'string' ? sub.customer : sub.customer.id)
      : null;
    const to = (tenant && tenant.account_email) ||
      (customer && !customer.deleted && customer.email) || '';
    const siteBase = (process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '');
    const endLabel = trialEnd
      ? trialEnd.toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Chicago' })
      : 'in a few days';
    const price = tenant && tenant.billing.plan === 'standard' ? '$297' : '$197';
    let sent = false;
    if (to) {
      const r = await send({
        to,
        subject: `Your free 30 days end ${endLabel} — nothing to do to stay live`,
        text: `Hi,\n\nYour Trade Toolsmith free trial ends ${endLabel}. After that it is ${price}/month, no setup fee, no contract. The card you saved is charged automatically, so your receptionist keeps answering without a gap.\n\nWant to stop instead? Cancel anytime in your account before ${endLabel} and you will not be charged:\n${siteBase}/account.html\n\nNeed help? Reply to this email or call (844) 335-1865.\n\n— Trade Toolsmith`
      });
      sent = !!(r && r.ok) || sent;
    }
    const client = tenantId ? await getJson(`clients/${tenantId}`, null) : null;
    if (client && client.owner_phone) {
      const from = process.env.OWNER_ALERT_FROM_NUMBER || client.twilio_number;
      if (from) {
        const r = await sendSms(from, client.owner_phone,
          `Trade Toolsmith: your free 30 days end ${endLabel}. Then ${price}/month, no setup fee. Nothing to do to stay live. Cancel anytime in your account: tradetoolsmith.com/account.html`,
          { ownerAlert: true });
        sent = !!(r && r.ok) || sent;
      }
    }
    if (!sent) await deleteKey(claimKey); // let a Stripe retry try again
    return sent;
  } catch (error) {
    await deleteKey(claimKey);
    throw error;
  }
}

async function notifyCustomerBilling(stripe, evt) {
  const o = evt.data && evt.data.object;
  if (!o) return;
  const siteBase = (process.env.SITE_URL || 'https://tradetoolsmith.com').replace(/\/$/, '');
  if (evt.type === 'customer.subscription.trial_will_end') {
    await notifyTrialEnding(stripe, evt);
  } else if (evt.type === 'invoice.payment_failed') {
    const inv = await stripe.invoices.retrieve(o.id);
    const to = inv.customer_email || '';
    if (!to) return;
    await send({
      to,
      subject: 'Action needed: payment failed for your Trade Toolsmith subscription',
      text: `Hi,\n\nWe couldn't process your latest Trade Toolsmith payment (${usd(inv.amount_due)}). ` +
        `Please update your payment method so your AI receptionist stays active without interruption:\n${siteBase}/account.html\n\n` +
        `Need help? Reply to this email or call (844) 335-1865.\n\n— Trade Toolsmith`
    });
  } else if (evt.type === 'customer.subscription.deleted') {
    const sub = await stripe.subscriptions.retrieve(o.id);
    const customer = sub && sub.customer ? await stripe.customers.retrieve(typeof sub.customer === 'string' ? sub.customer : sub.customer.id) : null;
    const to = (customer && !customer.deleted && customer.email) || '';
    if (!to) return;
    await send({
      to,
      subject: 'Your Trade Toolsmith subscription has ended',
      text: `Hi,\n\nYour Trade Toolsmith subscription has been canceled. Your forwarding number stops routing through the receptionist once suspended, so remember to turn off call forwarding on your phone carrier if you no longer want calls routed here.\n\n` +
        `If you'd like a copy of your lead records or want to restart anytime, reply to this email, visit ${siteBase}/account.html, or call (844) 335-1865.\n\n— Trade Toolsmith`
    });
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
  // Keep recognizing events written by the pre-self-service handler while new events use an
  // atomic claim. A get-then-set marker is unsafe when Stripe retries concurrently.
  const oldStore = getStore('stripe-events');
  if (await oldStore.get(evt.id)) return { statusCode: 200, body: 'duplicate' };
  const claimKey = `stripe-event-seen/${evt.id}`;
  if (!await putJsonIfNew(claimKey, {
    status: 'processing',
    started_at: new Date().toISOString()
  })) return { statusCode: 200, body: 'duplicate' };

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
    try {
      await notifyCustomerBilling(stripe, evt);
    } catch (error) {
      console.error('customer billing email failed', evt.type, error && error.message);
    }
  } catch (e) {
    await deleteKey(claimKey);
    logError('stripe webhook failed', e, { event_type: evt.type });
    return { statusCode: 500, body: 'error' };
  }
  return { statusCode: 200, body: 'ok' };
};
exports.notifyTrialEnding = notifyTrialEnding;
