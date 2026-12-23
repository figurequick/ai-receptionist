// Fake Stripe, Twilio and Zoho for end-to-end tests. Require before any netlify/ module.
const h = require('./harness');
const Module = require('module');
const crypto = require('crypto');

Object.assign(process.env, {
  SELF_SERVE_ENABLED: 'true', SITE_URL: 'https://app.test', INTERNAL_WEBHOOK_SECRET: 'internal',
  OWNER_EMAIL: 'admin@tt.test', RESEND_API_KEY: 're_fake', LEAD_FROM: 'TT <hi@tt.test>',
  STRIPE_API_KEY: 'sk_fake', STRIPE_WEBHOOK_SECRET: 'whsec_fake',
  STRIPE_PRICE_FOUNDING_MONTHLY: 'price_founding', STRIPE_PRICE_STANDARD_MONTHLY: 'price_standard',
  STRIPE_PRICE_STANDARD_SETUP: 'price_setup',
  GOOGLE_OAUTH_CLIENT_ID: 'google_id', GOOGLE_OAUTH_CLIENT_SECRET: 'google_secret',
  MICROSOFT_OAUTH_CLIENT_ID: 'ms_id', MICROSOFT_OAUTH_CLIENT_SECRET: 'ms_secret',
  TWILIO_ACCOUNT_SID: 'ACmain', TWILIO_AUTH_TOKEN: 'maintoken',
  RETELL_API_KEY: 'retell_fake', RETELL_AGENT_ID: 'agent_fake',
  ZOHO_OAUTH_CLIENT_ID: 'zid', ZOHO_OAUTH_CLIENT_SECRET: 'zsecret', TOKEN_ENCRYPTION_KEY: 'test-only-key'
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
    }
  },
  twilio: { accounts: new Map(), numbers: new Map(), purchases: 0, fail: 0, noNumbers: false, seq: 0 },
  zoho: { slots: ['09:00 AM', '10:00 AM', '02:30 PM'], appointments: new Map(), down: false, declines: false, bookCalls: 0 },
  calendars: { busy: new Map(), events: new Map(), bookCalls: 0 },
  housecall: { customers: new Map(), jobs: new Map(), bookCalls: 0 },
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
    if (options.method === 'POST') number.voice_url = form.get('VoiceUrl');
    return reply(number);
  }
  if (options.method === 'POST') {
    t.purchases++;
    const number = { sid: 'PN' + t.purchases, phone_number: form.get('PhoneNumber'), voice_url: form.get('VoiceUrl'), account: sub };
    t.numbers.set(number.sid, number);
    return reply(number);
  }
  return reply({ incoming_phone_numbers: [...t.numbers.values()].filter(n => n.account === sub) });
}

function zoho(url, options) {
  const z = world.zoho;
  if (url.hostname.startsWith('accounts.')) return reply({ access_token: 'za', refresh_token: 'zr', expires_in: 3600, api_domain: 'https://www.zohoapis.com' });
  if (z.down) return reply({}, 500);
  const path = url.pathname.split('/').pop();
  const ok = returnvalue => reply({ response: { status: 'success', returnvalue } });
  if (path === 'workspaces') return ok({ data: [{ id: 'ws1', name: 'Main' }] });
  if (path === 'services') return ok({ data: [{ id: 'svc1', name: 'Service call', service_type: 'APPOINTMENT' }] });
  if (path === 'staffs') return ok({ data: [{ id: 'st1', name: 'Tech' }] });
  if (path === 'availableslots') return ok({ data: z.slots.length ? z.slots : 'Slots Not Available' });
  if (path === 'appointment') {
    z.bookCalls++;
    if (z.declines) return ok({ message: 'slot not available' });
    const id = '#TT-' + z.bookCalls;
    z.appointments.set(id, { booking_id: id, status: 'upcoming', form: Object.fromEntries(options.body) });
    return ok({ booking_id: id });
  }
  if (path === 'getappointment') return ok(z.appointments.get(url.searchParams.get('booking_id')));
  if (path === 'updateappointment') {
    z.appointments.get(options.body.get('booking_id')).status = 'cancel';
    return ok({ status: 'cancel' });
  }
  return reply({}, 404);
}

function calendarProvider(url, options) {
  const c = world.calendars;
  if (url.hostname === 'accounts.google.com' || url.hostname === 'oauth2.googleapis.com') {
    return reply({ access_token: 'ga', refresh_token: 'gr', expires_in: 3600 });
  }
  if (url.hostname === 'login.microsoftonline.com') return reply({ access_token: 'ma', refresh_token: 'mr', expires_in: 3600 });
  if (url.hostname === 'www.googleapis.com') {
    if (url.pathname === '/calendar/v3/calendars/primary') return reply({ id: 'primary', summary: 'Primary' });
    if (url.pathname.endsWith('/freeBusy')) {
      return reply({ calendars: { primary: { busy: c.busy.get('google') || [] } } });
    }
    if (options.method === 'POST' && url.pathname.includes('/events')) {
      const id = 'g-' + ++c.bookCalls;
      c.events.set(id, { ...JSON.parse(options.body), id, status: 'confirmed' });
      return reply({ id, status: 'confirmed' });
    }
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    const id = decodeURIComponent(url.pathname.split('/').pop());
    return reply(c.events.get(id) || { id, status: 'confirmed' });
  }
  if (url.hostname === 'graph.microsoft.com') {
    if (url.pathname === '/v1.0/me') return reply({ mail: 'owner@outlook.test', userPrincipalName: 'owner@outlook.test' });
    if (url.pathname.endsWith('/calendar/getSchedule')) {
      return reply({ value: [{ scheduleItems: (c.busy.get('outlook') || []).map(b => ({
        status: 'busy', start: { dateTime: b.start }, end: { dateTime: b.end }
      })) }] });
    }
    if (options.method === 'POST' && url.pathname.endsWith('/events')) {
      const id = 'o-' + ++c.bookCalls;
      c.events.set(id, { ...JSON.parse(options.body), id, isCancelled: false });
      return reply({ id, isCancelled: false });
    }
    if (options.method === 'DELETE') return new Response(null, { status: 204 });
    const id = decodeURIComponent(url.pathname.split('/').pop());
    return reply(c.events.get(id) || { id, isCancelled: false });
  }
  return reply({}, 404);
}

function housecall(url, options) {
  const h = world.housecall;
  const path = url.pathname;
  const data = options.body ? JSON.parse(options.body) : null;
  if (path === '/company') return reply({ id: 'company-1', name: 'Bayou Pro Account' });
  if (path === '/employees') return reply({ employees: [{ id: 'pro_1', first_name: 'Alex', last_name: 'Tech' }] });
  if (path === '/api/price_book/services') return reply({ data: [{ id: 'svc_hcp', name: 'Service Call', duration: 60 }] });
  if (path === '/job_fields/job_types') return reply({ job_types: [{ id: 'jt_repair', name: 'Repair' }] });
  if (path === '/company/schedule_availability/booking_windows') return reply({
    booking_windows: [
      { start_time: new Date(Date.now() + 864e5 * 2).toISOString(), end_time: new Date(Date.now() + 864e5 * 2 + 3600e3).toISOString() }
    ]
  });
  if (path === '/customers' && options.method === 'POST') {
    const id = 'cus_' + (h.customers.size + 1);
    const customer = { id, ...data, addresses: data.addresses.map((a, i) => ({ id: `${id}-a${i}`, ...a })) };
    h.customers.set(id, customer);
    return reply(customer);
  }
  if (path === '/customers') return reply({ customers: [...h.customers.values()] });
  if (path === '/jobs' && options.method === 'POST') {
    const id = 'job_' + ++h.bookCalls;
    const job = { id, ...data, work_status: 'scheduled' };
    h.jobs.set(id, job);
    return reply(job);
  }
  if (/^\/jobs\/.+/.test(path)) return reply(h.jobs.get(path.split('/').pop()) || {});
  return reply({}, 404);
}

global.fetch = async (input, options = {}) => {
  const url = new URL(String(input));
  if (url.hostname === 'api.twilio.com') return twilio(url, options);
  if (url.hostname.includes('zoho')) return zoho(url, options);
  if (url.hostname === 'accounts.google.com' || url.hostname === 'oauth2.googleapis.com' ||
      url.hostname === 'login.microsoftonline.com' || url.hostname === 'www.googleapis.com' ||
      url.hostname === 'graph.microsoft.com') return calendarProvider(url, options);
  if (url.hostname === 'api.housecallpro.com') return housecall(url, options);
  if (url.hostname === 'api.resend.com') { world.emails.push(JSON.parse(options.body)); return reply({ id: 'e' }); }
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

function twilioSigned(params, accountSid) {
  const url = 'https://app.test/.netlify/functions/twilio-voice';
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
  business_hours: 'Mon-Fri 8-5', timezone: 'America/Chicago', booking_preferences: 'Morning preferred',
  booking_start_hour: '08:00', booking_end_hour: '17:00', appointment_minutes: 60,
  emergency_instructions: 'Burst pipes and gas smell'
};

module.exports = { h, world, reset, fn, post, get, signIn, act, view, stripeEvent, completeCheckout, retellSigned, twilioSigned, SETUP };
