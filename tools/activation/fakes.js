// Fake Stripe and Twilio for end-to-end tests. Require before any netlify/ module.
const h = require('./harness');
const Module = require('module');
const crypto = require('crypto');

Object.assign(process.env, {
  SELF_SERVE_ENABLED: 'true', SELF_SERVE_RELEASE_APPROVED: 'true',
  SITE_URL: 'https://app.test', INTERNAL_WEBHOOK_SECRET: 'internal',
  OWNER_EMAIL: 'admin@tt.test', RESEND_API_KEY: 're_fake', LEAD_FROM: 'TT <hi@tt.test>',
  STRIPE_API_KEY: 'sk_fake', STRIPE_WEBHOOK_SECRET: 'whsec_fake',
  STRIPE_PRICE_FOUNDING_MONTHLY: 'price_founding', STRIPE_PRICE_STANDARD_MONTHLY: 'price_standard',
  STRIPE_PRICE_STANDARD_SETUP: 'price_setup',
  TWILIO_ACCOUNT_SID: 'ACmain', TWILIO_AUTH_TOKEN: 'maintoken',
  RETELL_API_KEY: 'retell_fake', RETELL_WEBHOOK_KEY: 'retell_fake', RETELL_AGENT_ID: 'agent_fake'
});

const fresh = () => ({
  emails: [],
  stripe: {
    sessions: new Map(), subscriptions: new Map(), created: [], seq: 0,
    checkoutIdempotency: new Map(),
    prices: {
      price_founding: { id: 'price_founding', active: true, currency: 'usd', unit_amount: 19700, recurring: { interval: 'month', interval_count: 1 } },
      price_standard: { id: 'price_standard', active: true, currency: 'usd', unit_amount: 29700, recurring: { interval: 'month', interval_count: 1 } },
      price_setup: { id: 'price_setup', active: true, currency: 'usd', unit_amount: 49900, recurring: null }
    },
    subscriptionCreateFail: 0
  },
  twilio: { accounts: new Map(), numbers: new Map(), purchases: 0, fail: 0, noNumbers: false, seq: 0, messagesFail: 0, purchaseLost: 0, routingFail: 0 },
  emailFail: 0,
  dispatched: []
});
const world = fresh();
function reset() { h.reset(); Object.assign(world, fresh()); }

class FakeStripe {
  constructor() {
    const s = () => world.stripe;
    this.prices = { retrieve: async id => s().prices[id] };
    this.customers = { create: async (input) => ({ id: 'cus_' + input.metadata.tenant_id }) };
    this.checkout = { sessions: {
      create: async (input, options) => {
        if (input.payment_method_types) throw new Error('payment_method_types is no longer supported');
        if (options && options.idempotencyKey && s().checkoutIdempotency.has(options.idempotencyKey)) {
          return s().checkoutIdempotency.get(options.idempotencyKey);
        }
        const id = 'cs_' + ++s().seq;
        const session = { ...input, id, status: 'open', payment_status: 'unpaid', url: 'https://checkout.test/' + id };
        s().sessions.set(id, session);
        if (options && options.idempotencyKey) s().checkoutIdempotency.set(options.idempotencyKey, session);
        return session;
      },
      retrieve: async id => s().sessions.get(id)
    } };
    this.subscriptions = {
      create: async (input, options) => {
        if (s().subscriptionCreateFail > 0) {
          s().subscriptionCreateFail--;
          throw new Error('subscription create unavailable');
        }
        s().created.push({ input, options });
        const sub = {
          id: 'sub_' + ++s().seq, customer: input.customer, metadata: input.metadata, status: 'trialing',
          trial_end: Math.floor(Date.now() / 1000) + input.trial_period_days * 86400
        };
        s().subscriptions.set(sub.id, sub);
        return sub;
      },
      retrieve: async id => s().subscriptions.get(id),
      list: async ({ customer }) => ({ data: [...s().subscriptions.values()].filter(x => x.customer === customer) }),
      update: async (id, change) => Object.assign(s().subscriptions.get(id), change)
    };
    this.invoices = { retrieve: async id => ({
      id, amount_due: 19700, number: 'INV-TEST', customer_email: 'sam@bayou.test',
      hosted_invoice_url: 'https://invoice.test/' + id
    }) };
    this.webhooks = { constructEvent: (raw, signature) => {
      if (signature !== 'good') throw new Error('bad signature');
      return JSON.parse(raw);
    } };
  }
}

// What Stripe does when the customer finishes hosted checkout.
function completeCheckout(sessionId) {
  const session = world.stripe.sessions.get(sessionId);
  session.status = 'complete';
  if (session.mode === 'setup') {
    session.payment_status = 'no_payment_required';
    session.setup_intent = { status: 'succeeded', payment_method: 'pm_card' };
  } else {
    session.payment_status = 'paid';
    const sub = { id: 'sub_std' + ++world.stripe.seq, customer: session.customer, metadata: session.subscription_data.metadata, status: 'active' };
    world.stripe.subscriptions.set(sub.id, sub);
    session.subscription = sub;
  }
}

const load = Module._load;
Module._load = function (request, ...rest) {
  if (request === 'stripe') return FakeStripe;
  return load.call(this, request, ...rest);
};

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function twilio(url, options) {
  const t = world.twilio;
  const path = url.pathname.replace('/2010-04-01/', '');
  const form = options.body ? new URLSearchParams(options.body) : null;
  if (t.fail > 0 && path.includes('AvailablePhoneNumbers')) { t.fail--; return reply({ message: 'boom' }, 503); }
  if (path === 'Accounts.json' && options.method === 'POST') {
    const sid = 'ACsub' + ++t.seq;
    t.accounts.set(sid, { sid, owner_account_sid: 'ACmain', status: 'active', auth_token: 'tok-' + sid, friendly_name: form.get('FriendlyName') });
    return reply(t.accounts.get(sid));
  }
  if (path === 'Accounts.json') {
    return reply({ accounts: [...t.accounts.values()].filter(a => a.friendly_name === url.searchParams.get('FriendlyName')) });
  }
  const sub = path.split('/')[1].replace('.json', '');
  if (/^Accounts\/[^/]+\.json$/.test(path)) return reply(t.accounts.get(sub));
  if (path.includes('Usage/Triggers')) return reply({ usage_triggers: [] });
  if (path.includes('AvailablePhoneNumbers')) {
    return reply({ available_phone_numbers: t.noNumbers ? [] : [{ phone_number: '+1318555' + String(2000 + t.purchases) }] });
  }
  const one = /IncomingPhoneNumbers\/([^/]+)\.json$/.exec(path);
  if (one) {
    const number = t.numbers.get(one[1]);
    if (options.method === 'POST') {
      if (t.routingFail > 0) { t.routingFail--; return reply({ message: 'routing rejected' }, 503); }
      number.voice_url = form.get('VoiceUrl');
    }
    return reply(number);
  }
  if (options.method === 'POST') {
    if (path.endsWith('/Messages.json')) {
      if (t.messagesFail > 0) { t.messagesFail--; return reply({ message: 'sms rejected' }, 503); }
      return reply({ sid: 'SM' + ++t.seq });
    }
    t.purchases++;
    const number = { sid: 'PN' + t.purchases, phone_number: form.get('PhoneNumber'), voice_url: form.get('VoiceUrl'), account: sub };
    t.numbers.set(number.sid, number);
    if (t.purchaseLost > 0) { t.purchaseLost--; throw new Error('purchase response lost'); }
    return reply(number);
  }
  return reply({ incoming_phone_numbers: [...t.numbers.values()].filter(n => n.account === sub) });
}

global.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.twilio.com') return twilio(url, options);
  if (url.hostname === 'api.resend.com') {
    const body = JSON.parse(options.body);
    if (world.emailFail > 0) { world.emailFail--; return reply({ message: 'email rejected' }, 503); }
    world.emails.push(body); return reply({ id: 'e' });
  }
  if (url.pathname.endsWith('/provision-background')) { world.dispatched.push(JSON.parse(options.body).tenant_id); return reply({}, 202); }
  throw new Error('unexpected network call: ' + url.href);
};

const fn = name => {
  const handler = require(`../../netlify/functions/${name}`).handler;
  return (...args) => {
    h.resetInvocation();
    return handler(...args);
  };
};

const post = (body, { cookie, headers } = {}) => ({
  httpMethod: 'POST',
  headers: { 'content-type': 'application/json', origin: 'https://app.test', 'x-nf-client-connection-ip': '203.0.113.9', ...(cookie && { cookie }), ...headers },
  body: JSON.stringify(body)
});
const get = (cookie, query = {}) => ({ httpMethod: 'GET', headers: cookie ? { cookie } : {}, queryStringParameters: query });

async function signIn(email, { ip = '203.0.113.9' } = {}) {
  await fn('auth')(post(
    { action: 'request_link', email },
    { headers: { 'x-nf-client-connection-ip': ip } }
  ));
  const token = /#token=([\w-]+)/.exec(world.emails.filter(m => m.to[0] === email).at(-1).text)[1];
  const result = await fn('auth')(post({ action: 'verify', token }));
  return { cookie: result.headers['Set-Cookie'].split(';')[0], token };
}

const act = async (cookie, action, extra = {}) => {
  const result = await fn('account')(post({ action, ...extra }, { cookie }));
  return { code: result.statusCode, body: JSON.parse(result.body) };
};
const view = async cookie => JSON.parse((await fn('account')(get(cookie))).body);

const stripeEvent = (type, object, id = 'evt_' + crypto.randomUUID()) => fn('stripe-webhook')({
  httpMethod: 'POST', headers: { 'stripe-signature': 'good' }, body: JSON.stringify({ id, type, data: { object } })
});

function retellSigned(body) {
  const raw = JSON.stringify(body);
  const at = Date.now();
  const digest = crypto.createHmac('sha256', 'retell_fake').update(raw + at).digest('hex');
  return { httpMethod: 'POST', headers: { 'x-retell-signature': `v=${at},d=${digest}` }, body: raw };
}

function twilioSigned(params, accountSid, functionName = 'twilio-voice') {
  const url = `https://app.test/.netlify/functions/${functionName}`;
  const all = { ...params, AccountSid: accountSid };
  const data = url + Object.keys(all).sort().map(k => k + all[k]).join('');
  const signature = crypto.createHmac('sha1', 'tok-' + accountSid).update(data).digest('base64');
  return {
    httpMethod: 'POST', rawUrl: url,
    headers: { host: 'app.test', 'x-twilio-signature': signature },
    body: new URLSearchParams(all).toString()
  };
}

const SETUP = {
  business_name: 'Bayou Plumbing', industry: 'plumbing', city: 'Monroe', owner_first_name: 'Sam',
  owner_email: 'sam@bayou.test', owner_phone: '(318) 222-0001', business_phone: '318-222-0002', area_code: '318',
  transfer_number: '318-222-0001', services: 'Drains, water heaters', service_area: 'Ouachita Parish',
  business_hours: 'Mon-Fri 8-5', timezone: 'America/Chicago',
  emergency_instructions: 'Burst pipes and gas smell'
};

module.exports = { h, world, reset, fn, post, get, signIn, act, view, stripeEvent, completeCheckout, retellSigned, twilioSigned, SETUP, FakeStripe };
