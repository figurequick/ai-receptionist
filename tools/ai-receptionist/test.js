const assert = require('assert');
const crypto = require('crypto');
const Module = require('module');

const store = require('../../netlify/lib/store');
const twilio = require('../../netlify/lib/twilio');
const alerts = require('../../netlify/lib/alerts');
const mail = require('../../netlify/lib/mail');
const links = require('../../netlify/lib/links');
const brain = require('../../netlify/lib/brain');
const { registerPhoneCall, verifyWebhookSignature, REGISTER_TIMEOUT_MS } = require('../../netlify/lib/retell');
const { spendSince } = require('../../netlify/lib/retell-spend');
const { workerBaseUrl } = require('../../netlify/lib/worker-url');
// Board requests are rate limited through Blobs, which these tests do not provide.
require('../../netlify/lib/session').rateLimit = async () => true;
const retellConfig = require('../../retell/llm_config.json');
const agentConfig = require('../../retell/agent_config.json');

const envKeys = [
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'RETELL_API_KEY', 'RETELL_WEBHOOK_KEY', 'RETELL_AGENT_ID',
  'URL', 'DEPLOY_URL', 'SITE_URL', 'INTERNAL_WEBHOOK_SECRET', 'OWNER_PHONE', 'OWNER_SMS_NUMBER', 'OUTREACH_NUMBER',
  'OWNER_ALERT_FROM_NUMBER', 'OWNER_EMAIL', 'OWNER_SMS_EMAIL', 'OWNER_ALERT_EMAIL', 'ADMIN_SECRET', 'FOUNDING_PAYMENT_LINK',
  'TWILIO_VOICE_FALLBACK_URL', 'SUBACCOUNT_DAILY_USAGE_ALERT_USD', 'RETELL_DAILY_ALERT_USD',
  'RETELL_AGENT_VERSION', 'JOBBER_CLIENT_ID', 'JOBBER_CLIENT_SECRET',
  'TT_DEMO_NUMBER', 'DEMO_CHECK_FROM_NUMBER'
];
const originalEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const originalFetch = global.fetch;
const originals = {
  getClientByNumber: store.getClientByNumber,
  listClients: store.listClients,
  listConvos: store.listConvos,
  saveClient: store.saveClient,
  getConvo: store.getConvo,
  saveConvo: store.saveConvo,
  saveLead: store.saveLead,
  getJson: store.getJson,
  putJson: store.putJson,
  putJsonIfNew: store.putJsonIfNew,
  deleteKey: store.deleteKey,
  loadBoardEntries: store.loadBoardEntries,
  validSignature: twilio.validSignature,
  verifyTwilioRequest: twilio.verifyTwilioRequest,
  sendSms: twilio.sendSms,
  sendOwnerAlert: alerts.sendOwnerAlert,
  mailSend: mail.send,
  mailEnabled: mail.enabled,
  think: brain.think,
  boardUrl: links.boardUrl
};

const state = {
  client: null,
  clients: [],
  convos: new Map(),
  kv: new Map(),
  seen: new Set(),
  claims: [],
  saves: 0,
  lookups: [],
  ownerAlerts: [],
  emails: [],
  leads: [],
  sms: [],
  workerCalls: [],
  workerSawConsent: false,
  mailEnabled: false,
  twilioSignatureValid: true
};

const clientBase = () => ({
  id: 'ai-qa-client',
  business_name: 'QA Remediation Plumbing',
  trade: 'plumbing',
  city: 'Shreveport',
  owner_phone: '+13185550999',
  owner_email: 'owner@example.com',
  twilio_number: '+13185550111',
  missed_call_sms: true,
  ai_receptionist: false,
  board_token: 'qa-board-token'
});

const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
const convoKey = (clientId, phone) => `${clientId}|${phone}`;
const checks = { passed: 0, failed: 0 };

function check(id, name, condition, detail = '') {
  if (condition) {
    checks.passed++;
    console.log(`  ✓ [${id}] ${name}`);
  } else {
    checks.failed++;
    console.error(`  ✗ FAIL [${id}] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

// Behavior the owner has retired. These tests stay for history but are not run.
const RETIRED = [
  [/^T-PAYMENT-TRIGGER-|^T-LEAD-OUTCOME-VOICE-FOUNDING-PAYMENT$/, 'booked jobs never trigger payment'],
  [/^T-JOBBER-(ADMIN-LINK)/, 'no admin Jobber link'],
  [/^T-RETELL-WEBHOOK-KEY$/, 'Retell signatures are verified with RETELL_API_KEY only'],
  [/^T-ADMIN-(PROVISION|PROVISION-PARTIAL-SAVE|SUBACCOUNT-STATUS)$/, 'self-activation replaces founder-run provisioning']
];

async function test(id, name, fn) {
  const retired = RETIRED.find(([pattern]) => pattern.test(id));
  if (retired) return console.log(`  - SKIP [${id}] retired: ${retired[1]}`);
  try {
    check(id, name, await fn());
  } catch (error) {
    check(id, name, false, error && error.stack ? error.stack.split('\n')[0] : String(error));
  }
}

function freshCronHeartbeats() {
  const now = new Date().toISOString();
  state.kv.set('system/cron-heartbeats', Object.fromEntries(
    ['sms-recovery', 'owner-nudge', 'followup-sequence', 'review-requests', 'weekly-report', 'call-reconcile', 'data-backup', 'alert-escalation', 'provision-sweep', 'lead-followups', 'followup-partials', 'ops-watchdog', 'demo-line-check']
      .map(name => [name, now])
  ));
}

function resetState(client = clientBase()) {
  state.client = Object.assign(clientBase(), client);
  state.clients = [clone(state.client)];
  state.convos.clear();
  state.kv.clear();
  state.seen.clear();
  state.claims.length = 0;
  state.saves = 0;
  state.lookups.length = 0;
  state.ownerAlerts.length = 0;
  state.emails.length = 0;
  state.leads.length = 0;
  state.sms.length = 0;
  state.workerCalls.length = 0;
  state.workerSawConsent = false;
  state.mailEnabled = false;
  state.twilioSignatureValid = true;
  twilio._resetSubaccountTokenCache();
}

store.getClientByNumber = async number => {
  state.lookups.push(number);
  return number === state.client.twilio_number ? clone(state.client) : null;
};
store.listClients = async () => clone(state.clients);
store.saveClient = async client => {
  state.kv.set('clients/' + client.id, clone(client));
  const index = state.clients.findIndex(candidate => candidate.id === client.id);
  if (index === -1) state.clients.push(clone(client));
  else state.clients[index] = clone(client);
  return client;
};
store.getConvo = async (clientId, phone) => clone(state.convos.get(convoKey(clientId, phone)) || null);
store.saveConvo = async (clientId, phone, convo) => {
  state.saves++;
  state.convos.set(convoKey(clientId, phone), clone(convo));
  return convo;
};
store.saveLead = async (clientId, phone, lead) => {
  state.leads.push({ clientId, phone, lead: clone(lead) });
  state.kv.set(`leads/${clientId}/${encodeURIComponent(phone)}`, clone(lead));
  return lead;
};
store.getJson = async (key, fallback) => state.kv.has(key) ? clone(state.kv.get(key)) : fallback;
store.putJson = async (key, value) => { state.kv.set(key, clone(value)); };
store.updateJson = async (key, fn) => {
  const cm = /^convos\/([^/]+)\/(.+)$/.exec(key);
  const map = cm ? state.convos : state.kv;
  const mapKey = cm ? convoKey(cm[1], decodeURIComponent(cm[2])) : key;
  const current = map.has(mapKey) ? clone(map.get(mapKey)) : null;
  const next = fn(current);
  if (next === undefined) return current;
  map.set(mapKey, clone(next));
  return clone(next);
};
store.putJsonIfNew = async (key, value) => {
  state.claims.push({ key, value: clone(value) });
  if (state.seen.has(key)) return false;
  state.seen.add(key);
  return true;
};
store.deleteKey = async key => { state.seen.delete(key); };
twilio.validSignature = () => state.twilioSignatureValid;
twilio.verifyTwilioRequest = () => state.twilioSignatureValid;
twilio.sendSms = async (from, to, body) => {
  state.sms.push({ from, to, body });
  return { ok: true, sid: `SM_${state.sms.length}` };
};
alerts.sendOwnerAlert = async (client, body, meta) => {
  state.ownerAlerts.push({ client: clone(client), body, meta: clone(meta) });
  return { ok: true };
};
mail.send = async options => {
  state.emails.push(clone(options));
  return { ok: true };
};
mail.enabled = () => state.mailEnabled;
links.boardUrl = client => `https://board.example/${client.board_token}`;

function fresh(relativePath) {
  const resolved = require.resolve(relativePath);
  delete require.cache[resolved];
  return require(relativePath);
}

function overrideEnv(values) {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  for (const [key, value] of Object.entries(values)) {
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  return () => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
}

function voiceEvent(callSid = 'CA_AI_QA', from = '+13185550123', to = state.client.twilio_number) {
  return {
    headers: {},
    body: new URLSearchParams({ CallSid: callSid, From: from, To: to }).toString()
  };
}

async function runVoice({ client = clientBase(), callSid = 'CA_AI_QA', caller = '+13185550123', fetchImpl, existingConvo, mailEnabled = false } = {}) {
  resetState(client);
  state.mailEnabled = mailEnabled;
  if (existingConvo) state.convos.set(convoKey(client.id, caller), clone(existingConvo));
  const oldFetch = global.fetch;
  global.fetch = fetchImpl || (async () => { throw new Error('unexpected network request'); });
  try {
    return await fresh('../../netlify/functions/twilio-voice.js').handler(voiceEvent(callSid, caller));
  } finally {
    global.fetch = oldFetch;
  }
}

function stubFounderSms(sendSms) {
  const alertsPath = require.resolve('../../netlify/lib/alerts.js');
  const priorAlertsModule = require.cache[alertsPath];
  const priorSendSms = twilio.sendSms;
  twilio.sendSms = sendSms;
  delete require.cache[alertsPath];
  require(alertsPath);
  return () => {
    twilio.sendSms = priorSendSms;
    if (priorAlertsModule) require.cache[alertsPath] = priorAlertsModule;
    else delete require.cache[alertsPath];
  };
}

async function runFounderCall({
  caller = '+13185550123',
  toNumber,
  callSid = 'CA_DEMO_FOUNDER_TEXT',
  smsFails = false,
  smsNeverResolves = false,
  smsDelayMs = 0,
  duplicate = false,
  fixedTime = true
} = {}) {
  const demoNumber = '+13185558267';
  const ownerNumber = '+13185550777';
  const targetNumber = toNumber || demoNumber;
  const restoreEnv = overrideEnv({
    TT_DEMO_NUMBER: demoNumber,
    DEMO_CHECK_FROM_NUMBER: '+13183746366',
    OWNER_SMS_NUMBER: ownerNumber,
    OWNER_ALERT_FROM_NUMBER: null,
    RETELL_API_KEY: 'retell-test-key',
    RETELL_AGENT_ID: 'agent-test-id'
  });
  const messages = [];
  let smsCompleted = false;
  const restoreFounderSms = stubFounderSms(async (from, to, body, options) => {
    messages.push({ from, to, body, options });
    if (smsNeverResolves) return new Promise(() => {});
    if (smsFails) throw new Error('SMS unavailable');
    if (smsDelayMs) await new Promise(resolve => setTimeout(resolve, smsDelayMs));
    smsCompleted = true;
    return { ok: true, sid: `SM_DEMO_FOUNDER_${messages.length}` };
  });
  const NativeDate = global.Date;
  if (fixedTime) {
    const fixedAt = NativeDate.parse('2024-01-15T12:42:00.000Z');
    global.Date = class extends NativeDate {
      constructor(...args) { super(...(args.length ? args : [fixedAt])); }
      static now() { return fixedAt; }
    };
  }
  try {
    const client = Object.assign(clientBase(), {
      twilio_number: targetNumber,
      ai_receptionist: true
    });
    const result = await runVoice({
      client,
      caller,
      callSid,
      fetchImpl: async () => ({ ok: true, json: async () => ({ call_id: 'call_demo_founder' }) })
    });
    const duplicateResult = duplicate
      ? await require('../../netlify/functions/twilio-voice.js').handler(voiceEvent(callSid, caller))
      : null;
    return { result, duplicateResult, messages, demoNumber, ownerNumber, smsCompleted };
  } finally {
    global.Date = NativeDate;
    restoreFounderSms();
    restoreEnv();
  }
}

async function runReconcile(clients, {
  calls = [],
  convos = [],
  childCalls = [],
  childFetchOk = true,
  mailEnabled = false
} = {}) {
  const oldFetch = global.fetch;
  const oldListClients = store.listClients;
  const oldListConvos = store.listConvos;
  const oldMailEnabled = state.mailEnabled;
  const oldEmails = state.emails.slice();
  const requests = [];
  store.listClients = async () => clone(clients);
  store.listConvos = async () => clone(convos);
  state.mailEnabled = mailEnabled;
  state.emails.length = 0;
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    const parsedUrl = new URL(String(url));
    if (parsedUrl.searchParams.has('ParentCallSid')) {
      return childFetchOk
        ? { ok: true, json: async () => ({ calls: clone(childCalls) }) }
        : { ok: false, status: 500, json: async () => ({}) };
    }
    return { ok: true, json: async () => ({ calls: clone(calls) }) };
  };
  try {
    const response = await fresh('../../netlify/functions/call-reconcile.js').handler();
    return { response, requests, emails: state.emails.slice() };
  } finally {
    global.fetch = oldFetch;
    store.listClients = oldListClients;
    store.listConvos = oldListConvos;
    state.mailEnabled = oldMailEnabled;
    state.emails.splice(0, state.emails.length, ...oldEmails);
  }
}

function reconcileInboundCall(sid) {
  return {
    sid,
    from: '+13185550123',
    direction: 'inbound',
    start_time: new Date().toISOString(),
    duration: '0',
    status: 'no-answer'
  };
}

function signTwilio(url, bodyParams = {}, token = process.env.TWILIO_AUTH_TOKEN) {
  let data = url;
  for (const key of Object.keys(bodyParams).sort()) data += key + bodyParams[key];
  return crypto.createHmac('sha1', token).update(data).digest('base64');
}

function twilioEvent(params, token = process.env.TWILIO_AUTH_TOKEN, functionName = 'twilio-sms') {
  const rawUrl = `https://example.test/.netlify/functions/${functionName}`;
  return {
    rawUrl,
    body: new URLSearchParams(params).toString(),
    headers: {
      host: 'example.test',
      'x-forwarded-host': 'example.test',
      'x-forwarded-proto': 'https',
      'x-twilio-signature': signTwilio(rawUrl, params, token)
    }
  };
}

function twilioApiResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => clone(data),
    text: async () => typeof data === 'string' ? data : JSON.stringify(data)
  };
}

const TWILIO_MAIN_SID = 'AC' + '1'.repeat(32);
const TWILIO_SUB_SID = 'AC' + '2'.repeat(32);

function signatureHeaders(url, bodyParams = {}) {
  return {
    host: 'example.test',
    'x-forwarded-host': 'example.test',
    'x-forwarded-proto': 'https',
    'x-twilio-signature': signTwilio(url, bodyParams)
  };
}

function signRetell(rawBody, timestamp = Date.now(), key = process.env.RETELL_API_KEY) {
  const digest = crypto.createHmac('sha256', key)
    .update(rawBody + String(timestamp))
    .digest('hex');
  return `v=${timestamp},d=${digest}`;
}

function callPayload({
  callId = 'retell-call-qa',
  caller = '+13185550123',
  clientId = state.client.id,
  callSid = 'CA_RETELL_QA',
  summary = 'Caller needs a burst pipe repair.',
  fields = {}
} = {}) {
  return {
    event: 'call_analyzed',
    call: {
      call_id: callId,
      from_number: caller,
      to_number: state.client.twilio_number,
      metadata: { client_id: clientId, call_sid: callSid },
      call_analysis: {
        call_summary: summary,
        custom_analysis_data: Object.assign({
          caller_name: 'Alex Smith',
          job_description: 'Burst pipe repair',
          service_address: '123 Oak St',
          urgency: 'urgent',
          callback_time: 'After 5 PM',
          text_consent: false,
          is_spam: false
        }, fields)
      }
    }
  };
}

async function runWebhook(payload, { base64 = false, signature, timestamp, rawUrl, headers = {} } = {}) {
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const signedAt = timestamp == null ? Date.now() : timestamp;
  const requestSignature = signature || signRetell(raw, signedAt);
  const event = {
    body: base64 ? Buffer.from(raw).toString('base64') : raw,
    isBase64Encoded: base64,
    headers: Object.assign({ 'x-retell-signature': requestSignature }, headers)
  };
  if (rawUrl) event.rawUrl = rawUrl;
  return fresh('../../netlify/functions/retell-webhook.js').handler(event);
}

async function boardEntriesFor(clientId) {
  return store.loadBoardEntries(clientId, {
    readBoardSnapshot: async () => null,
    listLeads: async requestedId => state.leads
      .filter(record => record.clientId === requestedId)
      .map(record => ({
        phone: record.phone,
        convo: clone(state.convos.get(convoKey(requestedId, record.phone))),
        lead: clone(record.lead)
      })),
    putJson: async () => {}
  });
}

function transferPayload({
  callSid = `CA${'a'.repeat(32)}`,
  toNumber = '+13185550111',
  clientId = 'ai-qa-client',
  args = {}
} = {}) {
  return {
    name: 'transfer_to_owner',
    call: {
      call_id: 'retell-transfer-qa',
      to_number: toNumber,
      metadata: { call_sid: callSid, client_id: clientId }
    },
    args
  };
}

async function runTransfer(payload, {
  base64 = false,
  signature,
  missingSignature = false,
  rawUrl = 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/retell-transfer',
  transferDelayMs = 0,
  fetchImpl,
  client = clientBase()
} = {}) {
  resetState(client);
  const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const requests = [];
  const oldFetch = global.fetch;
  global.fetch = async (url, options) => {
    requests.push({ url: String(url), options });
    if (!fetchImpl) throw new Error('unexpected network request');
    return fetchImpl(url, options);
  };
  const headers = {};
  if (!missingSignature) headers['x-retell-signature'] = signature || signRetell(raw);
  try {
    const transfer = fresh('../../netlify/functions/retell-transfer.js');
    transfer.transferDelayMs = transferDelayMs;
    const result = await transfer.handler({
      body: base64 ? Buffer.from(raw).toString('base64') : raw,
      isBase64Encoded: base64,
      headers,
      rawUrl
    });
    return { result, requests };
  } finally {
    global.fetch = oldFetch;
  }
}

async function runWorker(method, callSid, service = '') {
  resetState();
  const caller = '+13185550123';
  state.convos.set(convoKey(state.client.id, caller), {
    client_id: state.client.id,
    customer_phone: caller,
    channel: 'sms',
    status: 'active',
    service,
    messages: [{ direction: 'in', body: '[AI call] Test request', at: new Date().toISOString(), call_sid: callSid, voice_only: true }],
    sms_consent: { method, call_sid: callSid, number: state.client.twilio_number },
    created_at: new Date().toISOString()
  });
  process.env.INTERNAL_WEBHOOK_SECRET = 'qa-internal-secret';
  const result = await fresh('../../netlify/functions/voice-texter-background.js').handler({
    body: new URLSearchParams({
      secret: process.env.INTERNAL_WEBHOOK_SECRET,
      caller,
      toNumber: state.client.twilio_number,
      clientId: state.client.id,
      callSid
    }).toString()
  });
  return { result, sent: state.sms, convo: state.convos.get(convoKey(state.client.id, caller)) };
}

async function main() {
  console.log('AI receptionist mocked tests\n');
  process.env.TWILIO_ACCOUNT_SID = 'AC_TEST';
  process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';
  process.env.RETELL_API_KEY = 'retell-test-key';
  delete process.env.RETELL_WEBHOOK_KEY;
  process.env.RETELL_AGENT_ID = 'agent-test-id';
  process.env.URL = 'https://preview.example/';
  process.env.DEPLOY_URL = 'https://draft.example/';
  delete process.env.SITE_URL;
  process.env.INTERNAL_WEBHOOK_SECRET = 'qa-internal-secret';

  await test('T-PAYMENT-TRIGGER-EMAILS-ONCE', 'founding trigger emails owner and founder once without sending SMS', async () => {
    resetState();
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    try {
      const payment = fresh('../../netlify/functions/lead-outcome.js');
      const client = Object.assign(clientBase(), {
        id: 'qa-founding-payment',
        terms: 'founding',
        payment_triggered_at: null
      });
      const convo = { outcome: 'booked', name: 'Test Customer' };
      await payment.triggerPaymentCheck(client, convo);
      await payment.triggerPaymentCheck(client, convo);
      const ownerEmail = state.emails.find(email => email.to === client.owner_email);
      const founderEmail = state.emails.find(email => email.to === 'founder@example.com');
      return state.sms.length === 0 && state.emails.length === 2 &&
        state.emails[0].to === 'founder@example.com' && state.emails[1].to === client.owner_email &&
        ownerEmail && ownerEmail.subject === 'Your first booked job through Trade Toolsmith' &&
        ownerEmail.text === "Congratulations on the first booked job from your Trade Toolsmith line. As agreed, your $197/month founding plan starts today and is billed to the card you saved at setup. Your rate stays locked while you're subscribed. Thank you for being a founding shop. — Jacob, Trade Toolsmith" &&
        founderEmail && founderEmail.subject === `PAYMENT TRIGGER: ${client.business_name} booked their first job` &&
        founderEmail.text === `${client.business_name}'s first booked job was just confirmed (Test Customer). End their trial now in Stripe: Customers → ${client.business_name} → subscription → End trial now. If they have no card on file, send them https://buy.stripe.com/14A6oGdQie4K8dggp0g3605.`;
    } finally {
      restoreEnv();
    }
  });

  await test('T-PAYMENT-TRIGGER-FOUNDER-NOT-OK-RETRIES', 'a not-ok founder email clears the marker and retries both messages', async () => {
    const client = Object.assign(clientBase(), { terms: 'founding' });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    const originalSend = mail.send;
    const originalError = console.error;
    const attempts = [];
    let failFounder = true;
    mail.send = async message => {
      attempts.push(clone(message));
      if (message.to === 'founder@example.com' && failFounder) {
        failFounder = false;
        return { ok: false };
      }
      state.emails.push(clone(message));
      return { ok: true };
    };
    console.error = () => {};
    try {
      const payment = fresh('../../netlify/functions/lead-outcome.js');
      const convo = { outcome: 'booked', name: 'First lead' };
      await payment.triggerPaymentCheck(client, convo);
      const savedAfterFailure = state.kv.get('clients/' + client.id);
      const markerCleared = !client.payment_triggered_at &&
        savedAfterFailure && !savedAfterFailure.payment_triggered_at;
      const ownerNotSent = state.emails.length === 0;
      await payment.triggerPaymentCheck(client, convo);
      return markerCleared && ownerNotSent && attempts.length === 3 &&
        attempts[0].to === 'founder@example.com' &&
        attempts[1].to === 'founder@example.com' &&
        attempts[2].to === client.owner_email &&
        state.emails.length === 2 &&
        state.emails[0].to === 'founder@example.com' &&
        state.emails[1].to === client.owner_email &&
        client.payment_triggered_at &&
        state.kv.get('clients/' + client.id).payment_triggered_at &&
        state.sms.length === 0;
    } finally {
      mail.send = originalSend;
      console.error = originalError;
      restoreEnv();
    }
  });

  await test('T-PAYMENT-TRIGGER-FOUNDER-FAILURE-PRESERVES-CLIENT-EDITS', 'a failed founder email preserves client edits made while sending', async () => {
    const client = Object.assign(clientBase(), { terms: 'founding' });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    const originalSend = mail.send;
    const originalError = console.error;
    const attempts = [];
    mail.send = async message => {
      attempts.push(clone(message));
      const key = 'clients/' + client.id;
      const stored = state.kv.get(key);
      state.kv.set(key, Object.assign({}, stored, { business_name: 'Edited Name' }));
      return { ok: false };
    };
    console.error = () => {};
    try {
      const payment = fresh('../../netlify/functions/lead-outcome.js');
      await payment.triggerPaymentCheck(client, { outcome: 'booked', name: 'First lead' });
      const saved = state.kv.get('clients/' + client.id);
      return attempts.length === 1 &&
        attempts[0].to === 'founder@example.com' &&
        saved.business_name === 'Edited Name' &&
        !saved.payment_triggered_at &&
        !client.payment_triggered_at;
    } finally {
      mail.send = originalSend;
      console.error = originalError;
      restoreEnv();
    }
  });

  await test('T-PAYMENT-TRIGGER-FOUNDER-THROW-RETRIES', 'a thrown founder email clears the marker and retries both messages', async () => {
    const client = Object.assign(clientBase(), { terms: 'founding' });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    const originalSend = mail.send;
    const originalError = console.error;
    const attempts = [];
    let failFounder = true;
    mail.send = async message => {
      attempts.push(clone(message));
      if (message.to === 'founder@example.com' && failFounder) {
        failFounder = false;
        throw new Error('mock founder email failure');
      }
      state.emails.push(clone(message));
      return { ok: true };
    };
    console.error = () => {};
    try {
      const payment = fresh('../../netlify/functions/lead-outcome.js');
      const convo = { outcome: 'booked', name: 'First lead' };
      await payment.triggerPaymentCheck(client, convo);
      const savedAfterFailure = state.kv.get('clients/' + client.id);
      const markerCleared = !client.payment_triggered_at &&
        savedAfterFailure && !savedAfterFailure.payment_triggered_at;
      const ownerNotSent = state.emails.length === 0;
      await payment.triggerPaymentCheck(client, convo);
      return markerCleared && ownerNotSent && attempts.length === 3 &&
        attempts[0].to === 'founder@example.com' &&
        attempts[1].to === 'founder@example.com' &&
        attempts[2].to === client.owner_email &&
        state.emails.length === 2 &&
        state.emails[0].to === 'founder@example.com' &&
        state.emails[1].to === client.owner_email &&
        client.payment_triggered_at &&
        state.kv.get('clients/' + client.id).payment_triggered_at &&
        state.sms.length === 0;
    } finally {
      mail.send = originalSend;
      console.error = originalError;
      restoreEnv();
    }
  });

  await test('T-CLEAN-SUMMARY-1', 'summary cleanup removes owner-alert callback tails', () =>
    brain.cleanSummary('Jacob reports a burst pipe flooding the kitchen at 123 Main St, Lafayette; water shut-off advised and owner alerted for emergency callback.') ===
      'Jacob reports a burst pipe flooding the kitchen at 123 Main St, Lafayette.');

  await test('T-CLEAN-SUMMARY-2', 'summary cleanup removes a later owner-alert sentence', () =>
    brain.cleanSummary('Demo lead: Jacob Levy has an active kitchen sink leak at 123 Test Avenue, Monroe, LA. Owner alerted to call back immediately.') ===
      'Demo lead: Jacob Levy has an active kitchen sink leak at 123 Test Avenue, Monroe, LA.');

  await test('T-CLEAN-SUMMARY-3', 'summary cleanup preserves customer and job facts', () => {
    const summary = 'Jacob needs a kitchen sink leak looked at, 123 Main St.';
    return brain.cleanSummary(summary) === summary;
  });

  await test('T-CLEAN-SUMMARY-4', 'summary cleanup preserves the original when nothing remains', () =>
    brain.cleanSummary('Owner alerted.') === 'Owner alerted.');

  await test('T-WORKER-URL-FALLBACKS', 'worker base uses forwarded host, host, DEPLOY_URL, then production fallback', () => {
    const originalDeployUrl = process.env.DEPLOY_URL;
    try {
      process.env.DEPLOY_URL = 'https://draft.example///';
      const forwardedHost = workerBaseUrl({ headers: { 'x-forwarded-host': 'forwarded.example' } });
      const host = workerBaseUrl({ headers: { host: 'host.example' } });
      const deployUrl = workerBaseUrl({ headers: {} });
      delete process.env.DEPLOY_URL;
      const productionFallback = workerBaseUrl({ headers: {} });
      return forwardedHost === 'https://forwarded.example' &&
        host === 'https://host.example' &&
        deployUrl === 'https://draft.example' &&
        productionFallback === 'https://tradetoolsmith.com';
    } finally {
      if (originalDeployUrl === undefined) delete process.env.DEPLOY_URL;
      else process.env.DEPLOY_URL = originalDeployUrl;
    }
  });

  await test('T-SIG-1', 'Twilio signature retains path-only behavior without a query', () => {
    const url = 'https://example.test/.netlify/functions/twilio-voice';
    const event = { rawUrl: url, headers: signatureHeaders(url), body: '' };
    return originals.validSignature(event);
  });
  await test('T-SIG-2', 'Twilio signature includes rawUrl query string', () => {
    const url = 'https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=%2B13185550111';
    const event = { rawUrl: url, headers: signatureHeaders(url), body: '' };
    return originals.validSignature(event);
  });
  await test('T-SIG-3', 'Twilio signature supports rawQuery and queryStringParameters fallbacks', () => {
    const url = 'https://example.test/.netlify/functions/voice-ai-bridge?step=done&to=%2B13185550111';
    const rawQueryEvent = {
      path: '/.netlify/functions/voice-ai-bridge',
      rawQuery: 'step=done&to=%2B13185550111',
      headers: signatureHeaders(url),
      body: ''
    };
    const queryParametersEvent = {
      path: '/.netlify/functions/voice-ai-bridge',
      queryStringParameters: { step: 'done', to: '+13185550111' },
      headers: signatureHeaders(url),
      body: ''
    };
    return originals.validSignature(rawQueryEvent) && originals.validSignature(queryParametersEvent);
  });
  await test('T-SIG-4', 'Twilio rejects a path-only signature when a query is present', () => {
    const url = 'https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=%2B13185550111';
    const wrong = signTwilio('https://example.test/.netlify/functions/voice-ai-bridge');
    return !originals.validSignature({
      rawUrl: url,
      headers: Object.assign(signatureHeaders(url), { 'x-twilio-signature': wrong }),
      body: ''
    });
  });

  await test('T-SIG-SUBACCOUNT-ACCEPT', 'subaccount signatures use the subaccount token fetched with main-account auth and are cached', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    state.clients = [Object.assign(clientBase(), { twilio_subaccount_sid: TWILIO_SUB_SID })];
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return twilioApiResponse({
        sid: TWILIO_SUB_SID,
        owner_account_sid: TWILIO_MAIN_SID,
        status: 'active',
        auth_token: 'subaccount-token'
      });
    };
    twilio._resetSubaccountTokenCache();
    try {
      const event = twilioEvent({ AccountSid: TWILIO_SUB_SID, CallSid: 'CA_SUBACCOUNT' }, 'subaccount-token');
      const first = await originals.verifyTwilioRequest(event);
      const second = await originals.verifyTwilioRequest(event);
      return first && second && requests.length === 1 &&
        requests[0].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}.json` &&
        requests[0].options.headers.Authorization === `Basic ${Buffer.from(`${TWILIO_MAIN_SID}:main-account-token`).toString('base64')}`;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-SIG-SUBACCOUNT-REJECT-MAIN', 'subaccount verification rejects a request signed only with the main token and refreshes once', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    state.clients = [Object.assign(clientBase(), { twilio_subaccount_sid: TWILIO_SUB_SID })];
    let fetches = 0;
    const oldFetch = global.fetch;
    global.fetch = async () => {
      fetches++;
      return twilioApiResponse({
        owner_account_sid: TWILIO_MAIN_SID,
        status: 'active',
        auth_token: 'subaccount-token'
      });
    };
    twilio._resetSubaccountTokenCache();
    try {
      const event = twilioEvent({ AccountSid: TWILIO_SUB_SID, CallSid: 'CA_MAIN_TOKEN' }, 'main-account-token');
      return !(await originals.verifyTwilioRequest(event)) && fetches === 2;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-SIG-SUBACCOUNT-UNKNOWN', 'unknown subaccount SIDs are rejected without a Twilio API fetch', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    let fetches = 0;
    const oldFetch = global.fetch;
    global.fetch = async () => { fetches++; throw new Error('unexpected fetch'); };
    twilio._resetSubaccountTokenCache();
    try {
      const event = twilioEvent({ AccountSid: 'AC' + '3'.repeat(32), CallSid: 'CA_UNKNOWN' }, 'unknown-token');
      return !(await originals.verifyTwilioRequest(event)) && fetches === 0;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-SIG-SUBACCOUNT-ACCOUNT-STATE', 'subaccount verification rejects wrong owners and suspended accounts', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    state.clients = [Object.assign(clientBase(), { twilio_subaccount_sid: TWILIO_SUB_SID })];
    const oldFetch = global.fetch;
    let account = {};
    global.fetch = async () => twilioApiResponse(account);
    twilio._resetSubaccountTokenCache();
    try {
      const event = twilioEvent({ AccountSid: TWILIO_SUB_SID, CallSid: 'CA_ACCOUNT_STATE' }, 'subaccount-token');
      account = { owner_account_sid: 'AC' + '4'.repeat(32), status: 'active', auth_token: 'subaccount-token' };
      const wrongOwner = await originals.verifyTwilioRequest(event);
      twilio._resetSubaccountTokenCache();
      account = { owner_account_sid: TWILIO_MAIN_SID, status: 'suspended', auth_token: 'subaccount-token' };
      const suspended = await originals.verifyTwilioRequest(event);
      return !wrongOwner && !suspended;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-SIG-MAIN-ACCOUNT', 'main-account and missing-AccountSid requests retain main-token validation', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    let fetches = 0;
    const oldFetch = global.fetch;
    global.fetch = async () => { fetches++; throw new Error('unexpected fetch'); };
    twilio._resetSubaccountTokenCache();
    try {
      const mainEvent = twilioEvent({ AccountSid: TWILIO_MAIN_SID, CallSid: 'CA_MAIN' }, 'main-account-token');
      const missingEvent = twilioEvent({ CallSid: 'CA_MISSING' }, 'main-account-token');
      return await originals.verifyTwilioRequest(mainEvent) &&
        await originals.verifyTwilioRequest(missingEvent) && fetches === 0;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-RECONCILE-SUBACCOUNT-CALLS', 'call reconciliation fetches calls through the client subaccount', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = {
        id: 'qa-reconcile-sub',
        twilio_subaccount_sid: TWILIO_SUB_SID,
        twilio_number: '+13185550131'
      };
      const { response, requests } = await runReconcile([client]);
      const url = new URL(requests[0].url);
      return response.statusCode === 200 &&
        url.pathname === `/2010-04-01/Accounts/${TWILIO_SUB_SID}/Calls.json` &&
        url.searchParams.get('To') === client.twilio_number &&
        requests[0].options.headers.Authorization ===
          'Basic ' + Buffer.from(`${TWILIO_MAIN_SID}:main-account-token`).toString('base64');
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-MAIN-CALLS', 'call reconciliation keeps main-account clients on the main Calls API path', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = { id: 'qa-reconcile-main', twilio_number: '+13185550132' };
      const { response, requests } = await runReconcile([client]);
      const url = new URL(requests[0].url);
      return response.statusCode === 200 &&
        url.pathname === `/2010-04-01/Accounts/${TWILIO_MAIN_SID}/Calls.json` &&
        url.searchParams.get('To') === client.twilio_number;
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-TWILIO-NUMBER', 'call reconciliation queries clients that only have twilio_number', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = { id: 'qa-reconcile-number-only', twilio_number: '+13185550133' };
      const { response, requests } = await runReconcile([client]);
      const url = new URL(requests[0].url);
      return !Object.prototype.hasOwnProperty.call(client, 'number') &&
        response.statusCode === 200 && requests.length === 1 &&
        url.searchParams.get('To') === client.twilio_number;
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-OWNER-RING-COMPLETED', 'owner-answered ring-first calls are not reported as gaps', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = Object.assign(clientBase(), {
        id: 'qa-reconcile-owner-ring',
        ring_owner_first: true,
        twilio_subaccount_sid: TWILIO_SUB_SID
      });
      const call = reconcileInboundCall('CA_RECON_OWNER_COMPLETED');
      const { response, requests, emails } = await runReconcile([client], {
        calls: [call],
        childCalls: [{ sid: 'CA_RECON_OWNER_LEG', status: 'completed' }],
        mailEnabled: true
      });
      const childRequest = requests.find(request =>
        new URL(request.url).searchParams.has('ParentCallSid')
      );
      const childUrl = childRequest && new URL(childRequest.url);
      return response.statusCode === 200 && JSON.parse(response.body).gaps === 0 &&
        emails.length === 0 && childUrl &&
        childUrl.pathname === `/2010-04-01/Accounts/${TWILIO_SUB_SID}/Calls.json` &&
        childUrl.searchParams.get('ParentCallSid') === call.sid &&
        childUrl.searchParams.get('PageSize') === '20';
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-OWNER-RING-NO-ANSWER', 'ring-first calls with no-answer child legs remain gaps', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = Object.assign(clientBase(), { ring_owner_first: true });
      const { response, requests, emails } = await runReconcile([client], {
        calls: [reconcileInboundCall('CA_RECON_OWNER_NO_ANSWER')],
        childCalls: [{ sid: 'CA_RECON_OWNER_LEG', status: 'no-answer' }],
        mailEnabled: true
      });
      return response.statusCode === 200 && JSON.parse(response.body).gaps === 1 &&
        requests.some(request => new URL(request.url).searchParams.has('ParentCallSid')) &&
        emails.length === 1 &&
        emails[0].text.includes('NOT RECOVERED — needs manual callback NOW');
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-OWNER-RING-CHILD-FAILURE', 'child-leg lookup failures fall through to gap alerts', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = Object.assign(clientBase(), { ring_owner_first: true });
      const { response, requests, emails } = await runReconcile([client], {
        calls: [reconcileInboundCall('CA_RECON_OWNER_CHILD_FAILURE')],
        childFetchOk: false,
        mailEnabled: true
      });
      return response.statusCode === 200 && JSON.parse(response.body).gaps === 1 &&
        requests.some(request => new URL(request.url).searchParams.has('ParentCallSid')) &&
        emails.length === 1 &&
        emails[0].text.includes('NOT RECOVERED — needs manual callback NOW');
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-NO-OWNER-RING-FLAG', 'clients without ring_owner_first are not queried for child legs', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = clientBase();
      const { response, requests, emails } = await runReconcile([client], {
        calls: [reconcileInboundCall('CA_RECON_NO_OWNER_RING')],
        mailEnabled: true
      });
      return response.statusCode === 200 && JSON.parse(response.body).gaps === 1 &&
        !requests.some(request => new URL(request.url).searchParams.has('ParentCallSid')) &&
        emails.length === 1;
    } finally {
      restoreEnv();
    }
  });

  await test('T-RECONCILE-OWNER-RING-RECORDED', 'recorded ring-first calls skip child-leg lookup', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    try {
      const client = Object.assign(clientBase(), { ring_owner_first: true });
      const call = reconcileInboundCall('CA_RECON_OWNER_RECORDED');
      const { response, requests, emails } = await runReconcile([client], {
        calls: [call],
        convos: [{
          customer_phone: call.from,
          messages: [{ direction: 'in', call_sid: call.sid }]
        }],
        mailEnabled: true
      });
      return response.statusCode === 200 && JSON.parse(response.body).gaps === 0 &&
        !requests.some(request => new URL(request.url).searchParams.has('ParentCallSid')) &&
        emails.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-SMS-DISABLED-GUARD', 'sendSms skips disabled numbers before configuration checks while normal clients still send', async () => {
    const from = '+13183746366';
    const oldFetch = global.fetch;
    const fetches = [];
    global.fetch = async (url, options) => {
      fetches.push({ url: String(url), options });
      return { ok: true, clone: () => ({ json: async () => ({ sid: 'SM_NORMAL_SEND' }) }) };
    };
    try {
      resetState(Object.assign(clientBase(), { id: 'tt-support', twilio_number: from, sms_disabled: true }));
      const restoreTwilioEnv = overrideEnv({ TWILIO_ACCOUNT_SID: null, TWILIO_AUTH_TOKEN: null });
      let disabledResult;
      try {
        disabledResult = await originals.sendSms(from, '+13185550123', 'must not send');
      } finally {
        restoreTwilioEnv();
      }
      const fetchesAfterDisabled = fetches.length;

      resetState(Object.assign(clientBase(), { id: 'normal-line', twilio_number: from }));
      const normalResult = await originals.sendSms(from, '+13185550123', 'normal message');
      return disabledResult.ok === false && disabledResult.skipped === true && disabledResult.disabled === true &&
        fetchesAfterDisabled === 0 && normalResult.ok === true && normalResult.sid === 'SM_NORMAL_SEND' &&
        fetches.length === 1 && fetches[0].options.method === 'POST';
    } finally {
      global.fetch = oldFetch;
    }
  });

  const fallbackClient = Object.assign(clientBase(), { ai_receptionist: false });
  const expectedFallback = '<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Google.en-US-Neural2-F">Hi, thanks for calling QA Remediation Plumbing! We\'re on a job right now and can\'t pick up.</Say><Gather input="speech dtmf" numDigits="1" action="/.netlify/functions/twilio-voice-action" method="POST" speechTimeout="3" timeout="6" speechModel="phone_call"><Say voice="Google.en-US-Neural2-F">To get a text from QA Remediation Plumbing about this call, press 2. We\'ll only text about your request. Message frequency varies, and message and data rates may apply. Reply HELP for help or STOP to opt out. Terms and privacy are at tradetoolsmith dot com slash S M S. Or, in one sentence, tell me what\'s going on and I\'ll pass it to the team. If this is an emergency, press 1.</Say></Gather><Say voice="Google.en-US-Neural2-F">No problem — we\'ll make sure the team knows you called.</Say><Hangup/></Response>';

  await test('T-AI-OFF', 'AI-off voice response keeps press-2 TwiML and legacy missed-call alerts', async () => {
    const result = await runVoice({ client: fallbackClient, callSid: 'CA_AI_OFF', mailEnabled: true });
    return result.statusCode === 200 && result.body === expectedFallback &&
      state.ownerAlerts.length === 1 && state.ownerAlerts[0].meta.kind === 'missed-call' &&
      state.emails.length === 1 && state.emails[0].subject === 'Missed call — (318) 555-0123' &&
      state.saves === 1 && state.convos.size === 1;
  });

  await test('T-OWNER-RING-FIRST', 'owner-first client dials the owner without writing a missed-call lead', async () => {
    const client = Object.assign(clientBase(), { ring_owner_first: true });
    const result = await runVoice({ client, callSid: 'CA_OWNER_RING_FIRST' });
    const bridgeUrl = `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step: 'owner-ring-done', to: client.twilio_number }).toString()}`;
    return result.statusCode === 200 &&
      result.body === twilio.twiml(`<Dial timeout="12" action="${twilio.xmlEscape(bridgeUrl)}" method="POST">${twilio.xmlEscape(client.owner_phone)}</Dial>`) &&
      !result.body.includes('callerId=') &&
      state.ownerAlerts.length === 0 && state.emails.length === 0 &&
      state.saves === 0 && state.convos.size === 0;
  });

  await test('T-OWNER-RING-ANONYMOUS', 'owner-first dial uses the called line as caller ID for anonymous callers', async () => {
    const client = Object.assign(clientBase(), { ring_owner_first: true });
    const result = await runVoice({ client, callSid: 'CA_OWNER_RING_ANONYMOUS', caller: 'Anonymous' });
    return result.statusCode === 200 &&
      result.body.includes(`<Dial callerId="${twilio.xmlEscape(client.twilio_number)}" timeout="12"`) &&
      result.body.includes('step=owner-ring-done&amp;to=%2B13185550111') &&
      state.ownerAlerts.length === 0 && state.emails.length === 0 &&
      state.saves === 0 && state.convos.size === 0;
  });

  await test('T-OWNER-RING-NO-PHONE', 'owner-first flag without an owner phone keeps the existing missed-call flow', async () => {
    const client = Object.assign(clientBase(), { owner_phone: '' });
    const summarize = () => {
      const convo = state.convos.get(convoKey(client.id, '+13185550123'));
      return {
        saves: state.saves,
        convo: convo && {
          client_id: convo.client_id,
          customer_phone: convo.customer_phone,
          channel: convo.channel,
          status: convo.status,
          created: !!convo.created_at,
          messages: convo.messages.map(({ direction, body, call_sid, voice_only }) => ({
            direction, body, call_sid, voice_only
          }))
        },
        alerts: state.ownerAlerts.map(({ body, meta }) => ({ body, meta })),
        emails: state.emails.map(({ to, subject, text }) => ({ to, subject, text }))
      };
    };
    const flagged = await runVoice({
      client: Object.assign({}, client, { ring_owner_first: true }),
      callSid: 'CA_OWNER_RING_NO_PHONE',
      mailEnabled: true
    });
    const flaggedState = summarize();
    const legacy = await runVoice({ client, callSid: 'CA_OWNER_RING_NO_PHONE', mailEnabled: true });
    return flagged.statusCode === 200 && flagged.body === expectedFallback &&
      legacy.statusCode === 200 && legacy.body === expectedFallback &&
      JSON.stringify(flaggedState) === JSON.stringify(summarize());
  });

  await test('T-SMS-DISABLED-VOICE-PROMPT', 'sms-disabled missed calls get the no-text prompt and email alert', async () => {
    const client = Object.assign(clientBase(), { sms_disabled: true, missed_call_sms: true });
    const result = await runVoice({ client, callSid: 'CA_SMS_DISABLED_PROMPT', mailEnabled: true });
    return result.statusCode === 200 &&
      !/press 2|get a text|only text/i.test(result.body) &&
      result.body.includes('In one sentence, tell me what') &&
      state.emails.length === 1 && state.emails[0].text.includes('Automatic text-back is OFF') &&
      state.ownerAlerts.length === 1 && state.ownerAlerts[0].body.includes('Automatic text-back is OFF');
  });

  await test('T-DEMO-NO-NAME-ADOPTION', 'demo SMS keeps the configured business name when a prospect shares theirs', async () => {
    const client = Object.assign(clientBase(), {
      id: 'demo-ridgeline',
      demo: true,
      business_name: 'Acadiana Plumbing & HVAC'
    });
    resetState(client);
    const from = '+13185550123';
    const oldThink = brain.think;
    let thinkBusinessName = null;
    brain.think = async passedClient => {
      thinkBusinessName = passedClient.business_name;
      return {
        reply: 'How can we help with your plumbing today?',
        name: null,
        service: null,
        urgency: null,
        address: null,
        summary: 'Prospect is trying the demo line.',
        qualified: false,
        handoff: false,
        status: 'active'
      };
    };
    try {
      const result = await fresh('../../netlify/functions/twilio-sms.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: client.twilio_number,
          Body: 'My business name is Bayou Test Plumbing',
          MessageSid: 'SM_DEMO_NO_NAME_ADOPTION',
          NumMedia: '0'
        }).toString()
      });
      const convo = state.convos.get(convoKey(client.id, from));
      return result.statusCode === 200 &&
        thinkBusinessName === client.business_name &&
        convo && convo.demo_biz === undefined &&
        convo.messages.some(m => m.direction === 'in' && m.body === 'My business name is Bayou Test Plumbing');
    } finally {
      brain.think = oldThink;
    }
  });

  await test('T-SMS-DISABLED-INBOUND', 'disabled SMS lines record, email once, skip AI and SMS, and still close on STOP', async () => {
    const from = '+13185550123';
    const client = Object.assign(clientBase(), {
      id: 'tt-support',
      twilio_number: '+13183746366',
      board_label: 'Support',
      sms_disabled: true,
      missed_call_sms: true
    });
    resetState(client);
    state.mailEnabled = true;
    const oldThink = brain.think;
    let thinkCalls = 0;
    brain.think = async () => {
      thinkCalls++;
      return { reply: 'This must not run.' };
    };
    try {
      const handler = fresh('../../netlify/functions/twilio-sms.js').handler;
      const first = await handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: client.twilio_number,
          Body: 'My pipe needs attention.',
          MessageSid: 'SM_SUPPORT_DISABLED_TEXT'
        }).toString()
      });
      const expectedEmail = state.emails[0] && state.emails[0].text;
      const stop = await handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: client.twilio_number,
          Body: 'STOP',
          MessageSid: 'SM_SUPPORT_DISABLED_STOP'
        }).toString()
      });
      const convo = state.convos.get(convoKey(client.id, from));
      return first.statusCode === 200 && stop.statusCode === 200 &&
        convo && convo.status === 'closed' && convo.service === 'Text to Support line' &&
        convo.messages.some(message => message.sid === 'SM_SUPPORT_DISABLED_TEXT') &&
        convo.messages.some(message => message.sid === 'SM_SUPPORT_DISABLED_STOP') &&
        thinkCalls === 0 && state.sms.length === 0 &&
        state.emails.length === 1 &&
        state.emails[0].subject === 'New text to Support line from (318) 555-0123' &&
        expectedEmail.includes('My pipe needs attention.') &&
        expectedEmail.includes('cannot send texts') &&
        expectedEmail.includes(`Lead Board: ${links.boardShortUrl(client)}`) &&
        state.emails[0].html.includes('Open Lead Board');
    } finally {
      brain.think = oldThink;
    }
  });

  await test('T-TWILIO-ACCOUNT-MISMATCH-WEBHOOKS', 'SMS, voice-action, and bridge reject requests from another Twilio account', async () => {
    const restoreEnv = overrideEnv({ TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID });
    const oldVerifier = twilio.verifyTwilioRequest;
    twilio.verifyTwilioRequest = async () => true;
    try {
      resetState();
      const sms = await fresh('../../netlify/functions/twilio-sms.js').handler({
        body: new URLSearchParams({
          AccountSid: TWILIO_SUB_SID,
          From: '+13185550123',
          To: state.client.twilio_number,
          Body: 'status please',
          MessageSid: 'SM_ACCOUNT_MISMATCH'
        }).toString()
      });
      resetState();
      const action = await fresh('../../netlify/functions/twilio-voice-action.js').handler({
        body: new URLSearchParams({
          AccountSid: TWILIO_SUB_SID,
          From: '+13185550123',
          To: state.client.twilio_number,
          CallSid: 'CA_ACTION_MISMATCH',
          Digits: '2'
        }).toString()
      });
      resetState();
      const bridge = await fresh('../../netlify/functions/voice-ai-bridge.js').handler({
        rawUrl: `https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=${encodeURIComponent(state.client.twilio_number)}`,
        body: new URLSearchParams({ AccountSid: TWILIO_SUB_SID, From: '+13185550123' }).toString()
      });
      return [sms, action, bridge].every(result => result.statusCode === 403 && result.body === 'forbidden');
    } finally {
      twilio.verifyTwilioRequest = oldVerifier;
      restoreEnv();
    }
  });

  await test('T-VOICE-ACTION-SMS-DISABLED', 'disabled press-2 action does not invoke the voice texter', async () => {
    const client = Object.assign(clientBase(), { sms_disabled: true, missed_call_sms: true });
    resetState(client);
    const oldFetch = global.fetch;
    let fetchCalls = 0;
    global.fetch = async () => {
      fetchCalls++;
      return { ok: true, status: 200 };
    };
    try {
      const result = await fresh('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: '+13185550123',
          To: client.twilio_number,
          Digits: '2',
          CallSid: 'CA_SMS_DISABLED_DIGIT_2'
        }).toString()
      });
      return result.statusCode === 200 && result.body.includes('No problem — we') &&
        !result.body.includes('texting you now') && fetchCalls === 0 &&
        state.sms.length === 0 && state.saves === 0 && state.convos.size === 0;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-OUTREACH-SMS-RECORD', 'outreach SMS stores the inbound SID and forwards by email only', async () => {
    const outreachNumber = '+13187688330';
    const from = '+13185550123';
    const client = Object.assign(clientBase(), {
      id: 'tt-outreach', twilio_number: outreachNumber, board_label: 'Outreach', sms_disabled: true
    });
    resetState(client);
    const restoreEnv = overrideEnv({ OUTREACH_NUMBER: outreachNumber });
    try {
      const result = await fresh('../../netlify/functions/outreach-sms.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: outreachNumber,
          Body: 'Please text the appointment details.',
          MessageSid: 'SM_OUTREACH_RECORD'
        }).toString()
      });
      const convo = state.convos.get(convoKey(client.id, from));
      const inbound = convo && convo.messages.find(message => message.sid === 'SM_OUTREACH_RECORD');
      return result.statusCode === 200 && result.body === twilio.twiml('') &&
        convo && convo.channel === 'sms' && convo.service === 'Outreach reply' &&
        inbound && inbound.direction === 'in' && inbound.body === 'Please text the appointment details.' &&
        inbound.sid === 'SM_OUTREACH_RECORD' && !!inbound.at &&
        state.emails.length === 1 && state.emails[0].subject === 'Outreach reply from (318) 555-0123' &&
        state.emails[0].text.includes('Please text the appointment details.') &&
        state.sms.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-OUTREACH-SMS-MAIN-ACCOUNT', 'outreach SMS rejects a valid subaccount signature but accepts the main account', async () => {
    const outreachNumber = '+13187688330';
    const client = Object.assign(clientBase(), {
      id: 'tt-outreach', twilio_number: outreachNumber, sms_disabled: true
    });
    resetState(client);
    state.clients.push({ id: 'qa-subaccount', twilio_subaccount_sid: TWILIO_SUB_SID });
    const restoreEnv = overrideEnv({
      OUTREACH_NUMBER: outreachNumber,
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const oldFetch = global.fetch;
    const oldVerifier = twilio.verifyTwilioRequest;
    twilio.verifyTwilioRequest = originals.verifyTwilioRequest;
    global.fetch = async () => twilioApiResponse({
      owner_account_sid: TWILIO_MAIN_SID,
      status: 'active',
      auth_token: 'subaccount-token'
    });
    twilio._resetSubaccountTokenCache();
    try {
      const params = {
        From: '+13185550123',
        To: outreachNumber,
        Body: 'Please call me back.',
        MessageSid: 'SM_OUTREACH_ACCOUNT'
      };
      const handler = fresh('../../netlify/functions/outreach-sms.js').handler;
      const subaccount = await handler(twilioEvent(
        Object.assign({ AccountSid: TWILIO_SUB_SID }, params),
        'subaccount-token',
        'outreach-sms'
      ));
      const main = await handler(twilioEvent(
        Object.assign({ AccountSid: TWILIO_MAIN_SID }, params),
        'main-account-token',
        'outreach-sms'
      ));
      return subaccount.statusCode === 403 && subaccount.body === 'forbidden' &&
        main.statusCode === 200 && main.body === twilio.twiml('') &&
        state.emails.length === 1;
    } finally {
      global.fetch = oldFetch;
      twilio.verifyTwilioRequest = oldVerifier;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-SMS-STATUS-SUBACCOUNT', 'SMS status accepts valid main-account and known tenant-subaccount signatures', async () => {
    const client = Object.assign(clientBase(), { id: 'tt-support' });
    resetState(client);
    state.clients.push({ id: 'qa-subaccount', twilio_subaccount_sid: TWILIO_SUB_SID });
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const oldFetch = global.fetch;
    const oldVerifier = twilio.verifyTwilioRequest;
    twilio.verifyTwilioRequest = originals.verifyTwilioRequest;
    global.fetch = async () => twilioApiResponse({
      owner_account_sid: TWILIO_MAIN_SID,
      status: 'active',
      auth_token: 'subaccount-token'
    });
    twilio._resetSubaccountTokenCache();
    try {
      const params = {
        To: client.twilio_number,
        MessageSid: 'SM_STATUS_ACCOUNT',
        MessageStatus: 'sent'
      };
      const handler = fresh('../../netlify/functions/sms-status.js').handler;
      const subaccount = await handler(twilioEvent(
        Object.assign({ AccountSid: TWILIO_SUB_SID }, params),
        'subaccount-token',
        'sms-status'
      ));
      const main = await handler(twilioEvent(
        Object.assign({ AccountSid: TWILIO_MAIN_SID }, params),
        'main-account-token',
        'sms-status'
      ));
      return subaccount.statusCode === 200 && subaccount.body === 'ok' &&
        main.statusCode === 200 && main.body === 'ok';
    } finally {
      global.fetch = oldFetch;
      twilio.verifyTwilioRequest = oldVerifier;
      restoreEnv();
      twilio._resetSubaccountTokenCache();
    }
  });

  await test('T-OUTREACH-SMS-DEDUP', 'outreach SMS retry does not append the same MessageSid twice', async () => {
    const outreachNumber = '+13187688330';
    const from = '+13185550123';
    const client = Object.assign(clientBase(), { id: 'tt-outreach', twilio_number: outreachNumber });
    resetState(client);
    const restoreEnv = overrideEnv({ OUTREACH_NUMBER: outreachNumber });
    try {
      const handler = fresh('../../netlify/functions/outreach-sms.js').handler;
      const event = {
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: outreachNumber,
          Body: 'Can you call me back?',
          MessageSid: 'SM_OUTREACH_DUPLICATE'
        }).toString()
      };
      await handler(event);
      await handler(event);
      const convo = state.convos.get(convoKey(client.id, from));
      return convo.messages.filter(message => message.sid === 'SM_OUTREACH_DUPLICATE').length === 1;
    } finally {
      restoreEnv();
    }
  });

  await test('T-OUTREACH-SMS-NO-CLIENT', 'outreach SMS still emails when no client is configured', async () => {
    const outreachNumber = '+13187688330';
    const from = '+13185550123';
    resetState(Object.assign(clientBase(), { twilio_number: '+13185550111' }));
    const restoreEnv = overrideEnv({ OUTREACH_NUMBER: outreachNumber });
    try {
      const result = await fresh('../../netlify/functions/outreach-sms.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: outreachNumber,
          Body: 'I am returning your call.',
          MessageSid: 'SM_OUTREACH_NO_CLIENT'
        }).toString()
      });
      return result.statusCode === 200 && state.saves === 0 &&
        state.emails.length === 1 && state.emails[0].text.includes('I am returning your call.') &&
        state.sms.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-OUTREACH-VOICE-RECORD', 'outreach calls are saved as voice-only and keep the Dial TwiML', async () => {
    const outreachNumber = '+13187688330';
    const ownerPhone = '+13373290173';
    const from = '+13185550123';
    const client = Object.assign(clientBase(), { id: 'tt-outreach', twilio_number: outreachNumber });
    resetState(client);
    const restoreEnv = overrideEnv({ OWNER_PHONE: ownerPhone, OUTREACH_NUMBER: outreachNumber });
    try {
      const result = await fresh('../../netlify/functions/outreach-voice.js').handler({
        body: new URLSearchParams({ From: from, To: outreachNumber, CallSid: 'CA_OUTREACH_RECORD' }).toString()
      });
      const convo = state.convos.get(convoKey(client.id, from));
      const inbound = convo && convo.messages.find(message => message.call_sid === 'CA_OUTREACH_RECORD');
      return result.statusCode === 200 &&
        result.headers['Content-Type'] === 'text/xml' &&
        result.body === twilio.twiml(`<Dial><Number>${ownerPhone}</Number></Dial>`) &&
        convo && convo.channel === 'voice' && convo.service === 'Outreach reply' &&
        inbound && inbound.direction === 'in' && inbound.body === '[call — forwarded to your cell]' &&
        inbound.voice_only === true && !!inbound.at;
    } finally {
      restoreEnv();
    }
  });

  await test('T-OUTREACH-VOICE-OWNER', 'outreach owner calling their own line is not recorded', async () => {
    const outreachNumber = '+13187688330';
    const ownerPhone = '+13373290173';
    const client = Object.assign(clientBase(), { id: 'tt-outreach', twilio_number: outreachNumber });
    resetState(client);
    const restoreEnv = overrideEnv({ OWNER_PHONE: ownerPhone, OUTREACH_NUMBER: outreachNumber });
    try {
      const result = await fresh('../../netlify/functions/outreach-voice.js').handler({
        body: new URLSearchParams({
          From: '+1 (337) 329-0173',
          To: outreachNumber,
          CallSid: 'CA_OUTREACH_OWNER'
        }).toString()
      });
      return result.statusCode === 200 && result.body ===
        twilio.twiml(`<Dial><Number>${ownerPhone}</Number></Dial>`) &&
        state.saves === 0 && state.convos.size === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-OUTREACH-STORE-FAILURE', 'store failures do not block outreach SMS forwards or voice TwiML', async () => {
    const outreachNumber = '+13187688330';
    const ownerPhone = '+13373290173';
    const from = '+13185550123';
    const client = Object.assign(clientBase(), { id: 'tt-outreach', twilio_number: outreachNumber });
    resetState(client);
    const restoreEnv = overrideEnv({ OWNER_PHONE: ownerPhone, OUTREACH_NUMBER: outreachNumber });
    const originalLookup = store.getClientByNumber;
    store.getClientByNumber = async () => { throw new Error('store unavailable'); };
    try {
      const smsResult = await fresh('../../netlify/functions/outreach-sms.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: from,
          To: outreachNumber,
          Body: 'Still trying to reach you.',
          MessageSid: 'SM_OUTREACH_STORE_FAILURE'
        }).toString()
      });
      const voiceResult = await fresh('../../netlify/functions/outreach-voice.js').handler({
        body: new URLSearchParams({
          From: from,
          To: outreachNumber,
          CallSid: 'CA_OUTREACH_STORE_FAILURE'
        }).toString()
      });
      return smsResult.statusCode === 200 && smsResult.body === twilio.twiml('') &&
        state.emails.length === 1 && state.sms.length === 0 &&
        voiceResult.statusCode === 200 && voiceResult.body ===
          twilio.twiml(`<Dial><Number>${ownerPhone}</Number></Dial>`);
    } finally {
      store.getClientByNumber = originalLookup;
      restoreEnv();
    }
  });

  await test('T-PUBLIC-STATS-OUTREACH-INTERNAL', 'outreach client is excluded from public customer totals', async () => {
    resetState();
    const originalListClients = store.listClients;
    const originalListConvos = store.listConvos;
    store.listClients = async () => [{ id: 'tt-outreach', status: 'active' }];
    store.listConvos = async () => [];
    try {
      const result = await fresh('../../netlify/functions/public-stats.js').handler({});
      return result.statusCode === 200 && JSON.parse(result.body).customers === 0;
    } finally {
      store.listClients = originalListClients;
      store.listConvos = originalListConvos;
    }
  });

  await test('T-TWILIO-SMS-BOARD-SHORT', 'qualified-lead owner SMS uses the short board link', async () => {
    resetState();
    const oldThink = brain.think;
    brain.think = async () => ({
      reply: 'Thanks, the team will call you back.',
      name: 'Dana Price',
      service: 'Water heater repair',
      urgency: 'routine',
      address: '300 Oak Street',
      summary: 'Water heater needs repair.',
      qualified: true,
      handoff: false,
      status: 'active'
    });
    try {
      const result = await fresh('../../netlify/functions/twilio-sms.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: '+13185550123',
          To: state.client.twilio_number,
          Body: 'My water heater needs repair.',
          MessageSid: 'SM_BOARD_SHORT',
          NumMedia: '0'
        }).toString()
      });
      const ownerSms = state.ownerAlerts[0] && state.ownerAlerts[0].body;
      return result.statusCode === 200 &&
        ownerSms.includes('tradetoolsmith.com/b/') &&
        !ownerSms.includes('board.html');
    } finally {
      brain.think = oldThink;
    }
  });

  await test('T-ALERTS-EMAIL-BOARD', 'owner alert emails use the full short board URL', async () => {
    resetState();
    state.mailEnabled = true;
    state.client.owner_phone = '';
    const alertModule = fresh('../../netlify/lib/alerts.js');
    try {
      await alertModule.alertInterrupted(state.client, state.client.twilio_number, '+13185550123', 'Need a callback', 'CA_ALERT_EMAIL');
    } finally {
      alertModule.sendOwnerAlert = alerts.sendOwnerAlert;
    }
    const email = state.emails[0];
    return !!email &&
      email.text.endsWith(links.boardShortUrl(state.client)) &&
      email.text.includes('https://tradetoolsmith.com/b/') &&
      !email.text.includes('board.html');
  });

  await test('T-ALERT-AI-CALL-GSM', 'AI-call SMS alerts are ASCII and bounded for typical and maximum fields', () => {
    const typical = alerts.aiCallAlertSms({
      urgency: 'routine',
      name: 'Dana Price',
      job: 'water heater replacement',
      address: '200 Pine St',
      callback: '+13379182074',
      callbackTime: 'Afternoon',
      preferredServiceTime: 'Tomorrow morning',
      board: 'tradetoolsmith.com/b/trade-2d2mxz'
    });
    const maximum = alerts.aiCallAlertSms({
      urgency: 'emergency',
      name: 'N'.repeat(50),
      job: 'J'.repeat(90),
      address: 'A'.repeat(70),
      callback: '+13379182074',
      callbackTime: 'T'.repeat(40),
      preferredServiceTime: 'P'.repeat(40),
      board: 'tradetoolsmith.com/b/trade-2d2mxz'
    });
    return twilio.toGsm('José Núñez — leak') === 'Jose Nunez - leak' &&
      twilio.toGsm('—–‘’“”…\u00a0•') === `--''""... ` &&
      /^[\x20-\x7E\n]*$/.test(typical) && /^[\x20-\x7E\n]*$/.test(maximum) &&
      typical.length <= 160 && maximum.length <= 160 &&
      typical.includes('water heater replacement') &&
      typical.includes('Svc Tomorrow morning') &&
      typical.includes('Cb Afternoon') &&
      maximum.includes(`${'N'.repeat(21)}...`) &&
      maximum.includes(`${'J'.repeat(45)}...`) &&
      maximum.startsWith('EMERGENCY handled: ') &&
      maximum.includes('Call (337) 918-2074') &&
      maximum.includes('tradetoolsmith.com/b/trade-2d2mxz') &&
      // Unified pretty builders: GSM-clean, one segment, action last.
      [alerts.missedCallAlertSms({ caller: '+13185550142', shop: 'Bayou Plumbing', textBack: false, board: 'https://tradetoolsmith.com/b/bayou-abc123' }),
       alerts.missedCallTextBack('Bayou Plumbing'),
       alerts.warmText('Maria Gonzalez', 'Bayou Plumbing'),
       alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', 'Burst pipe flooding kitchen', 1),
       alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', 'Burst pipe flooding kitchen', 2),
       alerts.followupSms('Maria Gonzalez', 'Bayou Plumbing', '', 3),
       alerts.reviewText('Maria Gonzalez', 'Bayou Plumbing', 'https://g.page/r/example/review'),
       alerts.formTextBack('Maria', 'Burst pipe flooding kitchen'),
       alerts.needsYouSms({ who: 'Maria Gonzalez', detail: 'Jump in personally', phone: '+13185550142', board: 'https://tradetoolsmith.com/b/bayou-abc123' })
      ].every(t => t.length <= 160 && /^[\x20-\x7E\n]*$/.test(t)) &&
      alerts.leadAlertEmail({ shop: 'Bayou Plumbing', heading: 'New lead', name: 'Maria <b>', job: 'Burst pipe', urgency: 'urgent', phone: '+13185550142', address: '123 Main St', board: 'https://tradetoolsmith.com/b/bayou-abc123', recordingUrl: 'https://example.com/r.mp3', transcript: 'Caller: help' }).html.includes('Hear recording') &&
      !alerts.leadAlertEmail({ name: 'Maria <script>', urgency: 'urgent' }).html.includes('<script>');
  });

  await test('T-ALERT-AI-CALL-OPTIONAL-FIELDS', 'AI-call SMS omits absent preferences and keeps distinct labels', () => {
    const base = {
      urgency: 'routine',
      name: 'Sam',
      job: 'No hot water',
      address: '8 Main St',
      callback: '+13185550123',
      board: 'tradetoolsmith.com/b/demo'
    };
    const neither = alerts.aiCallAlertSms(base);
    const callback = alerts.aiCallAlertSms(Object.assign({}, base, { callbackTime: 'After 5 PM' }));
    const service = alerts.aiCallAlertSms(Object.assign({}, base, { preferredServiceTime: 'Tomorrow AM' }));
    const both = alerts.aiCallAlertSms(Object.assign({}, base, {
      callbackTime: 'After 5 PM', preferredServiceTime: 'Tomorrow AM'
    }));
    return !neither.includes('Cb ') && !neither.includes('Svc ') &&
      callback.includes('Cb After 5 PM') && !callback.includes('Svc ') &&
      service.includes('Svc Tomorrow AM') && !service.includes('Cb ') &&
      both.includes('Svc Tomorrow AM') && both.includes('Cb After 5 PM') &&
      both.indexOf('Svc ') < both.indexOf('Cb ') &&
      neither.length <= 160 && both.length <= 160;
  });

  await test('T-OWNER-ALERT-CENTRAL-FROM', 'owner alerts use the central number when configured and the client number otherwise', async () => {
    resetState(Object.assign(clientBase(), { sms_disabled: true }));
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: 'AC_TEST',
      TWILIO_AUTH_TOKEN: 'twilio-test-token',
      OWNER_ALERT_FROM_NUMBER: '+13375550124'
    });
    const oldTwilioSendSms = twilio.sendSms;
    const metrics = require('../../netlify/lib/metrics');
    const oldSmsSent = metrics.smsSent;
    twilio.sendSms = originals.sendSms;
    metrics.smsSent = async () => {};
    const alertModule = fresh('../../netlify/lib/alerts.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      const sid = `SM_ALERT_${requests.length}`;
      return {
        ok: true,
        status: 201,
        clone: () => ({ json: async () => ({ sid }) }),
        text: async () => ''
      };
    };
    try {
      await alertModule.sendOwnerAlert(state.client, 'Owner — call “soon”…', { kind: 'ai-call' });
      const centralForm = new URLSearchParams(requests[0].options.body);
      const centralPending = state.kv.get('alert-pending/SM_ALERT_1');
      resetState(Object.assign(clientBase(), { sms_disabled: false }));
      process.env.OWNER_ALERT_FROM_NUMBER = '';
      await alertModule.sendOwnerAlert(state.client, 'Fallback alert', { kind: 'ai-call' });
      const fallbackForm = new URLSearchParams(requests[1].options.body);
      const fallbackPending = state.kv.get('alert-pending/SM_ALERT_2');
      return requests.length === 2 &&
        centralForm.get('From') === '+13375550124' &&
        centralForm.get('Body') === 'Owner - call "soon"...' &&
        centralPending.twilio_number === '+13375550124' &&
        fallbackForm.get('From') === state.client.twilio_number &&
        fallbackPending.twilio_number === state.client.twilio_number;
    } finally {
      global.fetch = oldFetch;
      twilio.sendSms = oldTwilioSendSms;
      metrics.smsSent = oldSmsSent;
      delete require.cache[require.resolve('../../netlify/lib/alerts.js')];
      require('../../netlify/lib/alerts.js').sendOwnerAlert = alerts.sendOwnerAlert;
      restoreEnv();
    }
  });

  await test('T-PROVISION-HAPPY-PATH', 'contractor provisioning creates a subaccount, searches, and buys a configured local number', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token',
      SUBACCOUNT_DAILY_USAGE_ALERT_USD: '7.5'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const callbacks = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url) === `https://api.twilio.com/2010-04-01/Accounts.json?FriendlyName=tt-qa-contractor&Status=active`) {
        return twilioApiResponse({ accounts: [] });
      }
      if (String(url) === 'https://api.twilio.com/2010-04-01/Accounts.json') {
        return twilioApiResponse({ sid: TWILIO_SUB_SID });
      }
      if (String(url).includes('/Usage/Triggers.json')) {
        return options.method === 'POST'
          ? twilioApiResponse({ sid: 'UT_NEW' })
          : twilioApiResponse({ usage_triggers: [] });
      }
      if (String(url).includes('/AvailablePhoneNumbers/')) {
        return twilioApiResponse({ available_phone_numbers: [{ phone_number: '+13185550123' }] });
      }
      return twilioApiResponse({ sid: 'PN' + '5'.repeat(32), phone_number: '+13185550123' });
    };
    try {
      const result = await provision.provisionContractor({
        clientId: 'qa-contractor',
        areaCode: '318',
        onSubaccount: async sid => callbacks.push(sid)
      }, {
        voiceUrl: 'https://test.example/voice',
        smsUrl: 'https://test.example/sms',
        voiceFallbackUrl: 'https://test.example/fallback'
      });
      const createForm = new URLSearchParams(requests[1].options.body);
      const triggerForm = new URLSearchParams(requests[3].options.body);
      const buyForm = new URLSearchParams(requests[5].options.body);
      const expectedAuth = `Basic ${Buffer.from(`${TWILIO_MAIN_SID}:main-account-token`).toString('base64')}`;
      return JSON.stringify(result) === JSON.stringify({
        subaccountSid: TWILIO_SUB_SID,
        numberSid: 'PN' + '5'.repeat(32),
        number: '+13185550123'
      }) &&
        callbacks.length === 1 && callbacks[0] === TWILIO_SUB_SID &&
        requests.length === 6 &&
        requests[0].url === 'https://api.twilio.com/2010-04-01/Accounts.json?FriendlyName=tt-qa-contractor&Status=active' &&
        requests[0].options.method === 'GET' &&
        requests[1].url === 'https://api.twilio.com/2010-04-01/Accounts.json' &&
        requests[1].options.method === 'POST' && createForm.get('FriendlyName') === 'tt-qa-contractor' &&
        requests[2].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/Usage/Triggers.json` &&
        requests[2].options.method === 'GET' &&
        requests[3].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/Usage/Triggers.json` &&
        requests[3].options.method === 'POST' &&
        triggerForm.get('UsageCategory') === 'totalprice' &&
        triggerForm.get('TriggerBy') === 'price' &&
        triggerForm.get('TriggerValue') === '7.5' &&
        triggerForm.get('Recurring') === 'daily' &&
        triggerForm.get('CallbackUrl') === 'https://tradetoolsmith.com/.netlify/functions/usage-alert' &&
        triggerForm.get('CallbackMethod') === 'POST' &&
        requests[4].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/AvailablePhoneNumbers/US/Local.json?AreaCode=318&VoiceEnabled=true&PageSize=5` &&
        requests[5].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers.json` &&
        buyForm.get('PhoneNumber') === '+13185550123' &&
        buyForm.get('VoiceUrl') === 'https://test.example/voice' && buyForm.get('VoiceMethod') === 'POST' &&
        buyForm.get('SmsUrl') === 'https://test.example/sms' && buyForm.get('SmsMethod') === 'POST' &&
        buyForm.get('VoiceFallbackUrl') === 'https://test.example/fallback' &&
        buyForm.get('VoiceFallbackMethod') === 'POST' &&
        buyForm.get('FriendlyName') === 'tt-qa-contractor' &&
        requests.every(request => request.options.headers.Authorization === expectedAuth);
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-USAGE-ALERT-SIGNATURES', 'usage alert rejects unsigned callbacks and emails main and subaccount context for signed callbacks', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token',
      OWNER_EMAIL: 'owner@example.com'
    });
    const oldVerifier = twilio.verifyTwilioRequest;
    const oldFetch = global.fetch;
    const requests = [];
    twilio.verifyTwilioRequest = originals.verifyTwilioRequest;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return twilioApiResponse({
        owner_account_sid: TWILIO_MAIN_SID,
        status: 'active',
        auth_token: 'subaccount-token'
      });
    };
    try {
      resetState();
      const handler = fresh('../../netlify/functions/usage-alert.js').handler;
      const unsigned = await handler({
        body: new URLSearchParams({ AccountSid: TWILIO_MAIN_SID, CurrentUsage: '1.25' }).toString()
      });
      const main = await handler(twilioEvent({
        AccountSid: TWILIO_MAIN_SID,
        CurrentValue: '1.75',
        CurrentUsage: '1.25'
      }, 'main-account-token', 'usage-alert'));
      const mainEmail = clone(state.emails[0]);
      const subClient = Object.assign(clientBase(), {
        id: 'qa-sub',
        business_name: 'QA Sub Plumbing',
        twilio_subaccount_sid: TWILIO_SUB_SID
      });
      resetState(subClient);
      const subaccount = await handler(twilioEvent({
        AccountSid: TWILIO_SUB_SID,
        CurrentValue: '3.00',
        CurrentUsage: '2.50'
      }, 'subaccount-token', 'usage-alert'));
      return unsigned.statusCode === 403 &&
        main.statusCode === 200 && subaccount.statusCode === 200 &&
        mainEmail.subject.includes('main account') &&
        mainEmail.text.includes('main account') &&
        mainEmail.text.includes('Current usage: 1.75') &&
        state.emails.length === 1 &&
        state.emails[0].subject.includes('qa-sub (QA Sub Plumbing)') &&
        state.emails[0].text.includes('qa-sub (QA Sub Plumbing)') &&
        state.emails[0].text.includes('Current usage: 3.00') &&
        requests.length === 1 &&
        requests[0].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}.json` &&
        requests[0].options.headers.Authorization === `Basic ${Buffer.from(`${TWILIO_MAIN_SID}:main-account-token`).toString('base64')}`;
    } finally {
      twilio.verifyTwilioRequest = oldVerifier;
      twilio._resetSubaccountTokenCache();
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-USAGE-TRIGGER-FAILURE', 'a failed daily usage trigger prevents number provisioning', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).includes('/Accounts.json?FriendlyName=')) return twilioApiResponse({ accounts: [] });
      if (String(url) === 'https://api.twilio.com/2010-04-01/Accounts.json') {
        return twilioApiResponse({ sid: TWILIO_SUB_SID });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return options.method === 'POST'
          ? twilioApiResponse('trigger service unavailable', 503)
          : twilioApiResponse({ usage_triggers: [] });
      }
      throw new Error('number provisioning must not continue');
    };
    try {
      let message = '';
      try {
        await provision.provisionContractor({ clientId: 'qa-trigger-failure', areaCode: '318' });
      } catch (error) {
        message = error.message;
      }
      return message.startsWith('Twilio request failed (503):') &&
        requests.some(request => request.url.endsWith('/Usage/Triggers.json') && request.options.method === 'POST') &&
        !requests.some(request => request.url.includes('/AvailablePhoneNumbers/'));
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-FALLBACK-DEFAULT', 'reused-number repair uses the configured voice fallback URL by default', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token',
      TWILIO_VOICE_FALLBACK_URL: ''
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}.json`)) {
        return twilioApiResponse({ owner_account_sid: TWILIO_MAIN_SID, status: 'active' });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      return twilioApiResponse({});
    };
    try {
      await provision.provisionContractor({
        clientId: 'qa-default-fallback',
        areaCode: '318',
        existing: {
          twilio_subaccount_sid: TWILIO_SUB_SID,
          twilio_number_sid: 'PN_DEFAULT',
          twilio_number: '+13185550133'
        }
      });
      const form = new URLSearchParams(requests[2].options.body);
      return requests[2].url.endsWith('/IncomingPhoneNumbers/PN_DEFAULT.json') &&
        form.get('VoiceFallbackUrl') === 'https://tt-fallback-1421-prod.twil.io/voice-fallback?voice_only=1' &&
        form.get('VoiceFallbackMethod') === 'POST';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-RETELL-SPEND-PAGINATION', 'Retell spend paginates, converts cents, groups clients, and stops at the first older call', async () => {
    const sinceMs = Date.now();
    const requests = [];
    const pages = [
      {
        items: [
          { start_timestamp: sinceMs + 2000, call_cost: { combined_cost: 13.6 }, metadata: { client_id: 'qa-a' } },
          { start_timestamp: sinceMs + 1000, call_cost: { combined_cost: 6.4 }, metadata: { client_id: 'qa-b' } }
        ],
        has_more: true,
        pagination_key: 'page-two'
      },
      {
        items: [
          { start_timestamp: sinceMs - 1, call_cost: { combined_cost: 500 }, metadata: { client_id: 'old' } },
          { start_timestamp: sinceMs + 500, call_cost: { combined_cost: 900 }, metadata: { client_id: 'out-of-order' } }
        ],
        has_more: true,
        pagination_key: 'page-three'
      }
    ];
    const result = await spendSince(sinceMs, {
      env: { RETELL_API_KEY: 'retell-test-key' },
      fetchImpl: async (url, options) => {
        requests.push({ url: String(url), options, payload: JSON.parse(options.body) });
        return twilioApiResponse(pages[requests.length - 1]);
      }
    });
    return requests.length === 2 &&
      requests.every(request => request.url === 'https://api.retellai.com/v3/list-calls' && request.options.method === 'POST') &&
      requests[0].payload.sort_order === 'descending' && requests[0].payload.limit === 100 &&
      !Object.prototype.hasOwnProperty.call(requests[0].payload, 'filter_criteria') &&
      requests[1].payload.pagination_key === 'page-two' &&
      result.totalCents === 20 && result.totalUsd === 0.2 &&
      result.byClientCents['qa-a'] === 13.6 && result.byClientCents['qa-b'] === 6.4 &&
      result.byClientUsd['qa-a'] === 0.136 && result.byClientUsd['qa-b'] === 0.064;
  });

  await test('T-RETELL-SPEND-WINDOW', 'Retell spend excludes calls at or after untilMs while retaining the sinceMs boundary', async () => {
    let requests = 0;
    const result = await spendSince(1000, {
      untilMs: 2000,
      env: { RETELL_API_KEY: 'retell-test-key' },
      fetchImpl: async () => {
        requests++;
        return twilioApiResponse({
          items: [
            { start_timestamp: 2500, call_cost: { combined_cost: 100 } },
            { start_timestamp: 2000, call_cost: { combined_cost: 100 } },
            { start_timestamp: 1500, call_cost: { combined_cost: 2 }, metadata: { client_id: 'in-window' } },
            { start_timestamp: 1000, call_cost: { combined_cost: 3 }, metadata: { client_id: 'boundary' } },
            { start_timestamp: 999, call_cost: { combined_cost: 100 }, metadata: { client_id: 'old' } }
          ],
          has_more: false
        });
      }
    });
    return requests === 1 && result.totalCents === 5 &&
      result.byClientCents['in-window'] === 2 && result.byClientCents.boundary === 3 &&
      !Object.prototype.hasOwnProperty.call(result.byClientCents, 'old');
  });

  await test('T-RETELL-SPEND-PAGE-CAP', 'Retell spend collection stops after twenty pages', async () => {
    let requests = 0;
    const result = await spendSince(1000, {
      env: { RETELL_API_KEY: 'retell-test-key' },
      fetchImpl: async (_url, options) => {
        requests++;
        const payload = JSON.parse(options.body);
        return twilioApiResponse({
          items: [{ start_timestamp: 1000, call_cost: { combined_cost: 1 }, metadata: { client_id: 'qa' } }],
          has_more: true,
          pagination_key: `page-${requests + (payload.pagination_key ? 1 : 0)}`
        });
      }
    });
    return requests === 20 && result.totalCents === 20;
  });

  await test('T-OPS-WATCHDOG-P0-FAILURES', 'watchdog records provisioning, persistence, notification and transfer failures', async () => {
    resetState();
    freshCronHeartbeats();
    const today = new Date().toISOString().slice(0, 10);
    state.kv.set('metrics/' + today, {
      provisioning_failures: 1,
      lead_persistence_failures: 2,
      notification_failures: 3,
      transfer_failures: 1
    });
    const oldMailEnabled = mail.enabled;
    mail.enabled = () => false;
    try {
      const result = await fresh('../../netlify/functions/ops-watchdog.js').handler();
      const alerts = state.kv.get('alerts/' + today) || [];
      return result.statusCode === 200 &&
        JSON.parse(result.body).alerts === 4 &&
        alerts.some(item => item.message.includes('provisioning failure')) &&
        alerts.some(item => item.message.includes('lead persistence failure')) &&
        alerts.some(item => item.message.includes('owner notification failure')) &&
        alerts.some(item => item.message.includes('emergency transfer failure'));
    } finally {
      mail.enabled = oldMailEnabled;
    }
  });

  await test('T-OPS-MONITOR-P0-FAILURES', 'monitor exposes provisioning, persistence, notification and transfer counts', async () => {
    resetState();
    const today = new Date().toISOString().slice(0, 10);
    state.kv.set('metrics/' + today, {
      provisioning_failures: 1,
      lead_persistence_failures: 2,
      notification_failures: 3,
      transfer_failures: 4
    });
    const savedMonitorToken = process.env.MONITOR_TOKEN;
    process.env.MONITOR_TOKEN = 'test-monitor-token';
    let response;
    try {
      response = await fresh('../../netlify/functions/monitor.js').handler(
        { headers: { 'x-monitor-token': 'test-monitor-token' }, queryStringParameters: {} });
    } finally {
      if (savedMonitorToken === undefined) delete process.env.MONITOR_TOKEN;
      else process.env.MONITOR_TOKEN = savedMonitorToken;
    }
    return response.statusCode === 200 &&
      response.body.includes('provision fail') &&
      response.body.includes('lead save fail') &&
      response.body.includes('notify fail') &&
      response.body.includes('transfer fail') &&
      response.body.includes('<td>1</td><td>2</td><td>3</td><td>4</td>');
  });

  await test('T-OPS-WATCHDOG-RETELL-SPEND', 'watchdog emails an over-threshold Retell daily total once per UTC day', async () => {
    resetState();
    freshCronHeartbeats();
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-test-key',
      RETELL_DAILY_ALERT_USD: '10',
      OWNER_EMAIL: 'jacob@tradetoolsmith.com',
      OWNER_ALERT_EMAIL: 'ops-owner@example.com'
    });
    const oldFetch = global.fetch;
    const requests = [];
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return twilioApiResponse({
        items: [{
          start_timestamp: Date.now(),
          call_cost: { combined_cost: 1250 },
          metadata: { client_id: 'qa-contractor' }
        }],
        has_more: false
      });
    };
    try {
      const handler = fresh('../../netlify/functions/ops-watchdog.js').handler;
      const first = await handler();
      const second = await handler();
      const today = new Date().toISOString().slice(0, 10);
      const email = state.emails[0];
      return first.statusCode === 200 && second.statusCode === 200 &&
        requests.length === 4 && state.emails.length === 1 &&
        email.to === 'jacob@tradetoolsmith.com' &&
        email.subject.includes('$12.50') &&
        email.text.includes(`Retell spend for UTC day ${today}: $12.50`) &&
        email.text.includes('qa-contractor: $12.50') &&
        state.kv.has(`retell-spend-alert/${today}`);
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-OPS-WATCHDOG-RETELL-SPEND-RECIPIENT-FALLBACK', 'Retell spend email falls back to the watchdog owner when OWNER_EMAIL is unset', async () => {
    resetState();
    freshCronHeartbeats();
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-test-key',
      RETELL_DAILY_ALERT_USD: '10',
      OWNER_EMAIL: undefined,
      OWNER_ALERT_EMAIL: 'ops-owner@example.com'
    });
    const oldFetch = global.fetch;
    let requests = 0;
    global.fetch = async () => {
      requests++;
      return twilioApiResponse({
        items: [{
          start_timestamp: Date.now(),
          call_cost: { combined_cost: 1250 },
          metadata: { client_id: 'qa-contractor' }
        }],
        has_more: false
      });
    };
    try {
      const response = await fresh('../../netlify/functions/ops-watchdog.js').handler();
      return response.statusCode === 200 && requests === 2 &&
        state.emails.length === 1 && state.emails[0].to === 'ops-owner@example.com';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-OPS-WATCHDOG-RETELL-YESTERDAY', 'watchdog reports over-threshold spend for the completed UTC day once', async () => {
    resetState();
    freshCronHeartbeats();
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-test-key',
      RETELL_DAILY_ALERT_USD: '10',
      OWNER_EMAIL: 'owner@example.com'
    });
    const today = new Date().toISOString().slice(0, 10);
    const todayStartMs = Date.parse(`${today}T00:00:00.000Z`);
    const yesterday = new Date(todayStartMs - 86400000).toISOString().slice(0, 10);
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return twilioApiResponse({
        items: [{
          start_timestamp: todayStartMs - 3600000,
          call_cost: { combined_cost: 1200 },
          metadata: { client_id: 'qa-yesterday' }
        }],
        has_more: false
      });
    };
    try {
      const handler = fresh('../../netlify/functions/ops-watchdog.js').handler;
      const first = await handler();
      const second = await handler();
      return first.statusCode === 200 && second.statusCode === 200 &&
        requests.length === 4 && state.emails.length === 1 &&
        state.emails[0].text.includes(`Retell spend for UTC day ${yesterday}: $12.00`) &&
        state.emails[0].text.includes('qa-yesterday: $12.00') &&
        state.kv.has(`retell-spend-alert/${yesterday}`) &&
        !state.kv.has(`retell-spend-alert/${today}`);
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-OPS-WATCHDOG-RETELL-ERROR', 'Retell spend failures are logged without failing the watchdog', async () => {
    resetState();
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-test-key' });
    const oldFetch = global.fetch;
    global.fetch = async () => { throw new Error('mock Retell outage'); };
    try {
      const response = await fresh('../../netlify/functions/ops-watchdog.js').handler();
      return response.statusCode === 200;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-RESERVED-IDS', 'contractor provisioning rejects client IDs that collide with store keys', async () => {
    const provision = fresh('../../netlify/lib/provision.js');
    const oldFetch = global.fetch;
    let fetches = 0;
    global.fetch = async () => { fetches++; throw new Error('unexpected Twilio request'); };
    try {
      const errors = [];
      for (const clientId of ['ids', 'index']) {
        try {
          await provision.provisionContractor({ clientId, areaCode: '318' });
        } catch (error) {
          errors.push(error.message);
        }
      }
      return errors.length === 2 && errors.every(message => message === 'invalid client id') && fetches === 0;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-PROVISION-ORPHAN-SUBACCOUNT', 'contractor provisioning reuses an active owned subaccount found by friendly name', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const callbacks = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).includes('/Accounts.json?FriendlyName=')) {
        return twilioApiResponse({
          accounts: [{
            sid: TWILIO_SUB_SID,
            status: 'active',
            owner_account_sid: TWILIO_MAIN_SID
          }]
        });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      if (String(url).endsWith('/IncomingPhoneNumbers.json?PageSize=1')) {
        return twilioApiResponse({
          incoming_phone_numbers: [{ sid: 'PN_ORPHAN', phone_number: '+13185550131' }]
        });
      }
      return twilioApiResponse({});
    };
    try {
      const result = await provision.provisionContractor({
        clientId: 'qa-orphan',
        areaCode: '318',
        onSubaccount: async sid => callbacks.push(sid)
      });
      return result.subaccountSid === TWILIO_SUB_SID &&
        result.numberSid === 'PN_ORPHAN' &&
        result.number === '+13185550131' &&
        callbacks.length === 1 && callbacks[0] === TWILIO_SUB_SID &&
        requests[0].url === 'https://api.twilio.com/2010-04-01/Accounts.json?FriendlyName=tt-qa-orphan&Status=active' &&
        requests[0].options.method === 'GET' &&
        !requests.some(request => request.url === 'https://api.twilio.com/2010-04-01/Accounts.json' && request.options.method === 'POST') &&
        !requests.some(request => request.url.endsWith('/IncomingPhoneNumbers.json') && request.options.method === 'POST');
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-REUSE', 'contractor provisioning reuses an active subaccount and existing number', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}.json`)) {
        return twilioApiResponse({ owner_account_sid: TWILIO_MAIN_SID, status: 'active' });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      return twilioApiResponse({});
    };
    try {
      const result = await provision.provisionContractor({
        clientId: 'qa-contractor',
        areaCode: '318',
        existing: {
          twilio_subaccount_sid: TWILIO_SUB_SID,
          twilio_number_sid: 'PN_EXISTING',
          twilio_number: '+13185550124'
        }
      }, {
        voiceUrl: 'https://test.example/voice',
        smsUrl: 'https://test.example/sms',
        voiceFallbackUrl: 'https://test.example/fallback'
      });
      const updateForm = new URLSearchParams(requests[2].options.body);
      return result.subaccountSid === TWILIO_SUB_SID &&
        result.numberSid === 'PN_EXISTING' && result.number === '+13185550124' &&
        requests.length === 3 &&
        requests[0].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}.json` &&
        requests[1].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/Usage/Triggers.json` &&
        requests[1].options.method === 'GET' &&
        requests[2].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers/PN_EXISTING.json` &&
        requests[2].options.method === 'POST' &&
        !requests.some(request => request.url.endsWith('/Usage/Triggers.json') && request.options.method === 'POST') &&
        updateForm.get('VoiceUrl') === 'https://test.example/voice' &&
        updateForm.get('VoiceMethod') === 'POST' &&
        updateForm.get('SmsUrl') === 'https://test.example/sms' &&
        updateForm.get('SmsMethod') === 'POST' &&
        updateForm.get('VoiceFallbackUrl') === 'https://test.example/fallback' &&
        updateForm.get('VoiceFallbackMethod') === 'POST';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-REUSE-OWNED-NUMBER', 'contractor provisioning reuses a number already owned by an existing subaccount', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}.json`)) {
        return twilioApiResponse({ owner_account_sid: TWILIO_MAIN_SID, status: 'active' });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers.json?PageSize=1`)) {
        return twilioApiResponse({
          incoming_phone_numbers: [{ sid: 'PN_OWNED', phone_number: '+13185550129' }]
        });
      }
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers/PN_OWNED.json`)) {
        return twilioApiResponse({});
      }
      throw new Error('unexpected Twilio request');
    };
    try {
      const result = await provision.provisionContractor({
        clientId: 'qa-contractor',
        areaCode: '318',
        existing: { twilio_subaccount_sid: TWILIO_SUB_SID }
      }, {
        voiceUrl: 'https://test.example/voice',
        smsUrl: 'https://test.example/sms',
        voiceFallbackUrl: 'https://test.example/fallback'
      });
      const updateForm = new URLSearchParams(requests[3].options.body);
      return JSON.stringify(result) === JSON.stringify({
        subaccountSid: TWILIO_SUB_SID,
        numberSid: 'PN_OWNED',
        number: '+13185550129'
      }) &&
        requests.length === 4 &&
        requests[1].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/Usage/Triggers.json` &&
        requests[1].options.method === 'GET' &&
        requests[2].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers.json?PageSize=1` &&
        requests[2].options.method === 'GET' &&
        requests[3].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/IncomingPhoneNumbers/PN_OWNED.json` &&
        requests[3].options.method === 'POST' &&
        updateForm.get('VoiceFallbackUrl') === 'https://test.example/fallback' &&
        updateForm.get('VoiceFallbackMethod') === 'POST' &&
        !requests.some(request =>
          request.url.endsWith('/IncomingPhoneNumbers.json') && request.options.method === 'POST');
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-PROVISION-NEAR-NUMBER', 'contractor provisioning searches near the owner number when the area code has no inventory', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).endsWith(`/Accounts/${TWILIO_SUB_SID}.json`)) {
        return twilioApiResponse({ owner_account_sid: TWILIO_MAIN_SID, status: 'active' });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      if (String(url).endsWith('/IncomingPhoneNumbers.json?PageSize=1')) {
        return twilioApiResponse({ incoming_phone_numbers: [] });
      }
      if (String(url).includes('/AvailablePhoneNumbers/')) {
        return String(url).includes('NearNumber=')
          ? twilioApiResponse({ available_phone_numbers: [{ phone_number: '+13185550132' }] })
          : twilioApiResponse({ available_phone_numbers: [] });
      }
      return twilioApiResponse({ sid: 'PN_NEAR', phone_number: '+13185550132' });
    };
    try {
      const result = await provision.provisionContractor({
        clientId: 'qa-near',
        areaCode: '318',
        nearNumber: '+13185550199',
        existing: { twilio_subaccount_sid: TWILIO_SUB_SID }
      });
      return result.number === '+13185550132' &&
        requests[3].url.endsWith('/AvailablePhoneNumbers/US/Local.json?AreaCode=318&VoiceEnabled=true&PageSize=5') &&
        requests[4].url.endsWith('/AvailablePhoneNumbers/US/Local.json?NearNumber=%2B13185550199&Distance=50&VoiceEnabled=true&PageSize=5') &&
        requests[5].url.endsWith('/IncomingPhoneNumbers.json') &&
        requests[5].options.method === 'POST';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-FALLBACK-VOICE-ONLY', 'fallback suppresses text suggestion and supports the configured alert sender', async () => {
    const fallback = fresh('../../tools/twilio-fallback/functions/voice-fallback.js');
    const oldTwilio = global.Twilio;
    const calls = [];
    global.Twilio = {
      twiml: {
        VoiceResponse: class {
          say(_options, text) { this.greeting = text; }
          hangup() {}
        }
      }
    };
    const invoke = async (event, context) => {
      let result;
      await new Promise((resolve, reject) => {
        fallback.handler(context, event, (error, twiml) => {
          if (error) reject(error);
          else { result = twiml; resolve(); }
        });
      });
      return result.greeting;
    };
    const context = {
      FALLBACK_ALERT_PHONE: '+13185550999',
      FALLBACK_ALERT_FROM: '+13375550124',
      getTwilioClient: () => ({
        messages: {
          create: async message => { calls.push(message); }
        }
      })
    };
    const oldConsoleError = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args);
    try {
      const voiceOnlyGreeting = await invoke({
        From: '+13185550123',
        To: '+13185550111',
        voice_only: '1'
      }, context);
      const defaultGreeting = await invoke({
        From: '+13185550123',
        To: '+13185550111'
      }, Object.assign({}, context, { FALLBACK_ALERT_FROM: '' }));
      await invoke({
        From: '+13185550123',
        To: '+13185550222',
        voice_only: '1'
      }, Object.assign({}, context, { FALLBACK_ALERT_FROM: '' }));
      return voiceOnlyGreeting.includes('brief technical hiccup') &&
        !voiceOnlyGreeting.includes('feel free to text this number') &&
        defaultGreeting.includes('please feel free to text this number as well') &&
        calls.length === 2 &&
        calls[0].from === '+13375550124' &&
        calls[0].body.includes('Line called: +13185550111') &&
        calls[1].from === '+13185550111' &&
        errors.length === 1 &&
        errors[0][0] === 'FALLBACK_ALERT_FROM not set; cannot alert for subaccount number' &&
        errors[0][1] === '+13185550222';
    } finally {
      console.error = oldConsoleError;
      global.Twilio = oldTwilio;
    }
  });

  await test('T-PROVISION-NO-NUMBERS', 'contractor provisioning reports an empty area-code search without a purchase', async () => {
    const restoreEnv = overrideEnv({
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const provision = fresh('../../netlify/lib/provision.js');
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).includes('/Accounts.json?FriendlyName=')) return twilioApiResponse({ accounts: [] });
      if (String(url) === 'https://api.twilio.com/2010-04-01/Accounts.json') {
        return twilioApiResponse({ sid: TWILIO_SUB_SID });
      }
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return options.method === 'POST'
          ? twilioApiResponse({ sid: 'UT_NEW' })
          : twilioApiResponse({ usage_triggers: [] });
      }
      return twilioApiResponse({ available_phone_numbers: [] });
    };
    try {
      let message = '';
      try {
        await provision.provisionContractor({ clientId: 'qa-contractor', areaCode: '318' });
      } catch (error) {
        message = error.message;
      }
      return message === 'no local numbers available in area code 318' &&
        requests.length === 5 &&
        requests[2].url.endsWith('/Usage/Triggers.json') &&
        requests[3].url.endsWith('/Usage/Triggers.json') &&
        !requests.some(request => request.url.endsWith('/IncomingPhoneNumbers.json'));
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-ADMIN-PROVISION', 'client-admin provisions and persists a voice-only client while rejecting conflicts and bad secrets', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      ADMIN_SECRET: 'admin-test-secret',
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token',
      URL: 'https://admin.example',
      SITE_URL: 'https://admin.example'
    });
    const handler = fresh('../../netlify/functions/client-admin.js').handler;
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options = {}) => {
      requests.push({ url: String(url), options });
      if (String(url).includes('/Accounts.json?FriendlyName=')) return twilioApiResponse({ accounts: [] });
      if (String(url).endsWith('/Accounts.json')) return twilioApiResponse({ sid: TWILIO_SUB_SID });
      if (String(url).endsWith('/Usage/Triggers.json')) {
        return twilioApiResponse({
          usage_triggers: [{ callback_url: 'https://tradetoolsmith.com/.netlify/functions/usage-alert' }]
        });
      }
      if (String(url).includes('/AvailablePhoneNumbers/')) {
        return String(url).includes('NearNumber=')
          ? twilioApiResponse({ available_phone_numbers: [{ phone_number: '+13185550125' }] })
          : twilioApiResponse({ available_phone_numbers: [] });
      }
      return twilioApiResponse({ sid: 'PN_ADMIN', phone_number: '+13185550125' });
    };
    try {
      const event = {
        httpMethod: 'POST',
        body: JSON.stringify({
          secret: 'admin-test-secret',
          provision: {
            client: { id: 'qa-admin', business_name: 'QA Admin Plumbing', owner_phone: '+13185550126' },
            area_code: '318',
            near_number: '+13185550127'
          }
        })
      };
      const result = await handler(event);
      const response = JSON.parse(result.body);
      const saved = state.kv.get('clients/qa-admin');
      const success = result.statusCode === 200 &&
        response.ok && response.number === '+13185550125' &&
        response.subaccount_sid === TWILIO_SUB_SID &&
        response.board_url === links.boardShortUrl(saved) &&
        requests.some(request => request.url.endsWith('/AvailablePhoneNumbers/US/Local.json?NearNumber=%2B13185550127&Distance=50&VoiceEnabled=true&PageSize=5')) &&
        saved.twilio_number === '+13185550125' && saved.twilio_number_sid === 'PN_ADMIN' &&
        saved.twilio_subaccount_sid === TWILIO_SUB_SID &&
        saved.sms_disabled === true && saved.missed_call_sms === false &&
        saved.ai_receptionist === true && saved.active === true &&
        !!saved.board_token && !!saved.created_at;

      state.kv.set('clients/qa-main-only', {
        id: 'qa-main-only',
        business_name: 'QA Main Only',
        twilio_number: '+13185550126'
      });
      const conflict = await handler({
        httpMethod: 'POST',
        body: JSON.stringify({
          secret: 'admin-test-secret',
          provision: {
            client: { id: 'qa-main-only', business_name: 'QA Main Only' },
            area_code: '318'
          }
        })
      });
      const badSecret = await handler({
        httpMethod: 'POST',
        body: JSON.stringify({
          secret: 'wrong-secret',
          provision: { client: { id: 'qa-bad-secret', business_name: 'QA' }, area_code: '318' }
        })
      });
      return success &&
        conflict.statusCode === 409 && conflict.body === 'client already has a main-account number' &&
        badSecret.statusCode === 403 && requests.length === 6;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-ADMIN-PROVISION-PARTIAL-SAVE', 'failed number purchase keeps the new subaccount SID for safe retry', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      ADMIN_SECRET: 'admin-test-secret',
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    const handler = fresh('../../netlify/functions/client-admin.js').handler;
    const oldFetch = global.fetch;
    let creates = 0;
    global.fetch = async url => {
      if (String(url).endsWith('/Accounts.json')) {
        creates++;
        return twilioApiResponse({ sid: TWILIO_SUB_SID });
      }
      if (String(url).includes('/Accounts/')) {
        return twilioApiResponse({
          owner_account_sid: TWILIO_MAIN_SID,
          status: 'active'
        });
      }
      return twilioApiResponse({ available_phone_numbers: [] });
    };
    try {
      const event = {
        httpMethod: 'POST',
        body: JSON.stringify({
          secret: 'admin-test-secret',
          provision: {
            client: { id: 'qa-partial', business_name: 'QA Partial Plumbing' },
            area_code: '318'
          }
        })
      };
      const failedPurchase = await handler(event);
      const partial = state.kv.get('clients/qa-partial');
      const retry = await handler(event);
      return failedPurchase.statusCode === 409 &&
        failedPurchase.body === 'no local numbers available in area code 318' &&
        partial.twilio_subaccount_sid === TWILIO_SUB_SID &&
        retry.statusCode === 409 && creates === 1;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-ADMIN-RESERVED-IDS', 'client-admin rejects reserved IDs in generic client saves', async () => {
    resetState();
    const restoreEnv = overrideEnv({ ADMIN_SECRET: 'admin-test-secret' });
    const handler = fresh('../../netlify/functions/client-admin.js').handler;
    try {
      const results = [];
      for (const id of ['ids', 'index']) {
        results.push(await handler({
          httpMethod: 'POST',
          body: JSON.stringify({
            secret: 'admin-test-secret',
            client: { id, business_name: 'Reserved ID', twilio_number: '+13185550130' }
          })
        }));
      }
      return results.every(result => result.statusCode === 400 && result.body === 'invalid client id') &&
        !state.kv.has('clients/ids') && !state.kv.has('clients/index');
    } finally {
      restoreEnv();
    }
  });

  await test('T-ADMIN-SUBACCOUNT-STATUS', 'client-admin suspends and reactivates subaccounts and refuses closed status', async () => {
    resetState();
    const restoreEnv = overrideEnv({
      ADMIN_SECRET: 'admin-test-secret',
      TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID,
      TWILIO_AUTH_TOKEN: 'main-account-token'
    });
    state.kv.set('clients/qa-managed', {
      id: 'qa-managed',
      business_name: 'QA Managed Plumbing',
      twilio_subaccount_sid: TWILIO_SUB_SID,
      active: true
    });
    const handler = fresh('../../netlify/functions/client-admin.js').handler;
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return twilioApiResponse({ sid: TWILIO_SUB_SID });
    };
    try {
      const suspended = await handler({
        httpMethod: 'POST',
        body: JSON.stringify({ secret: 'admin-test-secret', suspend: { id: 'qa-managed' } })
      });
      const suspendedClient = state.kv.get('clients/qa-managed');
      const reactivated = await handler({
        httpMethod: 'POST',
        body: JSON.stringify({ secret: 'admin-test-secret', reactivate: { id: 'qa-managed' } })
      });
      const activeClient = state.kv.get('clients/qa-managed');
      const suspendForm = new URLSearchParams(requests[0].options.body);
      const reactivateForm = new URLSearchParams(requests[1].options.body);
      let closedRejected = false;
      try {
        await fresh('../../netlify/lib/provision.js').setSubaccountStatus(TWILIO_SUB_SID, 'closed');
      } catch (error) {
        closedRejected = /suspended or active/.test(error.message);
      }
      return suspended.statusCode === 200 && suspendedClient.active === false &&
        reactivated.statusCode === 200 && activeClient.active === true &&
        requests.length === 2 &&
        requests[0].url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}.json` &&
        suspendForm.get('Status') === 'suspended' && reactivateForm.get('Status') === 'active' &&
        closedRejected;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-TWILIO-VOICE-ACCOUNT-MISMATCH', 'voice rejects either account SID when it does not match the resolved client', async () => {
    const restoreEnv = overrideEnv({ TWILIO_ACCOUNT_SID: TWILIO_MAIN_SID });
    const oldVerifier = twilio.verifyTwilioRequest;
    twilio.verifyTwilioRequest = async () => true;
    try {
      resetState();
      const subaccountOnMainClient = await fresh('../../netlify/functions/twilio-voice.js').handler({
        body: new URLSearchParams({
          CallSid: 'CA_MAIN_CLIENT',
          From: '+13185550123',
          To: state.client.twilio_number,
          AccountSid: TWILIO_SUB_SID
        }).toString()
      });
      const subClient = Object.assign(clientBase(), { twilio_subaccount_sid: TWILIO_SUB_SID });
      resetState(subClient);
      const mainOnSubaccountClient = await fresh('../../netlify/functions/twilio-voice.js').handler({
        body: new URLSearchParams({
          CallSid: 'CA_SUB_CLIENT',
          From: '+13185550123',
          To: state.client.twilio_number,
          AccountSid: TWILIO_MAIN_SID
        }).toString()
      });
      return subaccountOnMainClient.statusCode === 403 && subaccountOnMainClient.body === 'forbidden' &&
        mainOnSubaccountClient.statusCode === 403 && mainOnSubaccountClient.body === 'forbidden';
    } finally {
      twilio.verifyTwilioRequest = oldVerifier;
      restoreEnv();
    }
  });

  let registrationRequest;
  await test('T-RETELL-SUCCESS', 'AI registration asks text consent for an SMS-enabled shop and returns the Retell SIP Dial', async () => {
    const client = Object.assign(clientBase(), { ai_receptionist: true, trade: '', city: '' });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_SUCCESS',
      fetchImpl: async (url, options) => {
        registrationRequest = { url: String(url), options };
        return { ok: true, json: async () => ({ call_id: 'call_qa_123' }) };
      }
    });
    const requestBody = JSON.parse(registrationRequest.options.body);
    const textStep = requestBody.retell_llm_dynamic_variables.text_step;
    const phoneStep = requestBody.retell_llm_dynamic_variables.phone_step;
    return registrationRequest.url === 'https://api.retellai.com/v2/register-phone-call' &&
      REGISTER_TIMEOUT_MS === 2500 &&
      registrationRequest.options.headers.Authorization === 'Bearer retell-test-key' &&
      requestBody.agent_id === 'agent-test-id' &&
      requestBody.from_number === '+13185550123' &&
      requestBody.to_number === client.twilio_number &&
      requestBody.direction === 'inbound' &&
      requestBody.metadata.client_id === client.id &&
      requestBody.metadata.call_sid === 'CA_RETELL_SUCCESS' &&
      requestBody.retell_llm_dynamic_variables.business_name === client.business_name &&
      requestBody.retell_llm_dynamic_variables.trade === 'home service' &&
      requestBody.retell_llm_dynamic_variables.city === 'the area' &&
      requestBody.retell_llm_dynamic_variables.text_ok === 'yes' &&
      requestBody.retell_llm_dynamic_variables.close_step === '' &&
      phoneStep === "You already have the caller's phone number from caller ID, so never ask for it." &&
      textStep.includes('Can QA Remediation Plumbing text you a confirmation') &&
      textStep.includes('Reply HELP for help or STOP to opt out') &&
      result.body.includes('action="/.netlify/functions/voice-ai-bridge?step=done&amp;to=%2B13185550111"') &&
      result.body.includes('referUrl="/.netlify/functions/voice-ai-bridge?step=refer&amp;to=%2B13185550111"') &&
      result.body.includes('method="POST" referMethod="POST" timeout="10"') &&
      result.body.includes('<Sip>sip:call_qa_123@sip.retellai.com;transport=tcp</Sip>');
  });

  await test('T-RETELL-DEMO-CLOSE', 'demo registration supplies the configured close sentence', async () => {
    let requestBody;
    const demoClose = 'One more thing: that was a demo of the Trade Toolsmith AI receptionist, so nobody from Acadiana Plumbing & HVAC will call you. Jacob, the founder, will call you back the same day to set one up for your shop.';
    const client = Object.assign(clientBase(), { ai_receptionist: true, demo_close: demoClose });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_DEMO_CLOSE',
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_demo_close' }) };
      }
    });
    return result.statusCode === 200 &&
      requestBody.retell_llm_dynamic_variables.close_step === `Then say exactly: "${demoClose}"`;
  });

  await test('T-VOICE-NO-TEXT-OFFER-DEMO', 'demo calls never offer caller confirmation texts', async () => {
    let requestBody;
    const client = Object.assign(clientBase(), {
      id: 'demo-no-text-offer',
      demo: true,
      sms_disabled: false,
      ai_receptionist: true
    });
    const result = await runVoice({
      client,
      caller: '+13185550123',
      callSid: 'CA_DEMO_NO_TEXT_OFFER',
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_demo_no_text_offer' }) };
      }
    });
    const dynamicVariables = requestBody.retell_llm_dynamic_variables;
    return result.statusCode === 200 && dynamicVariables.text_ok === 'no' &&
      dynamicVariables.text_step.includes('Do not ask about texting') &&
      !dynamicVariables.text_step.includes('Can QA Remediation Plumbing text you');
  });

  await test('T-RETELL-AGENT-VERSION', 'Retell registration pins only a valid configured integer agent version', async () => {
    const captured = [];
    const makeFetch = async (_url, options) => {
      captured.push(JSON.parse(options.body));
      return { ok: true, json: async () => ({ call_id: 'call_qa_version' }) };
    };
    const base = {
      client: clientBase(),
      caller: '+13185550123',
      toNumber: '+13185550111',
      callSid: 'CA_RETELL_VERSION'
    };
    await registerPhoneCall(Object.assign({}, base, {
      env: { RETELL_API_KEY: 'retell-test-key', RETELL_AGENT_ID: 'agent-test-id', RETELL_AGENT_VERSION: '42' },
      fetchImpl: makeFetch
    }));
    await registerPhoneCall(Object.assign({}, base, {
      env: { RETELL_API_KEY: 'retell-test-key', RETELL_AGENT_ID: 'agent-test-id' },
      fetchImpl: makeFetch
    }));
    await registerPhoneCall(Object.assign({}, base, {
      env: { RETELL_API_KEY: 'retell-test-key', RETELL_AGENT_ID: 'agent-test-id', RETELL_AGENT_VERSION: '4.2' },
      fetchImpl: makeFetch
    }));
    return captured.length === 3 &&
      captured[0].agent_version === 42 &&
      !Object.prototype.hasOwnProperty.call(captured[1], 'agent_version') &&
      !Object.prototype.hasOwnProperty.call(captured[2], 'agent_version');
  });

  const runAgentPinCheck = async ({
    version = '0',
    livePrompt = retellConfig.general_prompt,
    liveModel = retellConfig.model_config.primary.model,
    liveTools,
    callVersion = 0,
    webhookRecord = { call_id: 'call-pin-test' }
  } = {}) => {
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-pin-test-key',
      RETELL_AGENT_ID: 'agent-test-id',
      RETELL_AGENT_VERSION: version
    });
    const oldFetch = global.fetch;
    const requests = [];
    const liveAgent = clone(agentConfig);
    liveAgent.is_published = true;
    liveAgent.response_engine.version = '7';
    const liveLlm = clone(retellConfig);
    liveLlm.is_published = true;
    liveLlm.general_prompt = livePrompt;
    liveLlm.model_config.primary.model = liveModel;
    if (liveTools) liveLlm.general_tools = clone(liveTools);
    global.fetch = async (url, options = {}) => {
      const parsed = new URL(String(url));
      requests.push({ url: parsed, options });
      if (parsed.pathname === '/get-agent/agent-test-id') {
        return { ok: true, status: 200, json: async () => clone(liveAgent) };
      }
      if (parsed.pathname === `/get-retell-llm/${agentConfig.response_engine.llm_id}`) {
        return { ok: true, status: 200, json: async () => clone(liveLlm) };
      }
      if (parsed.pathname === '/v2/get-call/call-pin-test') {
        return { ok: true, status: 200, json: async () => ({ agent_version: callVersion }) };
      }
      throw new Error(`Unexpected Retell URL: ${parsed}`);
    };
    try {
      const checker = fresh('../../netlify/functions/demo-line-check.js');
      return { reasons: await checker.verifyAgentPin(webhookRecord), requests };
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  };

  await test('T-DEMO-AGENT-PIN-MATCH', 'the pinned live Retell agent matches repository configuration', async () => {
    const liveTools = clone(retellConfig.general_tools);
    liveTools[0].server_added_id = 'server-tool-id';
    const { reasons, requests } = await runAgentPinCheck({ liveTools });
    return reasons.length === 0 &&
      requests.length === 3 &&
      requests.every(request => request.options.headers.Authorization === 'Bearer retell-pin-test-key') &&
      requests[0].url.searchParams.get('version') === '0' &&
      requests[1].url.searchParams.get('version') === '7' &&
      requests[2].url.pathname === '/v2/get-call/call-pin-test';
  });

  await test('T-DEMO-AGENT-PIN-TOOL-SETTINGS', 'transfer tool settings must match repo values', async () => {
    const liveTools = clone(retellConfig.general_tools);
    liveTools.find(tool => tool.name === 'transfer_to_owner').url = 'https://example.com/different-transfer';
    const { reasons } = await runAgentPinCheck({ liveTools });
    return reasons.includes('Live AI tool "transfer_to_owner" settings differ from retell/llm_config.json.');
  });

  await test('T-DEMO-AGENT-PIN-PROMPT', 'prompt drift adds a reason mentioning the prompt', async () => {
    const { reasons } = await runAgentPinCheck({ livePrompt: retellConfig.general_prompt + ' changed' });
    return reasons.some(reason => /prompt/i.test(reason));
  });

  await test('T-DEMO-AGENT-PIN-MODEL', 'model drift adds a reason', async () => {
    const { reasons } = await runAgentPinCheck({ liveModel: 'different-model' });
    return reasons.some(reason => /model/i.test(reason));
  });

  await test('T-DEMO-AGENT-PIN-UNSET', 'an unset version reports unlocked latest and skips API calls', async () => {
    const { reasons, requests } = await runAgentPinCheck({ version: null });
    return reasons.includes('RETELL_AGENT_VERSION is not set, so calls use the unlocked latest agent version.') &&
      requests.length === 0;
  });

  await test('T-DEMO-AGENT-PIN-CALL-VERSION', 'the daily check call must use the pinned agent version', async () => {
    const { reasons } = await runAgentPinCheck({ callVersion: 1 });
    return reasons.some(reason => /Demo check call ran on Retell agent version 1, expected 0/.test(reason));
  });

  await test('T-RETELL-SMS-DISABLED-TEXT-OK', 'voice-only contractor registration tells Retell not to ask for text consent', async () => {
    let requestBody;
    const client = Object.assign(clientBase(), { ai_receptionist: true, sms_disabled: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_SMS_DISABLED',
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_sms_disabled' }) };
      }
    });
    const dynamicVariables = requestBody.retell_llm_dynamic_variables;
    return result.statusCode === 200 && dynamicVariables.text_ok === 'no' &&
      dynamicVariables.text_step.includes('cannot receive texts') &&
      !dynamicVariables.text_step.includes('Can QA Remediation Plumbing text you');
  });

  await test('T-RETELL-NO-MISSED-CALL-ALERT', 'successful AI registration sends no legacy missed-call SMS or email', async () => {
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_NO_MISSED_ALERT',
      mailEnabled: true,
      fetchImpl: async () => ({ ok: true, json: async () => ({ call_id: 'call_qa_no_alert' }) })
    });
    return result.body.includes('<Sip>sip:call_qa_no_alert@sip.retellai.com;transport=tcp</Sip>') &&
      state.ownerAlerts.length === 0 && state.emails.length === 0;
  });

  await test('T-RETELL-REGISTRATION-FAILURE-ALERT', 'failed AI registration sends one missed-call alert before press-2 fallback', async () => {
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_NO_CALL_ID',
      mailEnabled: true,
      fetchImpl: async () => ({ ok: true, json: async () => ({}) })
    });
    return result.statusCode === 200 && result.body === expectedFallback &&
      state.ownerAlerts.length === 1 && state.ownerAlerts[0].meta.kind === 'missed-call' &&
      state.emails.length === 1 && state.emails[0].subject === 'Missed call — (318) 555-0123';
  });

  await test('T-VOICE-DEMO-CHECK', 'demo check calls skip conversation saves when Retell registration succeeds', async () => {
    const demoNumber = '+13185558267';
    const checkFrom = '+13183746366';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: checkFrom,
      RETELL_API_KEY: 'retell-test-key',
      RETELL_AGENT_ID: 'agent-test-id'
    });
    try {
      const client = Object.assign(clientBase(), { twilio_number: demoNumber, ai_receptionist: true });
      const result = await runVoice({
        client,
        caller: checkFrom,
        callSid: 'CA_VOICE_DEMO_CHECK',
        fetchImpl: async () => ({ ok: true, json: async () => ({ call_id: 'call_demo_check' }) })
      });
      return result.statusCode === 200 && result.body.includes('<Sip>sip:call_demo_check@sip.retellai.com;transport=tcp</Sip>') &&
        state.saves === 0 && state.convos.size === 0 &&
        state.ownerAlerts.length === 0 && state.emails.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-VOICE-DEMO-FOUNDER-TEXT', 'demo visitors text the founder once with their number and Chicago time', async () => {
    const { result, messages, demoNumber, ownerNumber } = await runFounderCall();
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 1 &&
      messages[0].from === demoNumber &&
      messages[0].to === ownerNumber &&
      messages[0].body === 'Demo line call from (318) 555-0123 at 6:42 AM.' &&
      messages[0].options.ownerAlert === true;
  });

  await test('T-VOICE-DEMO-FOUNDER-CHECK-SUPPRESSED', 'daily demo check callers do not text the founder', async () => {
    const { result, messages } = await runFounderCall({ caller: '+13183746366' });
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 0;
  });

  await test('T-VOICE-DEMO-FOUNDER-NON-DEMO-SUPPRESSED', 'calls to non-demo client numbers do not text the founder', async () => {
    const { result, messages } = await runFounderCall({
      toNumber: '+13185550111',
      callSid: 'CA_NON_DEMO_FOUNDER_TEXT'
    });
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 0;
  });

  await test('T-VOICE-DEMO-FOUNDER-DEDUP', 'duplicate voice delivery sends only one demo founder text', async () => {
    const { result, duplicateResult, messages } = await runFounderCall({
      callSid: 'CA_DEMO_FOUNDER_DUPLICATE',
      duplicate: true
    });
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      duplicateResult.statusCode === 200 &&
      duplicateResult.body.includes('<Hangup/>') &&
      messages.length === 1;
  });

  await test('T-VOICE-DEMO-FOUNDER-SMS-FAILURE', 'founder SMS failures preserve the Retell call path', async () => {
    const { result, messages } = await runFounderCall({
      callSid: 'CA_DEMO_FOUNDER_SMS_FAILURE',
      smsFails: true
    });
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 1 &&
      state.ownerAlerts.length === 0;
  });

  await test('T-VOICE-DEMO-FOUNDER-SMS-BOUNDED', 'a stalled founder SMS cannot hold the demo call beyond the response cap', async () => {
    const startedAt = process.hrtime.bigint();
    const { result, messages } = await runFounderCall({
      callSid: 'CA_DEMO_FOUNDER_SMS_STALLED',
      smsNeverResolves: true
    });
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 1 &&
      elapsedMs < 3000;
  });

  await test('T-VOICE-DEMO-FOUNDER-SMS-WAIT', 'the handler waits for a founder SMS that resolves promptly', async () => {
    const startedAt = process.hrtime.bigint();
    const { result, messages, smsCompleted } = await runFounderCall({
      callSid: 'CA_DEMO_FOUNDER_SMS_DELAYED',
      smsDelayMs: 200
    });
    const elapsedMs = Number(process.hrtime.bigint() - startedAt) / 1e6;
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 1 &&
      smsCompleted &&
      elapsedMs >= 150 &&
      elapsedMs < 3000;
  });

  await test('T-VOICE-DEMO-FOUNDER-INTERNATIONAL-CALLER', 'international E.164 callers are shown in founder texts', async () => {
    const { result, messages, ownerNumber } = await runFounderCall({
      caller: '+447700900123',
      callSid: 'CA_DEMO_FOUNDER_INTERNATIONAL'
    });
    return result.statusCode === 200 &&
      result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') &&
      messages.length === 1 &&
      messages[0].to === ownerNumber &&
      messages[0].body === 'Demo line call from +447700900123 at 6:42 AM.';
  });

  await test('T-VOICE-DEMO-FOUNDER-HIDDEN-CALLER', 'anonymous and empty caller IDs are hidden in founder texts', async () => {
    for (const [index, caller] of ['Anonymous', 'anonymous', ''].entries()) {
      const { result, messages, ownerNumber } = await runFounderCall({
        caller,
        callSid: `CA_DEMO_FOUNDER_HIDDEN_${index}`
      });
      if (
        result.statusCode !== 200 ||
        !result.body.includes('<Sip>sip:call_demo_founder@sip.retellai.com;transport=tcp</Sip>') ||
        messages.length !== 1 ||
        messages[0].to !== ownerNumber ||
        messages[0].body !== 'Demo line call from a hidden number at 6:42 AM.'
      ) return false;
    }
    return true;
  });

  await test('T-VOICE-DEMO-CHECK-REGISTRATION-FAILURE', 'failed demo check registration hangs up without alerts or a conversation', async () => {
    const demoNumber = '+13185558267';
    const checkFrom = '+13183746366';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: checkFrom,
      RETELL_API_KEY: 'retell-test-key',
      RETELL_AGENT_ID: 'agent-test-id'
    });
    try {
      const client = Object.assign(clientBase(), { twilio_number: demoNumber, ai_receptionist: true });
      const result = await runVoice({
        client,
        caller: checkFrom,
        callSid: 'CA_VOICE_DEMO_CHECK_FAILED',
        fetchImpl: async () => { throw new Error('Retell registration unavailable'); }
      });
      return result.statusCode === 200 && result.body.includes('<Hangup/>') &&
        state.saves === 0 && state.convos.size === 0 &&
        state.ownerAlerts.length === 0 && state.emails.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-VOICE-DEMO-CHECK-NORMAL-CALLER', 'non-check callers keep the missed-call conversation and alert fallback', async () => {
    const demoNumber = '+13185558267';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: '+13183746366',
      RETELL_API_KEY: 'retell-test-key',
      RETELL_AGENT_ID: 'agent-test-id'
    });
    try {
      const client = Object.assign(clientBase(), { twilio_number: demoNumber, ai_receptionist: true });
      const result = await runVoice({
        client,
        caller: '+13185550123',
        callSid: 'CA_VOICE_DEMO_NORMAL',
        mailEnabled: true,
        fetchImpl: async () => ({ ok: true, json: async () => ({}) })
      });
      return result.statusCode === 200 && result.body === expectedFallback &&
        state.saves === 1 && state.ownerAlerts.length === 1 &&
        state.emails.length === 1 && state.emails[0].subject === 'Missed call — (318) 555-0123';
    } finally {
      restoreEnv();
    }
  });

  await test('T-RETELL-CLOSED-TEXT-OK', 'AI registration tells Retell not to ask consent for a closed conversation', async () => {
    let requestBody;
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_CLOSED',
      existingConvo: {
        client_id: client.id,
        customer_phone: '+13185550123',
        channel: 'sms',
        status: 'closed',
        messages: [],
        created_at: new Date().toISOString()
      },
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_closed' }) };
      }
    });
    const dynamicVariables = requestBody.retell_llm_dynamic_variables;
    return result.statusCode === 200 &&
      dynamicVariables.text_ok === 'no' &&
      dynamicVariables.text_step.includes('cannot receive texts') &&
      !dynamicVariables.text_step.includes('text you a confirmation') &&
      dynamicVariables.phone_step === "You already have the caller's phone number from caller ID, so never ask for it.";
  });

  await test('T-RETELL-HIDDEN-CALLER-TEXT-OK', 'AI registration suppresses text consent for an invalid caller ID', async () => {
    let requestBody;
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_HIDDEN_CALLER',
      caller: '+266696687',
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_hidden' }) };
      }
    });
    const dynamicVariables = requestBody.retell_llm_dynamic_variables;
    return result.statusCode === 200 &&
      dynamicVariables.text_ok === 'no' &&
      dynamicVariables.text_step.includes('cannot receive texts') &&
      !dynamicVariables.text_step.includes('text you a confirmation') &&
      dynamicVariables.phone_step === 'CALLBACK NUMBER: this caller\'s number is hidden. Right after getting their name, ask: "What\'s the best phone number to reach you?" Read the number back digit by digit and confirm it.';
  });

  await test('T-RETELL-ANONYMOUS-CALLER', 'AI registration asks for a callback number when caller ID is Anonymous', async () => {
    let requestBody;
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const result = await runVoice({
      client,
      callSid: 'CA_RETELL_ANONYMOUS',
      caller: 'Anonymous',
      fetchImpl: async (_url, options) => {
        requestBody = JSON.parse(options.body);
        return { ok: true, json: async () => ({ call_id: 'call_qa_anonymous' }) };
      }
    });
    const dynamicVariables = requestBody.retell_llm_dynamic_variables;
    return result.statusCode === 200 &&
      requestBody.from_number === 'Anonymous' &&
      dynamicVariables.text_ok === 'no' &&
      dynamicVariables.phone_step.includes('CALLBACK NUMBER:') &&
      dynamicVariables.phone_step.includes('What\'s the best phone number to reach you?');
  });

  await test('T-RETELL-GATES', 'AI registration requires the exact flag and both credentials', async () => {
    let fetchCalls = 0;
    const fetchImpl = async () => { fetchCalls++; return { ok: true, json: async () => ({ call_id: 'should-not-register' }) }; };
    const noFlag = await runVoice({ client: clientBase(), callSid: 'CA_NO_AI_FLAG', fetchImpl });
    const savedKey = process.env.RETELL_API_KEY;
    const savedAgent = process.env.RETELL_AGENT_ID;
    let noKey;
    let noAgent;
    try {
      delete process.env.RETELL_API_KEY;
      noKey = await runVoice({
        client: Object.assign(clientBase(), { ai_receptionist: true }),
        callSid: 'CA_NO_RETELL_KEY',
        fetchImpl
      });
      process.env.RETELL_API_KEY = savedKey;
      delete process.env.RETELL_AGENT_ID;
      noAgent = await runVoice({
        client: Object.assign(clientBase(), { ai_receptionist: true }),
        callSid: 'CA_NO_RETELL_AGENT',
        fetchImpl
      });
    } finally {
      process.env.RETELL_API_KEY = savedKey;
      process.env.RETELL_AGENT_ID = savedAgent;
    }
    return fetchCalls === 0 && noFlag.body === expectedFallback &&
      noKey.body === expectedFallback && noAgent.body === expectedFallback;
  });

  await test('T-RETELL-FAIL', 'Non-2xx and missing-call_id registration responses fall back to press-2 TwiML', async () => {
    const client = Object.assign(clientBase(), { ai_receptionist: true });
    const non2xx = await runVoice({
      client,
      callSid: 'CA_RETELL_500',
      fetchImpl: async () => ({ ok: false, status: 503 })
    });
    const missingCallId = await runVoice({
      client,
      callSid: 'CA_RETELL_NO_ID',
      fetchImpl: async () => ({ ok: true, json: async () => ({}) })
    });
    return non2xx.body === expectedFallback && missingCallId.body === expectedFallback;
  });

  await test('T-RETELL-TIMEOUT', 'Registration timeout aborts the request and falls back to press-2 TwiML', async () => {
    let aborted = false;
    const result = await runVoice({
      client: Object.assign(clientBase(), { ai_receptionist: true }),
      callSid: 'CA_RETELL_TIMEOUT',
      fetchImpl: (_url, options) => new Promise((resolve, reject) => {
        options.signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('aborted'));
        }, { once: true });
      })
    });
    return aborted && result.body === expectedFallback;
  });

  await test('T-BRIDGE-SIGNATURE', 'AI bridge rejects an invalid Twilio signature', async () => {
    resetState();
    state.twilioSignatureValid = false;
    const result = await fresh('../../netlify/functions/voice-ai-bridge.js').handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=transfer-done&to=%2B13185550111',
      body: ''
    });
    return result.statusCode === 403 && state.lookups.length === 0;
  });

  await test('T-BRIDGE-REFER', 'refer step dials only owner_phone and ignores ReferTransferTarget', async () => {
    resetState();
    const result = await fresh('../../netlify/functions/voice-ai-bridge.js').handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=%2B13185550111',
      body: new URLSearchParams({ ReferTransferTarget: '+19990000000' }).toString()
    });
    return result.statusCode === 200 &&
      result.body.includes('<Dial callerId="+13185550111" timeout="25" action="/.netlify/functions/voice-ai-bridge?step=transfer-done&amp;to=%2B13185550111" method="POST">+13185550999</Dial>') &&
      !result.body.includes('+19990000000') &&
      state.lookups[0] === '+13185550111';
  });

  await test('T-BRIDGE-NO-OWNER', 'refer step says goodbye and hangs up when owner_phone is missing', async () => {
    resetState(Object.assign(clientBase(), { owner_phone: '' }));
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    const result = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=%2B13185550111',
      body: ''
    });
    const noOwnerBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna-Generative"><s>Sorry, nobody could pick up.</s><break time="400ms"/><s>The team will call you back.</s></Say><Hangup/></Response>';
    const noClient = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=refer&to=%2B19990000000',
      body: ''
    });
    const noClientBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna-Generative"><s>Thanks for calling.</s><break time="400ms"/><s>Please try again in a moment.</s></Say><Hangup/></Response>';
    return result.body === noOwnerBody && noClient.body === noClientBody;
  });

  await test('T-BRIDGE-DONE-FAILED', 'failed AI bridge sends one missed-call alert before press-2 fallback', async () => {
    resetState();
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    const failed = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=done&to=%2B13185550111',
      body: new URLSearchParams({ DialCallStatus: 'failed', From: '+13185550123' }).toString()
    });
    return failed.body === expectedFallback && state.ownerAlerts.length === 1 &&
      state.ownerAlerts[0].meta.kind === 'missed-call' &&
      state.ownerAlerts[0].meta.customer_phone === '+13185550123';
  });

  await test('T-BRIDGE-DONE-COMPLETED', 'completed AI bridge hangs up without a missed-call alert', async () => {
    resetState();
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    const completed = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=done&to=%2B13185550111',
      body: new URLSearchParams({ DialCallStatus: 'completed', From: '+13185550123' }).toString()
    });
    return completed.body === '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>' &&
      state.ownerAlerts.length === 0 && state.emails.length === 0;
  });

  await test('T-BRIDGE-OWNER-RING-COMPLETED', 'completed owner-first call hangs up without a missed-call lead or alert', async () => {
    resetState();
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    const completed = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=owner-ring-done&to=%2B13185550111',
      body: new URLSearchParams({
        DialCallStatus: 'completed',
        From: '+13185550123',
        CallSid: 'CA_OWNER_RING_COMPLETED'
      }).toString()
    });
    return completed.body === '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>' &&
      state.ownerAlerts.length === 0 && state.emails.length === 0 &&
      state.saves === 0 && state.convos.size === 0;
  });

  await test('T-BRIDGE-OWNER-RING-FAILED', 'unanswered owner-first calls save the missed-call lead, alert once, and play the existing prompt', async () => {
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    for (const status of ['no-answer', 'busy', 'failed']) {
      resetState();
      const caller = '+13185550123';
      const callSid = `CA_OWNER_RING_${status.toUpperCase().replace('-', '_')}`;
      const result = await bridge.handler({
        headers: {},
        rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=owner-ring-done&to=%2B13185550111',
        body: new URLSearchParams({ DialCallStatus: status, From: caller, CallSid: callSid }).toString()
      });
      const convo = state.convos.get(convoKey(state.client.id, caller));
      if (result.statusCode !== 200 || result.body !== expectedFallback ||
          state.saves !== 1 || !convo || convo.client_id !== state.client.id ||
          convo.customer_phone !== caller || convo.channel !== 'sms' || convo.status !== 'active' ||
          !convo.created_at || convo.messages.length !== 1 ||
          convo.messages[0].direction !== 'in' || convo.messages[0].body !== '[missed call]' ||
          !convo.messages[0].at || convo.messages[0].call_sid !== callSid ||
          convo.messages[0].voice_only !== true ||
          state.ownerAlerts.length !== 1 || state.ownerAlerts[0].meta.kind !== 'missed-call' ||
          state.ownerAlerts[0].meta.customer_phone !== caller) return false;
    }
    return true;
  });

  await test('T-BRIDGE-TRANSFER-DONE', 'emergency transfer callback hangs up on success and alerts owner on failed transfers', async () => {
    resetState();
    const bridge = fresh('../../netlify/functions/voice-ai-bridge.js');
    const completed = await bridge.handler({
      headers: {},
      rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=transfer-done&to=%2B13185550111',
      body: new URLSearchParams({ DialCallStatus: 'completed' }).toString()
    });
    const failures = [];
    let alertCount = 0;
    for (const status of ['no-answer', 'busy', 'failed']) {
      resetState();
      failures.push(await bridge.handler({
        headers: {},
        rawUrl: 'https://example.test/.netlify/functions/voice-ai-bridge?step=transfer-done&to=%2B13185550111',
        body: new URLSearchParams({ DialCallStatus: status, From: '+13185550123', CallSid: 'CA_TX_' + status }).toString()
      }));
      alertCount += state.ownerAlerts.length;
    }
    const failureBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna-Generative"><s>We couldn\'t reach the owner.</s><break time="400ms"/><s>Your emergency has been marked, and the owner has been alerted.</s><break time="400ms"/><s>If anyone is in danger, hang up and call nine-one-one.</s></Say><Hangup/></Response>';
    const fallbackBody = '<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Polly.Joanna-Generative"><s>We couldn\'t reach the owner right now.</s><break time="400ms"/><s>Please try calling again shortly.</s><break time="400ms"/><s>If anyone is in danger, hang up and call nine-one-one.</s></Say><Hangup/></Response>';
    return completed.body === '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>' &&
      failures.every(result => result.statusCode === 200 && (result.body === failureBody || result.body === fallbackBody)) &&
      state.lookups.length >= 1 && alertCount === 3;
  });

  await test('T-RETELL-SIGNATURE', 'Retell signature accepts raw body and rejects bad or stale signatures', () => {
    const raw = '{"event":"call_analyzed"}';
    const now = Date.now();
    return verifyWebhookSignature(raw, signRetell(raw, now), process.env.RETELL_API_KEY, now) &&
      !verifyWebhookSignature(raw + ' ', signRetell(raw, now), process.env.RETELL_API_KEY, now) &&
      !verifyWebhookSignature(raw, signRetell(raw, now - 6 * 60 * 1000), process.env.RETELL_API_KEY, now);
  });

  await test('T-RETELL-WEBHOOK-KEY', 'webhook key is preferred when both Retell signing keys are set', async () => {
    resetState();
    const raw = JSON.stringify(callPayload({ callId: 'retell-webhook-key' }));
    const timestamp = Date.now();
    const originalWebhookKey = process.env.RETELL_WEBHOOK_KEY;
    process.env.RETELL_WEBHOOK_KEY = 'retell-webhook-test-key';
    try {
      const webhookKeyResult = await runWebhook(raw, {
        signature: signRetell(raw, timestamp, process.env.RETELL_WEBHOOK_KEY)
      });
      const apiKeyResult = await runWebhook(raw, {
        signature: signRetell(raw, timestamp, process.env.RETELL_API_KEY)
      });
      return webhookKeyResult.statusCode === 200 && apiKeyResult.statusCode === 401 &&
        state.saves === 1;
    } finally {
      if (originalWebhookKey === undefined) delete process.env.RETELL_WEBHOOK_KEY;
      else process.env.RETELL_WEBHOOK_KEY = originalWebhookKey;
    }
  });

  await test('T-RETELL-API-KEY-FALLBACK', 'API key still verifies webhooks when RETELL_WEBHOOK_KEY is unset', async () => {
    resetState();
    const raw = JSON.stringify(callPayload({ callId: 'retell-api-key-fallback' }));
    const timestamp = Date.now();
    const originalWebhookKey = process.env.RETELL_WEBHOOK_KEY;
    delete process.env.RETELL_WEBHOOK_KEY;
    try {
      const result = await runWebhook(raw, {
        signature: signRetell(raw, timestamp, process.env.RETELL_API_KEY)
      });
      return result.statusCode === 200 && state.saves === 1;
    } finally {
      if (originalWebhookKey === undefined) delete process.env.RETELL_WEBHOOK_KEY;
      else process.env.RETELL_WEBHOOK_KEY = originalWebhookKey;
    }
  });

  await test('T-RETELL-TRANSFER-SIGNATURE', 'transfer rejects bad or missing signatures without a Twilio request', async () => {
    const payload = transferPayload();
    const raw = JSON.stringify(payload);
    const bad = await runTransfer(payload, { signature: `v=${Date.now()},d=${'0'.repeat(64)}` });
    const missing = await runTransfer(payload, { missingSignature: true });
    return bad.result.statusCode === 401 && missing.result.statusCode === 401 &&
      bad.requests.length === 0 && missing.requests.length === 0 &&
      bad.result.headers['Content-Type'] === 'application/json';
  });

  await test('T-RETELL-TRANSFER-SUCCESS', 'transfer updates the parent Twilio call with an absolute bridge action URL', async () => {
    const { result, requests } = await runTransfer(transferPayload(), {
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    const request = requests[0];
    const form = new URLSearchParams(request && request.options.body);
    const callTwiml = form.get('Twiml') || '';
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transferring' &&
      requests.length === 1 &&
      request.url === `https://api.twilio.com/2010-04-01/Accounts/AC_TEST/Calls/CA${'a'.repeat(32)}.json` &&
      request.options.method === 'POST' &&
      request.options.headers.Authorization === `Basic ${Buffer.from('AC_TEST:twilio-test-token').toString('base64')}` &&
      callTwiml.includes('<Dial callerId="+13185550111" timeout="25"') &&
      callTwiml.includes('action="https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/voice-ai-bridge?step=transfer-done&amp;to=%2B13185550111"') &&
      callTwiml.includes('method="POST">+13185550999</Dial>');
  });

  await test('T-RETELL-TRANSFER-CONFIGURED-DESTINATION', 'emergency transfer dials the configured transfer number, not the owner phone', async () => {
    const client = Object.assign(clientBase(), { transfer_number: '+13185550177' });
    const { requests } = await runTransfer(transferPayload(), {
      client,
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    const twimlSent = new URLSearchParams(requests[0].options.body).get('Twiml');
    return twimlSent.includes('>+13185550177</Dial>') && !twimlSent.includes(`>${client.owner_phone}</Dial>`);
  });

  await test('T-RETELL-TRANSFER-SUBACCOUNT', 'transfer updates a subaccount Call with main-account auth', async () => {
    const client = Object.assign(clientBase(), { twilio_subaccount_sid: TWILIO_SUB_SID });
    const { result, requests } = await runTransfer(transferPayload(), {
      client,
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    const request = requests[0];
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transferring' &&
      request.url === `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SUB_SID}/Calls/CA${'a'.repeat(32)}.json` &&
      request.options.headers.Authorization === `Basic ${Buffer.from(`${process.env.TWILIO_ACCOUNT_SID}:${process.env.TWILIO_AUTH_TOKEN}`).toString('base64')}`;
  });

  await test('T-RETELL-TRANSFER-DEFAULTS', 'transfer and consent settings match approved values', async () => {
    const transfer = fresh('../../netlify/functions/retell-transfer.js');
    const transferTool = (retellConfig.general_tools || []).find(tool => tool.name === 'transfer_to_owner');
    const textConsent = (agentConfig.post_call_analysis_data || []).find(field => field.name === 'text_consent');
    const callbackNumber = (agentConfig.post_call_analysis_data || []).find(field => field.name === 'callback_number');
    const preferredServiceTime = (agentConfig.post_call_analysis_data || []).find(field => field.name === 'preferred_service_time');
    return transfer.transferDelayMs === 6500 &&
      !!transferTool &&
      transferTool.timeout_ms === 15000 &&
      retellConfig.general_prompt.includes('turn off your main water valve') &&
      !retellConfig.general_prompt.includes('911') &&
      retellConfig.general_prompt.includes('{{text_step}}') &&
      !retellConfig.general_prompt.includes('TEXT CONSENT:') &&
      retellConfig.general_prompt.includes('{{phone_step}}') &&
      retellConfig.general_prompt.includes('Close by confirming the callback time') &&
      retellConfig.general_prompt.includes('as soon as possible." {{close_step}} Then end the call.') &&
      !retellConfig.general_prompt.includes('Close with:') &&
      !!textConsent &&
      textConsent.description.includes('word for word') &&
      !!callbackNumber &&
      callbackNumber.type === 'string' &&
      callbackNumber.description === 'The corrected callback phone number the caller provided, or empty if none was given. Digits only. Do not copy caller ID unless the caller confirmed it is the best callback number.' &&
      !!preferredServiceTime &&
      preferredServiceTime.type === 'string' &&
      preferredServiceTime.description.includes('preference only');
  });

  await test('T-RETELL-TRANSFER-DELAY', 'transfer waits before calling Twilio and then returns transferring', async () => {
    resetState();
    const payload = transferPayload();
    const raw = JSON.stringify(payload);
    const requests = [];
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      requests.push({ url: String(url), options });
      return { ok: true, status: 200 };
    };
    const transfer = fresh('../../netlify/functions/retell-transfer.js');
    transfer.transferDelayMs = 60;
    try {
      const pending = transfer.handler({
        body: raw,
        headers: { 'x-retell-signature': signRetell(raw) },
        rawUrl: 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/retell-transfer'
      });
      await new Promise(resolve => setTimeout(resolve, 20));
      const fetchWasDelayed = requests.length === 0;
      const result = await pending;
      return fetchWasDelayed && requests.length === 1 &&
        JSON.parse(result.body).result === 'transferring';
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-RETELL-TRANSFER-VALIDATION-NO-DELAY', 'validation failure returns promptly without waiting for the transfer delay', async () => {
    const startedAt = Date.now();
    const { result, requests } = await runTransfer(transferPayload({ clientId: 'other-client' }), {
      transferDelayMs: 5000,
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    return Date.now() - startedAt < 1000 && result.statusCode === 200 &&
      JSON.parse(result.body).result === 'transfer_failed' && requests.length === 0;
  });

  await test('T-RETELL-TRANSFER-ARGS', 'transfer ignores a caller-supplied owner number and uses the configured owner_phone', async () => {
    const { result, requests } = await runTransfer(transferPayload({
      args: { phone_number: '+19995550123', owner_phone: '+19995550123' }
    }), {
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    const callTwiml = new URLSearchParams(requests[0] && requests[0].options.body).get('Twiml') || '';
    return JSON.parse(result.body).result === 'transferring' &&
      callTwiml.includes('method="POST">+13185550999</Dial>') &&
      !callTwiml.includes('+19995550123');
  });

  await test('T-RETELL-TRANSFER-CLIENT-MISMATCH', 'client metadata mismatch prevents a Twilio request', async () => {
    const { result, requests } = await runTransfer(transferPayload({ clientId: 'other-client' }), {
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transfer_failed' &&
      requests.length === 0;
  });

  await test('T-RETELL-TRANSFER-NO-OWNER', 'missing configured owner_phone prevents a Twilio request', async () => {
    const { result, requests } = await runTransfer(transferPayload(), {
      client: Object.assign(clientBase(), { owner_phone: '' }),
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transfer_failed' &&
      requests.length === 0;
  });

  await test('T-RETELL-TRANSFER-TWILIO-FAILURE', 'Twilio non-2xx response returns transfer_failed', async () => {
    const { result, requests } = await runTransfer(transferPayload(), {
      fetchImpl: async () => ({ ok: false, status: 400 })
    });
    const metric = state.kv.get(`metrics/${new Date().toISOString().slice(0, 10)}`) || {};
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transfer_failed' &&
      requests.length === 1 && metric.transfer_failures === 1;
  });

  await test('T-RETELL-TRANSFER-BASE64', 'base64 encoded Retell request verifies and initiates transfer', async () => {
    const { result, requests } = await runTransfer(transferPayload(), {
      base64: true,
      fetchImpl: async () => ({ ok: true, status: 200 })
    });
    return result.statusCode === 200 && JSON.parse(result.body).result === 'transferring' &&
      requests.length === 1;
  });

  await test('T-WEBHOOK-BAD-SIGNATURE', 'Retell webhook rejects bad and stale signatures without writes', async () => {
    resetState();
    const raw = JSON.stringify(callPayload());
    const now = Date.now();
    const bad = await runWebhook(raw, { signature: `v=${now},d=${'0'.repeat(64)}` });
    const stale = await runWebhook(raw, { timestamp: now - 6 * 60 * 1000 });
    return bad.statusCode === 401 && stale.statusCode === 401 &&
      state.claims.length === 0 && state.saves === 0 && state.ownerAlerts.length === 0;
  });

  await test('T-WEBHOOK-IGNORE', 'non-call_analyzed Retell events return 200 without writes', async () => {
    resetState();
    const result = await runWebhook({ event: 'call_started', call: { call_id: 'not-analyzed' } });
    return result.statusCode === 200 && result.body === 'ignored' &&
      state.lookups.length === 0 && state.claims.length === 0 && state.saves === 0;
  });

  await test('T-WEBHOOK-DEMO-CHECK', 'demo-line test callback records greeting without lead-processing side effects', async () => {
    const demoNumber = '+13185558267';
    const checkFrom = '+13183746366';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: checkFrom
    });
    try {
      resetState({ twilio_number: demoNumber });
      const payload = callPayload({
        callId: 'retell-demo-line-check',
        callSid: 'CA_DEMO_LINE_CHECK',
        caller: checkFrom
      });
      payload.call.transcript = 'The virtual assistant answered the test call.';
      const result = await runWebhook(payload);
      const date = new Date().toISOString().slice(0, 10);
      const record = state.kv.get(`demo-line-check-call/${date}`);
      return result.statusCode === 200 && result.body === 'demo check' &&
        record && record.call_id === 'retell-demo-line-check' &&
        record.greeting_ok === true && Number.isFinite(Date.parse(record.at)) &&
        state.claims.length === 1 &&
        state.claims[0].key === 'retell-seen/retell-demo-line-check' &&
        state.lookups.length === 1 && state.lookups[0] === demoNumber &&
        state.saves === 0 && state.convos.size === 0 && state.leads.length === 0 &&
        state.ownerAlerts.length === 0 && state.emails.length === 0 &&
        state.workerCalls.length === 0;
    } finally {
      restoreEnv();
    }
  });

  await test('T-WEBHOOK-DEMO-CHECK-RETRY', 'failed demo record persistence clears dedup for Retell retry', async () => {
    const demoNumber = '+13185558267';
    const checkFrom = '+13183746366';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: checkFrom
    });
    const savedPutJson = store.putJson;
    let failRecordSave = true;
    store.putJson = async (key, value) => {
      if (key.startsWith('demo-line-check-call/') && failRecordSave) {
        failRecordSave = false;
        throw new Error('store unavailable');
      }
      return savedPutJson(key, value);
    };
    try {
      resetState({ twilio_number: demoNumber });
      const payload = callPayload({
        callId: 'retell-demo-line-check-retry',
        callSid: 'CA_DEMO_LINE_CHECK_RETRY',
        caller: checkFrom
      });
      payload.call.transcript = 'The virtual assistant answered the test call.';
      const first = await runWebhook(payload);
      const clearedAfterFailure = !state.seen.has('retell-seen/retell-demo-line-check-retry');
      const retry = await runWebhook(payload);
      const record = state.kv.get(`demo-line-check-call/${new Date().toISOString().slice(0, 10)}`);
      return first.statusCode === 500 && first.body === 'demo check save failed' &&
        clearedAfterFailure && retry.statusCode === 200 && retry.body === 'demo check' &&
        record && record.call_id === 'retell-demo-line-check-retry' &&
        state.saves === 0 && state.leads.length === 0 &&
        state.ownerAlerts.length === 0 && state.emails.length === 0;
    } finally {
      store.putJson = savedPutJson;
      restoreEnv();
    }
  });

  await test('T-WEBHOOK-DEMO-CHECK-NORMAL', 'ordinary callers still use normal lead and alert processing with demo check enabled', async () => {
    const demoNumber = '+13185558267';
    const restoreEnv = overrideEnv({
      TT_DEMO_NUMBER: demoNumber,
      DEMO_CHECK_FROM_NUMBER: '+13183746366'
    });
    try {
      resetState({ twilio_number: demoNumber });
      state.mailEnabled = true;
      const result = await runWebhook(callPayload({
        callId: 'retell-demo-line-normal-caller',
        callSid: 'CA_DEMO_LINE_NORMAL',
        caller: '+13185550123'
      }));
      return result.statusCode === 200 && result.body === 'ok' &&
        state.saves === 1 && state.convos.size === 1 &&
        state.leads.length === 1 && state.ownerAlerts.length === 1 &&
        state.emails.length === 1 &&
        !state.kv.has(`demo-line-check-call/${new Date().toISOString().slice(0, 10)}`);
    } finally {
      restoreEnv();
    }
  });

  await test('T-WEBHOOK-PERSIST-CONSENT', 'analyzed call saves extracted lead, consent, alerts, board link, and worker call', async () => {
    resetState();
    state.mailEnabled = true;
    let workerUrl = '';
    let workerBody = '';
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      workerUrl = String(url);
      workerBody = options.body;
      const saved = state.convos.get(convoKey(state.client.id, '+13185550123'));
      state.workerSawConsent = !!(saved && saved.sms_consent && saved.sms_consent.method === 'verbal-ai');
      state.workerCalls.push({ url: workerUrl, body: workerBody });
      return { ok: true, status: 200 };
    };
    try {
      const payload = callPayload({
        callId: 'retell-call-consent',
        callSid: 'CA_RETELL_CONSENT',
        fields: { text_consent: true }
      });
      const result = await runWebhook(payload, {
        base64: true,
        rawUrl: 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/retell-webhook'
      });
      const convo = state.convos.get(convoKey(state.client.id, '+13185550123'));
      const consent = convo && convo.sms_consent;
      const alertBody = state.ownerAlerts[0] && state.ownerAlerts[0].body;
      const shortBoardUrl = links.boardShortUrl(state.client).replace(/^https:\/\//, '');
      const fullBoardUrl = links.boardShortUrl(state.client);
      const form = new URLSearchParams(workerBody);
      return result.statusCode === 200 && state.saves === 1 &&
        convo.name === 'Alex Smith' && convo.service === 'Burst pipe repair' &&
        convo.address === '123 Oak St' && convo.urgency === 'urgent' &&
        convo.summary === 'Caller needs a burst pipe repair.' &&
        convo.messages.some(message => message.direction === 'in' &&
          message.body === '[AI call] Caller needs a burst pipe repair.' &&
          message.call_sid === 'CA_RETELL_CONSENT' && message.voice_only === true) &&
        consent.method === 'verbal-ai' && consent.call_sid === 'CA_RETELL_CONSENT' &&
        consent.retell_call_id === 'retell-call-consent' &&
        consent.number === state.client.twilio_number &&
        consent.script_version === 'ai-2026-12-16' &&
        !!convo.written_consent_at && convo.written_consent_source === 'voice-call' &&
        convo.written_consent_call_sid === 'CA_RETELL_CONSENT' &&
        alertBody === `Handled URGENT: Alex Smith\nBurst pipe repair\nCall (318) 555-0123\n123 Oak St\nCb After 5 PM\nBoard: ${shortBoardUrl}` &&
        state.emails.length === 1 &&
        state.emails[0].text.startsWith('New AI-call lead - Alex Smith\nNext step: Call Alex now') &&
        state.emails[0].text.includes('Caller: Alex Smith\nService: Burst pipe repair\nUrgency: Urgent\nCall: (318) 555-0123\nAddress: 123 Oak St') &&
        state.emails[0].text.includes('Preferred callback time: After 5 PM') &&
        state.emails[0].text.includes(`Lead Board: ${fullBoardUrl}`) &&
        state.emails[0].html.includes('Call Alex - (318) 555-0123') && state.emails[0].html.includes('Map') &&
        workerUrl === 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/voice-texter-background' &&
        form.get('secret') === 'qa-internal-secret' &&
        form.get('callSid') === 'CA_RETELL_CONSENT' &&
        state.workerSawConsent;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-WEBHOOK-VOICE-LEAD', 'non-spam AI calls create qualified voice leads with extracted fields', async () => {
    resetState();
    const result = await runWebhook(callPayload({
      callId: 'retell-call-voice-lead',
      fields: { text_consent: false }
    }));
    const convo = state.convos.get(convoKey(state.client.id, '+13185550123'));
    const record = state.leads[0];
    const board = await boardEntriesFor(state.client.id);
    return result.statusCode === 200 && state.leads.length === 1 &&
      record.clientId === state.client.id && record.phone === '+13185550123' &&
      record.lead.client_id === state.client.id &&
      record.lead.customer_phone === '+13185550123' &&
      record.lead.name === 'Alex Smith' &&
      record.lead.service === 'Burst pipe repair' &&
      record.lead.urgency === 'urgent' &&
      record.lead.address === '123 Oak St' &&
      record.lead.status === 'active' &&
      record.lead.summary === 'Caller needs a burst pipe repair.' &&
      record.lead.created_at === convo.created_at &&
      record.lead.channel === 'voice' &&
      record.lead.retell_call_id === 'retell-call-voice-lead' &&
      board.length === 1 && board[0].qualified === true && board[0].outcome === null;
  });

  await test('T-WEBHOOK-CORRECTED-CALLBACK', 'a corrected callback number and preferred service time replace caller ID in the board and alert', async () => {
    resetState();
    state.mailEnabled = true;
    const result = await runWebhook(callPayload({
      callId: 'retell-call-corrected-callback',
      fields: {
        callback_number: '3185550188',
        preferred_service_time: 'Tomorrow afternoon',
        callback_time: 'Before 5 PM',
        text_consent: false
      }
    }));
    const record = state.leads[0];
    const board = await boardEntriesFor(state.client.id);
    return result.statusCode === 200 &&
      record.phone === '+13185550188' &&
      record.lead.customer_phone === '+13185550188' &&
      record.lead.preferred_service_time === 'Tomorrow afternoon' &&
      board[0].phone === '+13185550188' &&
      board[0].preferred_service_time === 'Tomorrow afternoon' &&
      state.ownerAlerts[0].body.includes('Call (318) 555-0188') &&
      state.ownerAlerts[0].body.includes('Svc Tomorrow afternoon') &&
      state.emails[0].text.includes('Call: (318) 555-0188') &&
      state.emails[0].text.includes('Preferred service time: Tomorrow afternoon');
  });

  await test('T-WEBHOOK-NOTIFICATION-PREFERENCES', 'owner SMS and email include only captured preference fields', async () => {
    const cases = [
      { fields: { callback_time: 'After 5', preferred_service_time: 'Tomorrow AM' }, sms: ['Svc ', 'Cb '], email: ['Preferred service time:', 'Preferred callback time:'] },
      { fields: { callback_time: 'After 5' }, sms: ['Cb '], email: ['Preferred callback time:'], omit: ['Svc ', 'Preferred service time:'] },
      { fields: { preferred_service_time: 'Tomorrow AM' }, sms: ['Svc '], email: ['Preferred service time:'], omit: ['Cb ', 'Preferred callback time:'] },
      { fields: {}, sms: [], email: [], omit: ['Svc ', 'Cb ', 'Preferred service time:', 'Preferred callback time:'] }
    ];
    for (let index = 0; index < cases.length; index++) {
      resetState();
      state.mailEnabled = true;
      const spec = cases[index];
      const result = await runWebhook(callPayload({
        callId: `retell-notification-preferences-${index}`,
        fields: Object.assign({
          callback_time: '',
          preferred_service_time: '',
          text_consent: false
        }, spec.fields)
      }));
      const sms = state.ownerAlerts[0] && state.ownerAlerts[0].body;
      const email = state.emails[0] && state.emails[0].text;
      if (result.statusCode !== 200 || !sms || !email ||
          spec.sms.some(label => !sms.includes(label)) ||
          spec.email.some(label => !email.includes(label)) ||
          (spec.omit || []).some(label => sms.includes(label) || email.includes(label))) return false;
    }
    return true;
  });

  await test('T-WEBHOOK-SMS-DISABLED-CONSENT', 'voice-only contractors never invoke the text worker even if analysis says consent was given', async () => {
    resetState(Object.assign(clientBase(), { sms_disabled: true }));
    let workerCalls = 0;
    const oldFetch = global.fetch;
    global.fetch = async () => {
      workerCalls++;
      return { ok: true, status: 200 };
    };
    try {
      const result = await runWebhook(callPayload({
        callId: 'retell-sms-disabled-consent',
        fields: { text_consent: true }
      }));
      const convo = state.convos.get(convoKey(state.client.id, '+13185550123'));
      return result.statusCode === 200 && convo && convo.sms_consent &&
        workerCalls === 0 && state.workerCalls.length === 0;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-WEBHOOK-HIDDEN-CALLER-CONSENT', 'hidden caller ID saves the lead and alerts without invoking the text worker', async () => {
    resetState();
    state.mailEnabled = true;
    const caller = '+266696687';
    let fetchCalls = 0;
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      fetchCalls++;
      state.workerCalls.push({ url: String(url), body: options.body });
      return { ok: true, status: 200 };
    };
    try {
      const result = await runWebhook(callPayload({
        callId: 'retell-call-hidden-caller',
        caller,
        fields: { callback_number: '318 555 0123', text_consent: true }
      }));
      const leadPhone = '+13185550123';
      const convo = state.convos.get(convoKey(state.client.id, leadPhone));
      const alertBody = state.ownerAlerts[0] && state.ownerAlerts[0].body;
      const shortBoardUrl = links.boardShortUrl(state.client).replace(/^https:\/\//, '');
      const fullBoardUrl = links.boardShortUrl(state.client);
      return result.statusCode === 200 && state.saves === 1 &&
        convo && convo.customer_phone === leadPhone &&
        convo && convo.name === 'Alex Smith' && convo.service === 'Burst pipe repair' &&
        state.ownerAlerts.length === 1 && state.ownerAlerts[0].meta.customer_phone === leadPhone &&
        alertBody.includes('Call (318) 555-0123') &&
        alertBody.endsWith(shortBoardUrl) &&
        state.emails.length === 1 &&
        state.emails[0].text.includes(`Lead Board: ${fullBoardUrl}`) &&
        fetchCalls === 0 && state.workerCalls.length === 0;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-WEBHOOK-HIDDEN-CALLER-NO-CALLBACK', 'hidden caller without a spoken number is saved under a stable hidden key and identified in alerts', async () => {
    resetState();
    state.mailEnabled = true;
    const caller = '+266696687';
    const callId = 'retell-call-hidden-no-number';
    const result = await runWebhook(callPayload({
      callId,
      caller,
      fields: { caller_name: '', callback_number: '', text_consent: true }
    }));
    const leadPhone = `hidden-${callId}`;
    const convo = state.convos.get(convoKey(state.client.id, leadPhone));
    const alertBody = state.ownerAlerts[0] && state.ownerAlerts[0].body;
    return result.statusCode === 200 &&
      convo && convo.customer_phone === leadPhone &&
      state.ownerAlerts[0].meta.customer_phone === leadPhone &&
      alertBody.includes('Call No callback number') &&
      state.emails[0].subject.endsWith(leadPhone) &&
      state.workerCalls.length === 0;
  });

  await test('T-BOARD-SLUG-AND-REDIRECT', 'board slug is deterministic and redirects to the full board URL with no-store', async () => {
    const demo = Object.assign(clientBase(), {
      id: 'demo-ridgeline',
      business_name: 'Acadiana Plumbing & HVAC',
      board_token: 'demo-board-token'
    });
    const slug = links.boardSlug(demo);
    resetState(demo);
    const originalBoardUrl = links.boardUrl;
    links.boardUrl = originals.boardUrl;
    try {
      const boardLink = fresh('../../netlify/functions/board-link.js');
      const found = await boardLink.handler({ queryStringParameters: { slug } });
      const foundFromPath = await boardLink.handler({
        path: `/b/${slug}`,
        queryStringParameters: {}
      });
      const foundFromRawUrl = await boardLink.handler({
        path: '/.netlify/functions/board-link',
        rawUrl: `https://tradetoolsmith.com/b/${slug}`,
        queryStringParameters: {}
      });
      const missing = await boardLink.handler({ queryStringParameters: { slug: `wrong-${slug}` } });
      const expectedUrl = originals.boardUrl(demo);
      const strongSlug = links.boardSlugStrong(demo);
      const foundStrong = await boardLink.handler({ queryStringParameters: { slug: strongSlug } });
      return /^acadiana-[a-z0-9]{6}$/.test(slug) &&
        /^acadiana-[a-z0-9]{12}$/.test(strongSlug) &&
        slug === links.boardSlug(Object.assign({}, demo)) &&
        links.boardShortUrl(demo) === `https://tradetoolsmith.com/b/${strongSlug}` &&
        foundStrong.statusCode === 302 &&
        foundStrong.headers.Location === expectedUrl &&
        found.statusCode === 302 &&
        found.headers.Location === expectedUrl &&
        foundFromPath.statusCode === 302 &&
        foundFromPath.headers.Location === expectedUrl &&
        foundFromRawUrl.statusCode === 302 &&
        foundFromRawUrl.headers.Location === expectedUrl &&
        found.headers['Cache-Control'] === 'no-store' &&
        missing.statusCode === 404 &&
        missing.headers['Cache-Control'] === 'no-store' &&
        missing.body === 'Link not found';
    } finally {
      links.boardUrl = originalBoardUrl;
    }
  });

  await test('T-BOARD-LINK-OVERRIDE', 'boardShortUrl uses a configured board link and falls back for blank values', async () => {
    const client = Object.assign(clientBase(), {
      board_token: 'configured-board-token',
      board_link: 'https://tradetoolsmith.com/b/combined-board'
    });
    return links.boardShortUrl(client) === client.board_link &&
      links.boardShortUrl(Object.assign({}, client, { board_link: '  ' })) ===
        `https://tradetoolsmith.com/b/${links.boardSlugStrong(client)}`;
  });

  await test('T-BOARD-COMBINED', 'combined board tags and sorts source entries and computes aggregate stats', async () => {
    const now = Date.now();
    const timestamp = minutesAgo => new Date(now - minutesAgo * 60000).toISOString();
    const primary = Object.assign(clientBase(), {
      id: 'tt-support',
      board_token: 'support-board-token',
      board_label: 'Support',
      board_merge: ['tt-sales', 'demo-ridgeline', 'tt-sales', 'tt-support', 'missing-client']
    });
    const sales = Object.assign(clientBase(), { id: 'tt-sales', board_label: 'Sales' });
    const demo = Object.assign(clientBase(), { id: 'demo-ridgeline', board_label: 'Demo' });
    resetState(primary);
    state.kv.set('clients/tt-support', primary);
    state.kv.set('clients/tt-sales', sales);
    state.kv.set('clients/demo-ridgeline', demo);
    const sharedPhone = '+13185550123';
    const entry = (phone, minutesAgo, extra = {}) => Object.assign({
      phone,
      name: 'Lead',
      service: 'Repair',
      urgency: 'routine',
      status: 'active',
      summary: null,
      address: null,
      updated_at: timestamp(minutesAgo),
      qualified: false,
      outcome: null,
      acked: false,
      messages: []
    }, extra);
    const entries = {
      'tt-support': [entry(sharedPhone, 3), entry('+13185550124', 1)],
      'tt-sales': [entry(sharedPhone, 2, { status: 'closed', outcome: 'booked' })],
      'demo-ridgeline': [entry('+13185550125', 0)]
    };
    const loadCalls = [];
    const originalLoad = store.loadBoardEntries;
    store.loadBoardEntries = async id => {
      loadCalls.push(id);
      return clone(entries[id] || []);
    };
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: primary.id, token: primary.board_token }
      });
      const body = JSON.parse(result.body);
      return result.statusCode === 200 &&
        body.leads.length === 4 &&
        body.leads.map(lead => lead.updated_at).join('|') === entries['demo-ridgeline'].concat(
          entries['tt-support'][1], entries['tt-sales'][0], entries['tt-support'][0]
        ).map(lead => lead.updated_at).join('|') &&
        body.leads.every(lead => lead.client_id && lead.source) &&
        body.leads.find(lead => lead.client_id === 'tt-support').source === 'Support' &&
        body.leads.find(lead => lead.client_id === 'tt-sales').source === 'Sales' &&
        body.leads.find(lead => lead.client_id === 'demo-ridgeline').source === 'Demo' &&
        body.leads.filter(lead => lead.phone === sharedPhone).length === 2 &&
        body.leads.find(lead => lead.client_id === 'tt-support' && lead.phone === sharedPhone).source === 'Support' &&
        body.leads.find(lead => lead.client_id === 'tt-sales' && lead.phone === sharedPhone).source === 'Sales' &&
        body.stats.total === 4 && body.stats.week === 4 && body.stats.booked === 1 && body.stats.active === 3 &&
        loadCalls.join('|') === 'tt-support|tt-sales|demo-ridgeline';
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  await test('T-BOARD-DEFAULT-SOURCE', 'board without merge keeps single-client stats and emits a null source without a label', async () => {
    const client = Object.assign(clientBase(), { id: 'tt-support', board_token: 'support-board-token' });
    resetState(client);
    state.kv.set('clients/tt-support', client);
    const updatedAt = new Date().toISOString();
    const entry = {
      phone: '+13185550123', name: 'Lead', status: 'active', updated_at: updatedAt,
      outcome: null, messages: []
    };
    const originalLoad = store.loadBoardEntries;
    store.loadBoardEntries = async id => id === client.id ? [clone(entry)] : [];
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: client.id, token: client.board_token }
      });
      const body = JSON.parse(result.body);
      return result.statusCode === 200 &&
        body.leads.length === 1 && body.leads[0].client_id === client.id && body.leads[0].source === null &&
        body.stats.total === 1 && body.stats.week === 1 && body.stats.booked === 0 && body.stats.active === 1;
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  await test('T-BOARD-OUTCOME-HISTORY-BOOKED', 'board booked stats include archived and current bookings', async () => {
    const client = Object.assign(clientBase(), { id: 'tt-support', board_token: 'support-board-token' });
    resetState(client);
    state.kv.set('clients/' + client.id, client);
    const historyPhone = '+13185550123';
    const currentPhone = '+13185550124';
    const history = [{ outcome: 'booked', outcome_at: new Date().toISOString() }];
    const sourceEntries = [
      {
        phone: historyPhone,
        convo: {
          customer_phone: historyPhone,
          name: 'Archived booking',
          status: 'active',
          updated_at: new Date().toISOString(),
          outcome: null,
          outcome_history: history,
          messages: []
        },
        lead: null
      },
      {
        phone: currentPhone,
        convo: {
          customer_phone: currentPhone,
          name: 'Current booking',
          status: 'closed',
          updated_at: new Date().toISOString(),
          outcome: 'booked',
          messages: []
        },
        lead: null
      }
    ];
    const entries = await originals.loadBoardEntries(client.id, {
      readBoardSnapshot: async () => null,
      listLeads: async () => sourceEntries,
      putJson: async () => {}
    });
    const originalLoad = store.loadBoardEntries;
    store.loadBoardEntries = async id => id === client.id ? clone(entries) : [];
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: client.id, token: client.board_token }
      });
      const body = JSON.parse(result.body);
      const archived = body.leads.find(lead => lead.phone === historyPhone);
      return result.statusCode === 200 &&
        body.stats.booked === 2 &&
        archived.outcome_history.length === 1 &&
        archived.outcome_history[0].outcome === 'booked';
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  await test('T-WEEKLY-REPORT-OUTCOME-HISTORY-BOOKED', 'weekly report counts history bookings only when they fall within the week', async () => {
    const client = Object.assign(clientBase(), { id: 'weekly-history-client' });
    const phone = '+13185550123';
    const now = Date.now();
    const convo = {
      customer_phone: phone,
      name: 'Weekly lead',
      service: 'Repair',
      urgency: 'routine',
      status: 'active',
      updated_at: new Date(now).toISOString(),
      outcome: null,
      outcome_history: [],
      messages: []
    };
    const originalListClients = store.listClients;
    const originalListConvos = store.listConvos;
    const originalMailEnabled = state.mailEnabled;
    const previousEmails = state.emails.slice();
    store.listClients = async () => [clone(client)];
    store.listConvos = async id => id === client.id ? [clone(convo)] : [];
    state.mailEnabled = true;
    state.emails.length = 0;
    try {
      const report = fresh('../../netlify/functions/weekly-report.js');
      convo.outcome_history = [{
        outcome: 'booked',
        outcome_at: new Date(now - 2 * 24 * 3600e3).toISOString()
      }];
      await report.handler({});
      const recentText = state.emails[0] && state.emails[0].text;

      state.emails.length = 0;
      convo.outcome_history = [{
        outcome: 'booked',
        outcome_at: new Date(now - 8 * 24 * 3600e3).toISOString()
      }];
      await report.handler({});
      const oldText = state.emails[0] && state.emails[0].text;
      return recentText && recentText.includes('Marked as booked jobs: 1') &&
        oldText && !oldText.includes('Marked as booked jobs:');
    } finally {
      store.listClients = originalListClients;
      store.listConvos = originalListConvos;
      state.mailEnabled = originalMailEnabled;
      state.emails.splice(0, state.emails.length, ...previousEmails);
      delete require.cache[require.resolve('../../netlify/functions/weekly-report.js')];
    }
  });

  await test('T-BOARD-MERGED-CLIENT-ISOLATION', 'a merged client board still shows only that client’s own leads', async () => {
    const sales = Object.assign(clientBase(), { id: 'tt-sales', board_token: 'sales-board-token', board_label: 'Sales' });
    resetState(sales);
    state.kv.set('clients/tt-sales', sales);
    const originalLoad = store.loadBoardEntries;
    const loadCalls = [];
    store.loadBoardEntries = async id => {
      loadCalls.push(id);
      return [{ phone: '+13185550124', updated_at: new Date().toISOString(), outcome: null, status: 'active' }];
    };
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: sales.id, token: sales.board_token }
      });
      const body = JSON.parse(result.body);
      return result.statusCode === 200 && body.leads.length === 1 &&
        body.leads[0].client_id === sales.id && body.leads[0].source === 'Sales' &&
        loadCalls.join('|') === 'tt-sales';
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  await test('T-BOARD-MERGED-COLD-REBUILD', 'merged client without a snapshot rebuilds and persists entries once', async () => {
    const primary = Object.assign(clientBase(), {
      id: 'tt-support',
      board_token: 'support-board-token',
      board_merge: ['tt-sales']
    });
    const sales = Object.assign(clientBase(), {
      id: 'tt-sales',
      business_name: 'Sales Business'
    });
    resetState(primary);
    state.kv.set('clients/tt-support', primary);
    state.kv.set('clients/tt-sales', sales);
    const writes = [];
    const originalLoad = store.loadBoardEntries;
    store.loadBoardEntries = async id => {
      if (id === primary.id) {
        return [{ phone: '+13185550123', status: 'active', updated_at: new Date().toISOString(), outcome: null }];
      }
      return originals.loadBoardEntries(id, {
        readBoardSnapshot: async requestedId => requestedId === 'tt-sales' ? null : null,
        listLeads: async requestedId => requestedId === 'tt-sales' ? [{
          phone: '+13185550124',
          convo: {
            name: 'Sales Lead',
            service: 'Repair',
            urgency: 'routine',
            status: 'active',
            summary: 'Sales lead summary',
            address: '1 Main St',
            updated_at: new Date().toISOString(),
            messages: [{ direction: 'in', body: 'Hello', at: new Date().toISOString() }]
          },
          lead: null
        }] : [],
        putJson: async (key, value) => writes.push({ key, value: clone(value) })
      });
    };
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: primary.id, token: primary.board_token }
      });
      const body = JSON.parse(result.body);
      return result.statusCode === 200 && body.leads.length === 2 &&
        body.leads.find(lead => lead.client_id === 'tt-sales').source === sales.business_name &&
        body.leads.find(lead => lead.client_id === 'tt-sales').name === 'Sales Lead' &&
        writes.length === 1 && writes[0].key === 'board/tt-sales' &&
        Object.keys(writes[0].value.entries).length === 1;
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  await test('T-PAYMENT-TRIGGER-NON-FOUNDING', 'non-founding clients do not trigger payment emails or SMS', async () => {
    const client = Object.assign(clientBase(), { terms: 'standard', sms_disabled: true });
    resetState(client);
    state.mailEnabled = true;
    await fresh('../../netlify/functions/lead-outcome.js').triggerPaymentCheck(client, {
      outcome: 'booked',
      name: 'First lead'
    });
    return state.sms.length === 0 && state.emails.length === 0 &&
      !client.payment_triggered_at && !state.kv.has('clients/' + client.id);
  });

  await test('T-PAYMENT-TRIGGER-EMAIL-FAILURE', 'founder email still sends when the owner email fails', async () => {
    const client = Object.assign(clientBase(), { terms: 'founding' });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    const originalSend = mail.send;
    const originalError = console.error;
    const attempts = [];
    mail.send = async message => {
      attempts.push(clone(message));
      if (message.to === client.owner_email) throw new Error('mock owner email failure');
      state.emails.push(clone(message));
      return { ok: true };
    };
    console.error = () => {};
    try {
      await fresh('../../netlify/functions/lead-outcome.js').triggerPaymentCheck(client, {
        outcome: 'booked',
        name: 'First lead'
      });
      return attempts.length === 2 && attempts[0].to === 'founder@example.com' &&
        attempts[1].to === client.owner_email && state.emails.length === 1 &&
        state.emails[0].to === 'founder@example.com';
    } finally {
      mail.send = originalSend;
      console.error = originalError;
      restoreEnv();
    }
  });

  await test('T-PAYMENT-TRIGGER-FOUNDER-RECIPIENT', 'founder email falls back to OWNER_EMAIL', async () => {
    const client = Object.assign(clientBase(), { terms: 'founding', sms_disabled: true });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: null, OWNER_EMAIL: 'founder@example.com' });
    try {
      await fresh('../../netlify/functions/lead-outcome.js').triggerPaymentCheck(client, {
        outcome: 'booked',
        name: 'First lead'
      });
      return state.sms.length === 0 && state.emails.length === 2 &&
        state.emails.some(email => email.to === 'founder@example.com' &&
          email.subject === `PAYMENT TRIGGER: ${client.business_name} booked their first job`);
    } finally {
      restoreEnv();
    }
  });

  await test('T-LEAD-OUTCOME-MERGED-CLIENT', 'lead_client in board_merge applies outcome to that client’s lead', async () => {
    const primary = Object.assign(clientBase(), {
      id: 'tt-support', board_token: 'support-board-token', board_merge: ['tt-sales']
    });
    const sales = Object.assign(clientBase(), { id: 'tt-sales', board_token: 'sales-board-token' });
    resetState(primary);
    store.listClients = async () => [clone(primary), clone(sales)];
    const phone = '+13185550123';
    const primaryLeadKey = `leads/${primary.id}/${encodeURIComponent(phone)}`;
    const salesLeadKey = `leads/${sales.id}/${encodeURIComponent(phone)}`;
    state.kv.set(primaryLeadKey, { outcome: null });
    state.kv.set(salesLeadKey, { outcome: null });
    state.convos.set(convoKey(primary.id, phone), { status: 'active', outcome: null });
    state.convos.set(convoKey(sales.id, phone), { status: 'active', outcome: null });
    try {
      const handler = fresh('../../netlify/functions/lead-outcome.js').handler;
      const getRes = await handler({
        httpMethod: 'GET',
        queryStringParameters: {
          client: primary.id, token: primary.board_token, lead_client: sales.id,
          phone, outcome: 'lost'
        }
      });
      if (getRes.statusCode !== 200 || state.kv.get(salesLeadKey).outcome !== null) return false;
      const result = await handler({
        httpMethod: 'POST',
        queryStringParameters: {
          client: primary.id, token: primary.board_token, lead_client: sales.id,
          phone, outcome: 'lost', json: '1'
        }
      });
      return result.statusCode === 200 &&
        state.kv.get(salesLeadKey).outcome === 'lost' &&
        state.kv.get(primaryLeadKey).outcome === null &&
        state.convos.get(convoKey(sales.id, phone)).outcome === 'lost' &&
        state.convos.get(convoKey(primary.id, phone)).outcome === null;
    } finally {
      store.listClients = originals.listClients;
    }
  });

  await test('T-LEAD-OUTCOME-REJECT-UNMERGED', 'lead_client outside board_merge returns 403 without writes', async () => {
    const primary = Object.assign(clientBase(), {
      id: 'tt-support', board_token: 'support-board-token', board_merge: ['tt-sales']
    });
    const sales = Object.assign(clientBase(), { id: 'tt-sales', board_token: 'sales-board-token' });
    const demo = Object.assign(clientBase(), { id: 'demo-ridgeline', board_token: 'demo-board-token' });
    resetState(primary);
    store.listClients = async () => [clone(primary), clone(sales), clone(demo)];
    const phone = '+13185550123';
    const key = `leads/${demo.id}/${encodeURIComponent(phone)}`;
    state.kv.set(key, { outcome: null });
    state.convos.set(convoKey(demo.id, phone), { status: 'active', outcome: null });
    const before = JSON.stringify([...state.kv.entries()]);
    try {
      const result = await fresh('../../netlify/functions/lead-outcome.js').handler({
        queryStringParameters: {
          client: primary.id, token: primary.board_token, lead_client: demo.id,
          phone, outcome: 'lost', json: '1'
        }
      });
      return result.statusCode === 403 && JSON.stringify([...state.kv.entries()]) === before &&
        state.saves === 0 && state.convos.get(convoKey(demo.id, phone)).outcome === null;
    } finally {
      store.listClients = originals.listClients;
    }
  });

  await test('T-LEAD-OUTCOME-DEFAULT', 'missing lead_client applies outcome to the authenticated board client', async () => {
    const primary = Object.assign(clientBase(), {
      id: 'tt-support', board_token: 'support-board-token', board_merge: ['tt-sales']
    });
    const sales = Object.assign(clientBase(), { id: 'tt-sales', board_token: 'sales-board-token' });
    resetState(primary);
    store.listClients = async () => [clone(primary), clone(sales)];
    const phone = '+13185550123';
    const primaryLeadKey = `leads/${primary.id}/${encodeURIComponent(phone)}`;
    const salesLeadKey = `leads/${sales.id}/${encodeURIComponent(phone)}`;
    state.kv.set(primaryLeadKey, { outcome: null });
    state.kv.set(salesLeadKey, { outcome: null });
    state.convos.set(convoKey(primary.id, phone), { status: 'active', outcome: null });
    state.convos.set(convoKey(sales.id, phone), { status: 'active', outcome: null });
    try {
      const result = await fresh('../../netlify/functions/lead-outcome.js').handler({
        httpMethod: 'POST',
        queryStringParameters: { client: primary.id, token: primary.board_token, phone, outcome: 'lost', json: '1' }
      });
      return result.statusCode === 200 &&
        state.kv.get(primaryLeadKey).outcome === 'lost' &&
        state.kv.get(salesLeadKey).outcome === null &&
        state.convos.get(convoKey(primary.id, phone)).outcome === 'lost' &&
        state.convos.get(convoKey(sales.id, phone)).outcome === null;
    } finally {
      store.listClients = originals.listClients;
    }
  });

  await test('T-LEAD-OUTCOME-VOICE-FOUNDING-PAYMENT', 'booking a voice lead triggers founding emails once without SMS', async () => {
    const client = Object.assign(clientBase(), {
      id: 'voice-founding-client',
      terms: 'founding',
      owner_email: 'contractor@example.com'
    });
    resetState(client);
    state.mailEnabled = true;
    const restoreEnv = overrideEnv({ OWNER_SMS_EMAIL: 'founder@example.com', OWNER_EMAIL: null });
    const originalListClients = store.listClients;
    try {
      const webhookResult = await runWebhook(callPayload({
        callId: 'retell-founding-voice-lead',
        fields: { text_consent: false }
      }));
      const phone = '+13185550123';
      const lead = state.kv.get(`leads/${client.id}/${encodeURIComponent(phone)}`);
      store.listClients = async () => [clone(state.kv.get('clients/' + client.id) || client)];
      const event = {
        queryStringParameters: {
          client: client.id,
          token: client.board_token,
          phone,
          outcome: 'booked',
          json: '1'
        }
      };
      const outcomeResult = await fresh('../../netlify/functions/lead-outcome.js').handler(event);
      const repeatedResult = await fresh('../../netlify/functions/lead-outcome.js').handler(event);
      const paymentEmails = state.emails.filter(email =>
        email.subject === 'Your first booked job through Trade Toolsmith' ||
        email.subject.startsWith('PAYMENT TRIGGER:')
      );
      return webhookResult.statusCode === 200 && lead && lead.channel === 'voice' &&
        outcomeResult.statusCode === 200 && repeatedResult.statusCode === 200 &&
        state.kv.get(`leads/${client.id}/${encodeURIComponent(phone)}`).outcome === 'booked' &&
        state.kv.get('clients/' + client.id).payment_triggered_at &&
        paymentEmails.length === 2 &&
        paymentEmails.some(email => email.to === client.owner_email) &&
        paymentEmails.some(email => email.to === 'founder@example.com') &&
        state.sms.length === 0;
    } finally {
      store.listClients = originalListClients;
      restoreEnv();
    }
  });

  await test('T-WEBHOOK-BOARD-LINK', 'Retell owner alert uses the configured combined-board link', async () => {
    resetState();
    state.client.board_link = 'https://tradetoolsmith.com/b/combined-board';
    const result = await runWebhook(callPayload({
      callId: 'retell-call-board-link',
      fields: { text_consent: false }
    }));
    return result.statusCode === 200 && state.ownerAlerts.length === 1 &&
      state.ownerAlerts[0].body.includes('tradetoolsmith.com/b/combined-board');
  });

  await test('T-WEBHOOK-IDEMPOTENCY', 'duplicate analyzed call is acknowledged without repeated writes or alerts', async () => {
    resetState();
    state.mailEnabled = true;
    const payload = callPayload({ callId: 'retell-call-duplicate', fields: { text_consent: false } });
    const first = await runWebhook(payload);
    const savesAfterFirst = state.saves;
    const alertCount = state.ownerAlerts.length;
    const emailCount = state.emails.length;
    const second = await runWebhook(payload);
    return first.statusCode === 200 && second.statusCode === 200 && second.body === 'duplicate' &&
      state.saves === savesAfterFirst && state.ownerAlerts.length === alertCount &&
      state.emails.length === emailCount;
  });

  await test('T-WEBHOOK-CLIENT-MATCH', 'metadata client_id must match the client found by called number', async () => {
    resetState();
    const result = await runWebhook(callPayload({ clientId: 'some-other-client' }));
    return result.statusCode === 404 && state.claims.length === 0 && state.saves === 0 &&
      state.ownerAlerts.length === 0;
  });

  await test('T-WEBHOOK-SPAM', 'spam calls are saved but do not alert owner or invoke the worker', async () => {
    resetState();
    state.mailEnabled = true;
    const previousOutcomeAt = '2026-01-01T12:00:00.000Z';
    state.convos.set(convoKey(state.client.id, '+13185550123'), {
      client_id: state.client.id,
      customer_phone: '+13185550123',
      status: 'closed',
      outcome: 'booked',
      outcome_at: previousOutcomeAt,
      outcome_history: [],
      messages: [],
      created_at: '2026-01-01T11:00:00.000Z'
    });
    const result = await runWebhook(callPayload({
      callId: 'retell-spam-call',
      fields: { is_spam: true, text_consent: false }
    }));
    const convo = state.convos.get(convoKey(state.client.id, '+13185550123'));
    return result.statusCode === 200 && state.saves === 1 &&
      state.convos.has(convoKey(state.client.id, '+13185550123')) &&
      state.leads.length === 0 && convo.outcome === 'booked' &&
      convo.outcome_at === previousOutcomeAt && convo.status === 'closed' &&
      convo.outcome_history.length === 0 &&
      state.ownerAlerts.length === 0 && state.emails.length === 0 && state.workerCalls.length === 0;
  });

  await test('T-WEBHOOK-RETURNING-CALLER-OUTCOME-RESET', 'returning callers archive the previous outcome and reopen the board lead', async () => {
    resetState();
    const previousOutcomeAt = '2026-01-01T12:00:00.000Z';
    state.convos.set(convoKey(state.client.id, '+13185550123'), {
      client_id: state.client.id,
      customer_phone: '+13185550123',
      status: 'closed',
      outcome: 'booked',
      outcome_at: previousOutcomeAt,
      outcome_history: [],
      messages: [],
      created_at: '2026-01-01T11:00:00.000Z'
    });
    const result = await runWebhook(callPayload({
      callId: 'retell-returning-caller',
      fields: { text_consent: false }
    }));
    const convo = state.convos.get(convoKey(state.client.id, '+13185550123'));
    const board = await boardEntriesFor(state.client.id);
    return result.statusCode === 200 && state.saves === 1 &&
      convo.outcome === null && convo.outcome_at === null && convo.status === 'active' &&
      convo.outcome_history.length === 1 &&
      convo.outcome_history[0].outcome === 'booked' &&
      convo.outcome_history[0].outcome_at === previousOutcomeAt &&
      board.length === 1 && board[0].qualified === true && board[0].outcome === null;
  });

  await test('T-WEBHOOK-LEAD-SAVE-FAILURE', 'lead persistence failure clears dedup so Retell can retry safely', async () => {
    resetState();
    state.mailEnabled = true;
    const originalSaveLead = store.saveLead;
    const originalError = console.error;
    store.saveLead = async () => { throw new Error('mock lead save failure'); };
    console.error = () => {};
    try {
      const payload = callPayload({
        callId: 'retell-lead-save-failure',
        fields: { text_consent: false }
      });
      const first = await runWebhook(payload);
      const cleared = !state.seen.has('retell-seen/retell-lead-save-failure');
      const alertsBeforeRetry = state.ownerAlerts.length;
      const emailsBeforeRetry = state.emails.length;
      store.saveLead = originalSaveLead;
      const retry = await runWebhook(payload);
      return first.statusCode === 500 && cleared &&
        alertsBeforeRetry === 0 && emailsBeforeRetry === 0 &&
        retry.statusCode === 200 &&
        state.leads.length === 1 && state.ownerAlerts.length === 1 &&
        state.emails.length === 1;
    } finally {
      store.saveLead = originalSaveLead;
      console.error = originalError;
    }
  });

  await test('T-STORE-OUTCOME-RESET', 'saveConvo preserves an explicitly archived outcome reset', async () => {
    const storePath = require.resolve('../../netlify/lib/store');
    const blobsPath = require.resolve('@netlify/blobs');
    const originalStoreModule = require.cache[storePath];
    const originalBlobsModule = require.cache[blobsPath];
    const records = new Map();
    const memoryStore = {
      async get(key) {
        return records.has(key) ? clone(records.get(key)) : null;
      },
      async setJSON(key, value, options = {}) {
        if (options.onlyIfNew && records.has(key)) return { modified: false };
        records.set(key, clone(value));
        return { modified: true };
      },
      async delete(key) {
        records.delete(key);
      }
    };
    const mockBlobsModule = new Module(blobsPath);
    mockBlobsModule.filename = blobsPath;
    mockBlobsModule.loaded = true;
    mockBlobsModule.exports = { getStore: () => memoryStore };
    require.cache[blobsPath] = mockBlobsModule;
    delete require.cache[storePath];
    try {
      const isolatedStore = require('../../netlify/lib/store');
      const clientId = 'outcome-reset-client';
      const phone = '+13185550123';
      const previousOutcomeAt = '2026-01-01T12:00:00.000Z';
      const original = {
        client_id: clientId,
        customer_phone: phone,
        status: 'active',
        outcome: null,
        outcome_at: null,
        messages: [],
        created_at: '2026-01-01T11:00:00.000Z'
      };
      await isolatedStore.saveConvo(clientId, phone, original);
      const ownerOutcome = Object.assign({}, original, {
        status: 'closed',
        outcome: 'booked',
        outcome_at: previousOutcomeAt
      });
      await isolatedStore.saveConvo(clientId, phone, ownerOutcome);
      await isolatedStore.saveConvo(clientId, phone, original);
      const afterStaleSave = await isolatedStore.getConvo(clientId, phone);
      const reopened = Object.assign({}, afterStaleSave, {
        status: 'active',
        outcome: null,
        outcome_at: null,
        outcome_history: [{ outcome: 'booked', outcome_at: previousOutcomeAt }],
        messages: afterStaleSave.messages.concat([
          { direction: 'in', body: '[AI call] New job', at: '2026-01-02T11:00:00.000Z' }
        ])
      });
      await isolatedStore.saveConvo(clientId, phone, reopened);
      const saved = await isolatedStore.getConvo(clientId, phone);
      return afterStaleSave.status === 'closed' && afterStaleSave.outcome === 'booked' &&
        saved.status === 'active' && saved.outcome === null && saved.outcome_at === null &&
        saved.outcome_history.length === 1 &&
        saved.outcome_history[0].outcome === 'booked' &&
        saved.outcome_history[0].outcome_at === previousOutcomeAt;
    } finally {
      delete require.cache[storePath];
      if (originalStoreModule) require.cache[storePath] = originalStoreModule;
      if (originalBlobsModule) require.cache[blobsPath] = originalBlobsModule;
      else delete require.cache[blobsPath];
    }
  });

  await test('T-WEBHOOK-EMERGENCY', 'emergency urgency prefixes the owner alert and falls back to job summary', async () => {
    resetState();
    const result = await runWebhook(callPayload({
      callId: 'retell-emergency-call',
      caller: '+13185550124',
      callSid: 'CA_RETELL_EMERGENCY',
      summary: '',
      fields: {
        caller_name: 'Jamie Doe',
        job_description: 'Gas leak',
        service_address: '44 Pine St',
        urgency: 'emergency',
        callback_time: '',
        text_consent: false
      }
    }));
    const convo = state.convos.get(convoKey(state.client.id, '+13185550124'));
    return result.statusCode === 200 &&
      convo.summary === 'Gas leak' &&
      state.ownerAlerts[0].body.startsWith('EMERGENCY handled: Jamie Doe\nGas leak') &&
      state.ownerAlerts[0].body.includes(links.boardShortUrl(state.client).replace(/^https:\/\//, ''));
  });

  await test('T-VOICE-ACTION-REQUEST-ORIGIN', 'press-2 worker invocation uses the request origin and saves consent first', async () => {
    resetState();
    let workerUrl = '';
    let workerOptions;
    let sawConsentBeforeFetch = false;
    const caller = '+13185550123';
    const callSid = 'CA_ACTION_DEPLOY_URL';
    const oldFetch = global.fetch;
    global.fetch = async (url, options) => {
      workerUrl = String(url);
      workerOptions = options;
      const saved = state.convos.get(convoKey(state.client.id, caller));
      sawConsentBeforeFetch = !!(saved && saved.sms_consent && saved.sms_consent.call_sid === callSid);
      return { ok: true, status: 200 };
    };
    try {
      const result = await fresh('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        rawUrl: 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/twilio-voice-action',
        body: new URLSearchParams({
          From: caller,
          To: state.client.twilio_number,
          Digits: '2',
          CallSid: callSid
        }).toString()
      });
      const form = new URLSearchParams(workerOptions.body);
      return result.statusCode === 200 &&
        workerUrl === 'https://ai-staging--tradetoolsmith-preview.netlify.app/.netlify/functions/voice-texter-background' &&
        sawConsentBeforeFetch &&
        form.get('callSid') === callSid &&
        form.get('secret') === 'qa-internal-secret';
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-WORKER-VERBAL-AI', 'verbal-AI consent sends the exact confirmation with service and call SID', async () => {
    const { result, sent, convo } = await runWorker('verbal-ai', 'CA_WORKER_AI', 'Burst pipe repair');
    return result.statusCode === 200 && sent.length === 1 &&
      sent[0].body === 'QA Remediation Plumbing: Thanks for calling! We got your request for burst pipe repair. Next: we will call you back soon. Reply here if it is urgent. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms' &&
      convo.messages.some(message => message.direction === 'out' && message.call_sid === 'CA_WORKER_AI');
  });

  await test('T-WORKER-JOB-CLEANUP', 'verbal-AI opener removes trailing punctuation and lowercases a sentence-style job', async () => {
    const { result, sent } = await runWorker('verbal-ai', 'CA_WORKER_JOB_CLEANUP', 'Hot water heater is leaking water everywhere.');
    return result.statusCode === 200 && sent.length === 1 &&
      sent[0].body === 'QA Remediation Plumbing: Thanks for calling! We got your request for hot water heater is leaking water everywhere. Next: we will call you back soon. Reply here if it is urgent. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms';
  });

  await test('T-WORKER-AC-JOB', 'verbal-AI opener preserves an initialism when the second character is uppercase', async () => {
    const { result, sent } = await runWorker('verbal-ai', 'CA_WORKER_AC_JOB', 'AC stopped blowing cold air');
    return result.statusCode === 200 && sent.length === 1 &&
      sent[0].body === 'QA Remediation Plumbing: Thanks for calling! We got your request for AC stopped blowing cold air. Next: we will call you back soon. Reply here if it is urgent. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms';
  });

  await test('T-WORKER-EMPTY-JOB', 'verbal-AI opener omits the job phrase when cleanup leaves it empty', async () => {
    const { result, sent } = await runWorker('verbal-ai', 'CA_WORKER_EMPTY_JOB', ' .!?;: ');
    return result.statusCode === 200 && sent.length === 1 &&
      sent[0].body === 'QA Remediation Plumbing: Thanks for calling! We got your request. Next: we will call you back soon. Reply here if it is urgent. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms';
  });

  await test('T-WORKER-LENGTH', 'verbal-AI confirmation stays within the worker SMS length limit', async () => {
    const { result, sent } = await runWorker('verbal-ai', 'CA_WORKER_LONG_JOB', 'Repair '.repeat(200));
    return result.statusCode === 200 && sent.length === 1 && sent[0].body.length === 425 &&
      sent[0].body.startsWith('QA Remediation Plumbing: Thanks for calling! We got your request for ') &&
      sent[0].body.endsWith('Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: tradetoolsmith.com/sms');
  });

  await test('T-WORKER-PRESS2', 'press-2 opener copy remains unchanged', async () => {
    const { result, sent } = await runWorker('ivr-keypress', 'CA_WORKER_PRESS2');
    return result.statusCode === 200 && sent.length === 1 &&
      sent[0].body === 'QA Remediation Plumbing: Sorry we missed you!\nNext: reply with what you need.\nMsg/data rates may apply. Reply HELP for help, STOP to opt out.';
  });

  await test('T-JOBBER-ADMIN-LINK', 'client-admin creates a stable link and reports missing or present Jobber credentials', async () => {
    resetState();
    const client = Object.assign(clientBase(), {
      id: 'jobber-admin-client',
      jobber_connected_at: 'previously-connected',
      jobber_account_name: 'Old Jobber Account'
    });
    state.kv.set('clients/' + client.id, client);
    const restoreEnv = overrideEnv({ ADMIN_SECRET: 'jobber-admin-test-secret' });
    const originalPut = store.putJson;
    let writes = 0;
    store.putJson = async (key, value) => {
      writes++;
      return originalPut(key, value);
    };
    try {
      const admin = fresh('../../netlify/functions/client-admin.js');
      const invoke = secret => admin.handler({
        httpMethod: 'POST',
        body: JSON.stringify({ secret, jobber_link: { client_id: client.id } })
      });
      const forbidden = await invoke('wrong-secret');
      const first = await invoke('jobber-admin-test-secret');
      const writesAfterFirst = writes;
      const firstBody = JSON.parse(first.body);
      state.kv.set('jobber/' + client.id, { refresh_token: 'mock-refresh-token' });
      const second = await invoke('jobber-admin-test-secret');
      const secondBody = JSON.parse(second.body);
      const link = new URL(firstBody.url);
      const savedClient = state.kv.get('clients/' + client.id);
      return forbidden.statusCode === 403 &&
        first.statusCode === 200 && second.statusCode === 200 &&
        writesAfterFirst === 1 && writes === 1 &&
        firstBody.url === secondBody.url &&
        firstBody.url.startsWith('https://tradetoolsmith.com/.netlify/functions/jobber-oauth?') &&
        link.searchParams.get('c') === client.id &&
        link.searchParams.get('t') === savedClient.jobber_token &&
        /^[a-f0-9]{32}$/.test(savedClient.jobber_token) &&
        firstBody.connected === null && firstBody.account === 'Old Jobber Account' &&
        firstBody.needs_reconnect === true &&
        secondBody.connected === 'previously-connected' &&
        secondBody.account === 'Old Jobber Account' &&
        !Object.prototype.hasOwnProperty.call(secondBody, 'needs_reconnect');
    } finally {
      store.putJson = originalPut;
      restoreEnv();
    }
  });

  await test('T-JOBBER-OAUTH-START', 'OAuth start validates the link and stores a PKCE state with the exact redirect URI', async () => {
    resetState();
    const client = Object.assign(clientBase(), {
      id: 'jobber-oauth-start',
      jobber_token: 'jobber-link-test-token'
    });
    state.kv.set('clients/' + client.id, client);
    const restoreEnv = overrideEnv({
      JOBBER_CLIENT_ID: 'jobber-app-test-id',
      JOBBER_CLIENT_SECRET: 'jobber-app-test-secret'
    });
    const oldFetch = global.fetch;
    let fetches = 0;
    global.fetch = async () => { fetches++; throw new Error('OAuth start must not fetch'); };
    try {
      const oauth = fresh('../../netlify/functions/jobber-oauth.js');
      const startUrl = token => `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?c=${client.id}&t=${encodeURIComponent(token)}`;
      const bad = await oauth.handler({ httpMethod: 'GET', rawUrl: startUrl('wrong-token') });
      const good = await oauth.handler({ httpMethod: 'GET', rawUrl: startUrl(client.jobber_token) });
      const location = new URL(good.headers.Location);
      const stateValue = location.searchParams.get('state');
      const saved = state.kv.get('jobber-oauth-state/' + stateValue);
      const cookie = good.headers['Set-Cookie'];
      const expectedChallenge = crypto.createHash('sha256').update(saved.verifier).digest('base64url');
      return bad.statusCode === 404 && bad.body === 'Link not found' &&
        good.statusCode === 302 &&
        cookie === `tt_jobber_state=${stateValue}; Path=/.netlify/functions/jobber-oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=900` &&
        location.searchParams.get('redirect_uri') === 'https://tradetoolsmith.com/.netlify/functions/jobber-oauth' &&
        location.searchParams.get('client_id') === 'jobber-app-test-id' &&
        location.searchParams.get('code_challenge_method') === 'S256' &&
        location.searchParams.get('code_challenge') === expectedChallenge &&
        /^[a-f0-9]{64}$/.test(stateValue) &&
        saved.client_id === client.id &&
        saved.verifier.length >= 43 && saved.verifier.length <= 128 &&
        fetches === 0;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-OAUTH-INVALID-STATE', 'missing, unknown, expired, and reused OAuth state never exchanges a code', async () => {
    resetState();
    const oldFetch = global.fetch;
    const originalDelete = store.deleteKey;
    let tokenFetches = 0;
    store.deleteKey = async key => {
      state.kv.delete(key);
      return originalDelete(key);
    };
    global.fetch = async url => {
      if (String(url) === 'https://api.getjobber.com/api/oauth/token') tokenFetches++;
      throw new Error('Invalid callback must not fetch');
    };
    try {
      const oauth = fresh('../../netlify/functions/jobber-oauth.js');
      const callback = (query, cookie) => oauth.handler({
        httpMethod: 'GET',
        rawUrl: `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?${query}`,
        headers: cookie ? { cookie: `tt_jobber_state=${cookie}` } : {}
      });
      const missing = await callback('code=ignored');
      const unknown = await callback('code=ignored&state=unknown-state', 'unknown-state');
      const expiredState = 'expired-state';
      state.kv.set('jobber-oauth-state/' + expiredState, {
        client_id: 'client',
        verifier: 'verifier',
        created_at: new Date(Date.now() - 16 * 60 * 1000).toISOString()
      });
      const expired = await callback(`code=ignored&state=${expiredState}`, expiredState);
      const reusedState = 'reused-state';
      state.kv.set('jobber-oauth-state/' + reusedState, {
        client_id: 'client',
        verifier: 'verifier',
        created_at: new Date().toISOString()
      });
      const firstUse = await callback(`error=access_denied&state=${reusedState}`, reusedState);
      const reused = await callback(`code=ignored&state=${reusedState}`, reusedState);
      return missing.statusCode === 400 &&
        unknown.statusCode === 400 &&
        expired.statusCode === 400 && !state.kv.has('jobber-oauth-state/' + expiredState) &&
        firstUse.statusCode === 200 && firstUse.body.includes('Not connected') &&
        firstUse.headers['Set-Cookie'].endsWith('Max-Age=0') &&
        reused.statusCode === 400 && !state.kv.has('jobber-oauth-state/' + reusedState) &&
        tokenFetches === 0;
    } finally {
      global.fetch = oldFetch;
      store.deleteKey = originalDelete;
    }
  });

  await test('T-JOBBER-OAUTH-BROWSER-BINDING', 'callbacks without the starting browser cookie keep state and never exchange tokens', async () => {
    resetState();
    const client = Object.assign(clientBase(), { id: 'jobber-oauth-browser-binding' });
    const stateValue = 'browser-bound-state';
    state.kv.set('clients/' + client.id, client);
    state.kv.set('jobber-oauth-state/' + stateValue, {
      client_id: client.id,
      verifier: 'A'.repeat(43),
      created_at: new Date().toISOString()
    });
    const oldFetch = global.fetch;
    let tokenFetches = 0;
    global.fetch = async url => {
      if (String(url) === 'https://api.getjobber.com/api/oauth/token') tokenFetches++;
      throw new Error('Browser-mismatched callback must not fetch');
    };
    try {
      const oauth = fresh('../../netlify/functions/jobber-oauth.js');
      const invoke = headers => oauth.handler({
        httpMethod: 'GET',
        rawUrl: `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?code=authorization-code&state=${stateValue}`,
        headers
      });
      const missing = await invoke({});
      const wrong = await invoke({ Cookie: 'other=value; tt_jobber_state=wrong-state' });
      const expectedMessage = 'This connection was started in a different browser. Open your setup link again in this browser.';
      return missing.statusCode === 400 && missing.body.includes(expectedMessage) &&
        wrong.statusCode === 400 && wrong.body.includes(expectedMessage) &&
        state.kv.has('jobber-oauth-state/' + stateValue) &&
        !state.kv.has('jobber/' + client.id) &&
        !state.kv.get('clients/' + client.id).jobber_connected_at &&
        tokenFetches === 0;
    } finally {
      global.fetch = oldFetch;
    }
  });

  await test('T-JOBBER-OAUTH-CALLBACK', 'valid callback stores tokens separately and preserves client metadata', async () => {
    resetState();
    const client = Object.assign(clientBase(), {
      id: 'jobber-oauth-callback',
      jobber_token: 'jobber-link-test-token',
      notes: 'preserve this field'
    });
    state.kv.set('clients/' + client.id, client);
    const stateValue = 'valid-callback-state';
    const verifier = 'A'.repeat(43);
    state.kv.set('jobber-oauth-state/' + stateValue, {
      client_id: client.id,
      verifier,
      created_at: new Date().toISOString()
    });
    const restoreEnv = overrideEnv({
      JOBBER_CLIENT_ID: 'jobber-app-test-id',
      JOBBER_CLIENT_SECRET: 'jobber-app-test-secret',
      OWNER_EMAIL: 'founder@example.com'
    });
    const oldFetch = global.fetch;
    const originalDelete = store.deleteKey;
    const fetches = [];
    let accountQueriedBeforeTokenSave = false;
    store.deleteKey = async key => {
      state.kv.delete(key);
      return originalDelete(key);
    };
    global.fetch = async (url, options) => {
      fetches.push({ url: String(url), options });
      if (String(url) === 'https://api.getjobber.com/api/oauth/token') {
        const form = new URLSearchParams(options.body);
        if (form.get('grant_type') !== 'authorization_code' ||
            form.get('redirect_uri') !== 'https://tradetoolsmith.com/.netlify/functions/jobber-oauth' ||
            form.get('code') !== 'authorization-code' || form.get('code_verifier') !== verifier) {
          throw new Error('Unexpected OAuth token exchange form');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'mock-access-token', refresh_token: 'mock-refresh-token', expires_in: 3600 })
        };
      }
      if (String(url) === 'https://api.getjobber.com/api/graphql') {
        accountQueriedBeforeTokenSave = !state.kv.has('jobber/' + client.id);
        const request = JSON.parse(options.body);
        if (!request.query.includes('account { id name }') ||
            options.headers['X-JOBBER-GRAPHQL-VERSION'] !== '2026-11-26') {
          throw new Error('Unexpected account GraphQL request');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { account: { id: 'mock-account-id', name: 'Mock Jobber Account' } } })
        };
      }
      throw new Error('Unexpected OAuth callback URL');
    };
    try {
      const result = await fresh('../../netlify/functions/jobber-oauth.js').handler({
        httpMethod: 'GET',
        rawUrl: `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?code=authorization-code&state=${stateValue}`,
        headers: { cookie: `tt_jobber_state=${stateValue}` }
      });
      const storedTokens = state.kv.get('jobber/' + client.id);
      const storedClient = state.kv.get('clients/' + client.id);
      return result.statusCode === 200 &&
        result.headers['Set-Cookie'] === 'tt_jobber_state=; Path=/.netlify/functions/jobber-oauth; HttpOnly; Secure; SameSite=Lax; Max-Age=0' &&
        result.body.includes('Jobber is connected.') && result.body.includes('Lead Board') &&
        fetches.length === 2 &&
        accountQueriedBeforeTokenSave &&
        !state.kv.has('jobber-oauth-state/' + stateValue) &&
        storedTokens.access_token === 'mock-access-token' &&
        storedTokens.refresh_token === 'mock-refresh-token' &&
        storedTokens.account_id === 'mock-account-id' &&
        storedTokens.account_name === 'Mock Jobber Account' &&
        !!storedTokens.expires_at && !!storedTokens.connected_at &&
        storedClient.notes === client.notes &&
        storedClient.jobber_connected_at === storedTokens.connected_at &&
        storedClient.jobber_account_name === 'Mock Jobber Account' &&
        !Object.prototype.hasOwnProperty.call(storedClient, 'access_token') &&
        !Object.prototype.hasOwnProperty.call(storedClient, 'refresh_token') &&
        !Object.prototype.hasOwnProperty.call(storedClient, 'expires_at') &&
        state.emails.length === 1 &&
        state.emails[0].subject === 'Jobber connected: QA Remediation Plumbing (Mock Jobber Account)';
    } finally {
      global.fetch = oldFetch;
      store.deleteKey = originalDelete;
      restoreEnv();
    }
  });

  await test('T-JOBBER-OAUTH-EXCHANGE-FAILURE', 'token exchange failure returns 502 without storing tokens or connection metadata', async () => {
    resetState();
    const client = Object.assign(clientBase(), { id: 'jobber-oauth-failure' });
    const stateValue = 'failed-callback-state';
    state.kv.set('clients/' + client.id, client);
    state.kv.set('jobber-oauth-state/' + stateValue, {
      client_id: client.id,
      verifier: 'A'.repeat(43),
      created_at: new Date().toISOString()
    });
    const restoreEnv = overrideEnv({
      JOBBER_CLIENT_ID: 'jobber-app-test-id',
      JOBBER_CLIENT_SECRET: 'jobber-app-test-secret'
    });
    const oldFetch = global.fetch;
    const originalDelete = store.deleteKey;
    store.deleteKey = async key => {
      state.kv.delete(key);
      return originalDelete(key);
    };
    global.fetch = async () => ({
      ok: false,
      status: 400,
      json: async () => ({ error: 'invalid_grant' })
    });
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
      const result = await fresh('../../netlify/functions/jobber-oauth.js').handler({
        httpMethod: 'GET',
        rawUrl: `https://tradetoolsmith.com/.netlify/functions/jobber-oauth?code=bad-code&state=${stateValue}`,
        headers: { Cookie: `tt_jobber_state=${stateValue}` }
      });
      return result.statusCode === 502 &&
        result.headers['Set-Cookie'].endsWith('Max-Age=0') &&
        !state.kv.has('jobber/' + client.id) &&
        !state.kv.get('clients/' + client.id).jobber_connected_at &&
        !state.kv.has('jobber-oauth-state/' + stateValue);
    } finally {
      console.error = originalConsoleError;
      global.fetch = oldFetch;
      store.deleteKey = originalDelete;
      restoreEnv();
    }
  });

  await test('T-JOBBER-REFRESH', 'refresh persists rotated tokens before GraphQL and uses a newer stored access token', async () => {
    resetState();
    const clientId = 'jobber-refresh-client';
    const key = 'jobber/' + clientId;
    const oldRecord = {
      access_token: 'old-access-token',
      refresh_token: 'old-refresh-token',
      expires_at: new Date(Date.now() + 30000).toISOString(),
      account_id: 'account',
      account_name: 'Account',
      connected_at: new Date().toISOString()
    };
    state.kv.set(key, oldRecord);
    const restoreEnv = overrideEnv({
      JOBBER_CLIENT_ID: 'jobber-app-test-id',
      JOBBER_CLIENT_SECRET: 'jobber-app-test-secret'
    });
    const oldFetch = global.fetch;
    const originalPut = store.putJson;
    const originalGet = store.getJson;
    const order = [];
    let graphQlSawRotatedTokens = false;
    store.putJson = async (storedKey, value) => {
      if (storedKey === key) order.push('persist');
      return originalPut(storedKey, value);
    };
    global.fetch = async (url, options) => {
      if (String(url) === 'https://api.getjobber.com/api/oauth/token') {
        order.push('refresh');
        const form = new URLSearchParams(options.body);
        if (form.get('refresh_token') !== 'old-refresh-token') throw new Error('Wrong refresh token');
        return {
          ok: true,
          status: 200,
          json: async () => ({ access_token: 'rotated-access-token', refresh_token: 'rotated-refresh-token', expires_in: 3600 })
        };
      }
      if (String(url) === 'https://api.getjobber.com/api/graphql') {
        const current = state.kv.get(key);
        graphQlSawRotatedTokens = current.access_token === 'rotated-access-token' &&
          current.refresh_token === 'rotated-refresh-token' &&
          options.headers.Authorization === 'Bearer rotated-access-token';
        order.push('graphql');
        return { ok: true, status: 200, json: async () => ({ data: { account: { id: 'account' } } }) };
      }
      throw new Error('Unexpected Jobber URL');
    };
    try {
      const jobber = fresh('../../netlify/lib/jobber.js');
      await jobber.graphql(clientId, 'query Test { account { id } }', {});
      const rotatedRecord = state.kv.get(key);
      const rotatedInOrder = order.join('|') === 'refresh|persist|graphql' &&
        graphQlSawRotatedTokens &&
        rotatedRecord.refresh_token === 'rotated-refresh-token';

      const newerRecord = Object.assign({}, oldRecord, {
        access_token: 'newer-access-token',
        refresh_token: 'newer-refresh-token',
        expires_at: new Date(Date.now() + 3600000).toISOString()
      });
      let reads = 0;
      let unexpectedFetches = 0;
      store.getJson = async (storedKey, fallback) => {
        if (storedKey === key) {
          reads++;
          return clone(reads === 1 ? oldRecord : newerRecord);
        }
        return originalGet(storedKey, fallback);
      };
      global.fetch = async () => { unexpectedFetches++; throw new Error('Newer token must skip refresh'); };
      const concurrentJobber = fresh('../../netlify/lib/jobber.js');
      const accessToken = await concurrentJobber.getAccessToken(clientId);
      return rotatedInOrder &&
        accessToken === 'newer-access-token' &&
        reads === 2 && unexpectedFetches === 0;
    } finally {
      global.fetch = oldFetch;
      store.putJson = originalPut;
      store.getJson = originalGet;
      delete require.cache[require.resolve('../../netlify/lib/jobber.js')];
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-BOOKING', 'connected webhook alerts first, creates a client and request note, then saves Jobber ids', async () => {
    resetState(Object.assign(clientBase(), {
      jobber_connected_at: new Date().toISOString(),
      jobber_account_name: 'Mock Jobber Account'
    }));
    state.mailEnabled = true;
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      account_id: 'mock-account-id',
      account_name: 'Mock Jobber Account',
      connected_at: state.client.jobber_connected_at
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key', OWNER_EMAIL: 'founder@example.com' });
    const oldFetch = global.fetch;
    const originalSend = mail.send;
    const timeline = [];
    let clientInput;
    let requestInput;
    let requestNote;
    let notificationsBeforeFirstJobberCall = false;
    mail.send = async options => {
      timeline.push('owner-email');
      state.emails.push(clone(options));
      return { ok: true };
    };
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        notificationsBeforeFirstJobberCall = state.ownerAlerts.length === 1 && state.emails.length === 1;
        timeline.push('clientCreate');
        clientInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              clientCreate: {
                client: { id: 'jobber-client-created', clientProperties: { nodes: [{ id: 'jobber-property-created' }] } },
                userErrors: []
              }
            }
          })
        };
      }
      if (request.query.includes('requestCreateNote(')) {
        timeline.push('requestCreateNote');
        requestNote = request.variables.input.message;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'jobber-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        timeline.push('requestCreate');
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'jobber-request-created' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const result = await runWebhook(callPayload({ callId: 'retell-jobber-connected' }));
      const savedConvo = state.convos.get(convoKey(state.client.id, '+13185550123'));
      const assertions = {
        response: result.statusCode === 200 && result.body === 'ok',
        order: timeline.join('|') === 'owner-email|clientCreate|requestCreate|requestCreateNote' &&
          notificationsBeforeFirstJobberCall,
        localLead: state.leads.length === 1,
        notifications: state.ownerAlerts.length === 1 && state.emails.length === 1,
        name: clientInput.firstName === 'Alex' && clientInput.lastName === 'Smith',
        phone: clientInput.phones[0].number === '+13185550123' &&
          clientInput.phones[0].primary === true && clientInput.phones[0].description === 'MOBILE',
        property: clientInput.properties[0].address.street1 === '123 Oak St',
        request: requestInput.clientId === 'jobber-client-created' &&
          requestInput.propertyId === 'jobber-property-created' &&
          requestInput.title === 'URGENT: Burst pipe repair',
        note: requestNote.includes('Urgency: urgent') &&
          requestNote.includes('Callback time: After 5 PM') &&
          requestNote.includes('Phone: (318) 555-0123') &&
          requestNote.includes('Address: 123 Oak St') &&
          requestNote.includes('Summary: Caller needs a burst pipe repair.') &&
          requestNote.endsWith('Created by the Trade Toolsmith AI receptionist'),
        savedIds: savedConvo.jobber_client_id === 'jobber-client-created' &&
          savedConvo.jobber_account_id === 'mock-account-id' &&
          savedConvo.jobber_property_id === 'jobber-property-created' &&
          savedConvo.jobber_property_address === '123 Oak St' &&
          savedConvo.jobber_request_id === 'jobber-request-created' &&
          !!savedConvo.jobber_booked_at
      };
      if (Object.values(assertions).some(value => !value)) {
        throw new Error(JSON.stringify({ assertions, timeline, requestInput, requestNote, savedConvo }));
      }
      return true;
    } finally {
      global.fetch = oldFetch;
      mail.send = originalSend;
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-UNCONNECTED', 'unconnected webhooks make no Jobber API calls', async () => {
    resetState();
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let fetches = 0;
    global.fetch = async () => { fetches++; throw new Error('Unconnected client must not call Jobber'); };
    try {
      const result = await runWebhook(callPayload({ callId: 'retell-jobber-unconnected' }));
      return result.statusCode === 200 && result.body === 'ok' &&
        fetches === 0 && state.leads.length === 1 &&
        !state.convos.get(convoKey(state.client.id, '+13185550123')).jobber_request_id;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-FAILURE', 'GraphQL user errors and fetch failures preserve the lead and send founder alerts', async () => {
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-jobber-test-key',
      OWNER_EMAIL: 'founder@example.com'
    });
    const oldFetch = global.fetch;
    const originalAlert = alerts.sendOwnerAlert;
    const originalSend = mail.send;
    alerts.sendOwnerAlert = async (client, body, meta) => {
      state.ownerAlerts.push({ client: clone(client), body, meta: clone(meta) });
      return { ok: true };
    };
    mail.send = async options => {
      state.emails.push(clone(options));
      return { ok: true };
    };
    const runFailure = async (callId, shouldThrow) => {
      resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
      state.mailEnabled = true;
      state.kv.set('jobber/' + state.client.id, {
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        expires_at: new Date(Date.now() + 3600000).toISOString()
      });
      global.fetch = async () => {
        if (shouldThrow) throw new Error('simulated Jobber network failure');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { clientCreate: { client: null, userErrors: [{ message: 'Invalid client', path: ['input'] }] } }
          })
        };
      };
      const result = await runWebhook(callPayload({ callId }));
      const failureEmail = state.emails[1] && state.emails[1].text || '';
      const errorMessage = shouldThrow
        ? 'simulated Jobber network failure'
        : 'Jobber mutation error: Invalid client';
      return result.statusCode === 200 && result.body === 'ok' &&
        state.leads.length === 1 && state.ownerAlerts.length === 1 &&
        state.emails.length === 2 &&
        state.emails[0].to === 'owner@example.com' &&
        state.emails[1].to === 'founder@example.com' &&
        state.emails[1].subject === 'Jobber booking failed: QA Remediation Plumbing' &&
        failureEmail.includes(`Error: ${errorMessage}`) &&
        failureEmail.includes('lead is on their board and the owner was alerted.') &&
        !failureEmail.includes('mock-access-token') &&
        !failureEmail.includes('mock-refresh-token');
    };
    try {
      const userErrorsHandled = await runFailure('retell-jobber-user-errors', false);
      const fetchErrorHandled = await runFailure('retell-jobber-fetch-error', true);
      return userErrorsHandled && fetchErrorHandled;
    } finally {
      global.fetch = oldFetch;
      alerts.sendOwnerAlert = originalAlert;
      mail.send = originalSend;
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-PARTIAL-RETRY', 'partial Jobber booking saves created IDs and reuses the client on retry', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    state.mailEnabled = true;
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'mock-account-id',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-jobber-test-key',
      OWNER_EMAIL: 'founder@example.com'
    });
    const oldFetch = global.fetch;
    const originalSend = mail.send;
    const caller = '+13185550123';
    const key = convoKey(state.client.id, caller);
    let clientCreates = 0;
    const requestInputs = [];
    mail.send = async options => {
      state.emails.push(clone(options));
      return { ok: true };
    };
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        clientCreates++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              clientCreate: {
                client: {
                  id: 'partial-jobber-client',
                  clientProperties: { nodes: [{ id: 'partial-jobber-property' }] }
                },
                userErrors: []
              }
            }
          })
        };
      }
      if (request.query.includes('requestCreate(')) {
        requestInputs.push(request.variables.input);
        if (requestInputs.length === 1) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              data: {
                requestCreate: {
                  request: null,
                  userErrors: [{ message: 'Request denied by Jobber', path: ['input'] }]
                }
              }
            })
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { requestCreate: { request: { id: 'partial-retry-request' }, userErrors: [] } }
          })
        };
      }
      if (request.query.includes('requestCreateNote(')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { requestCreateNote: { requestNote: { id: 'partial-retry-note' }, userErrors: [] } }
          })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const first = await runWebhook(callPayload({ callId: 'retell-jobber-partial-first' }));
      const firstConvo = state.convos.get(key);
      const partialState = {
        clientId: firstConvo.jobber_client_id,
        accountId: firstConvo.jobber_account_id,
        propertyId: firstConvo.jobber_property_id,
        propertyAddress: firstConvo.jobber_property_address,
        requestId: firstConvo.jobber_request_id || null,
        bookedAt: firstConvo.jobber_booked_at || null
      };
      const failureEmail = state.emails.find(email =>
        email.to === 'founder@example.com' && email.subject === 'Jobber booking failed: QA Remediation Plumbing');
      const firstCallValid = first.statusCode === 200 && first.body === 'ok' &&
        partialState.clientId === 'partial-jobber-client' &&
        partialState.accountId === 'mock-account-id' &&
        partialState.propertyId === 'partial-jobber-property' &&
        partialState.propertyAddress === '123 Oak St' &&
        partialState.requestId === null &&
        partialState.bookedAt === null &&
        failureEmail && failureEmail.text.includes('Error: Jobber mutation error: Request denied by Jobber') &&
        !failureEmail.text.includes('mock-access-token') &&
        !failureEmail.text.includes('mock-refresh-token');

      const second = await runWebhook(callPayload({ callId: 'retell-jobber-partial-retry' }));
      const savedConvo = state.convos.get(key);
      return firstCallValid &&
        second.statusCode === 200 && second.body === 'ok' &&
        clientCreates === 1 && requestInputs.length === 2 &&
        requestInputs[0].clientId === 'partial-jobber-client' &&
        requestInputs[0].propertyId === 'partial-jobber-property' &&
        requestInputs[1].clientId === 'partial-jobber-client' &&
        requestInputs[1].propertyId === 'partial-jobber-property' &&
        savedConvo.jobber_client_id === 'partial-jobber-client' &&
        savedConvo.jobber_account_id === 'mock-account-id' &&
        savedConvo.jobber_property_id === 'partial-jobber-property' &&
        savedConvo.jobber_property_address === '123 Oak St' &&
        savedConvo.jobber_request_id === 'partial-retry-request' &&
        !!savedConvo.jobber_booked_at;
    } finally {
      global.fetch = oldFetch;
      mail.send = originalSend;
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-REPEAT', 'same account and normalized address reuse the saved Jobber client and property', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '123 Oak St',
      urgency: 'urgent',
      summary: 'Caller needs a burst pipe repair.',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'account',
      jobber_property_id: 'existing-jobber-property',
      jobber_property_address: '123 Oak St.'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let clientCreates = 0;
    let propertyCreates = 0;
    let requestInput;
    let operations = 0;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        clientCreates++;
        throw new Error('Repeat caller must not create a client');
      }
      if (request.query.includes('propertyCreate(')) {
        propertyCreates++;
        throw new Error('Normalized address must reuse the saved property');
      }
      if (request.query.includes('requestCreateNote(')) {
        operations++;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        operations++;
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'repeat-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const result = await runWebhook(callPayload({ callId: 'retell-jobber-repeat' }));
      const savedConvo = state.convos.get(convoKey(state.client.id, caller));
      return result.statusCode === 200 &&
        clientCreates === 0 && propertyCreates === 0 && operations === 2 &&
        requestInput.clientId === 'existing-jobber-client' &&
        requestInput.propertyId === 'existing-jobber-property' &&
        savedConvo.jobber_client_id === 'existing-jobber-client' &&
        savedConvo.jobber_account_id === 'account' &&
        savedConvo.jobber_property_id === 'existing-jobber-property' &&
        savedConvo.jobber_property_address === '123 Oak St' &&
        savedConvo.jobber_request_id === 'repeat-request';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-ADDRESS-ABBREVIATION', 'compass abbreviation periods normalize to the same property address', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '100 N.E. Main St',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'account',
      jobber_property_id: 'compass-property',
      jobber_property_address: '100 N.E. Main St'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let clientCreates = 0;
    let propertyCreates = 0;
    let requestInput;
    let operations = 0;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        clientCreates++;
        throw new Error('Repeat caller must reuse the Jobber client');
      }
      if (request.query.includes('propertyCreate(')) {
        propertyCreates++;
        throw new Error('Compass abbreviation must reuse the saved property');
      }
      if (request.query.includes('requestCreateNote(')) {
        operations++;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'compass-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        operations++;
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'compass-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const address = '100 NE Main St';
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-address-abbreviation',
        fields: { service_address: address }
      }));
      const savedConvo = state.convos.get(convoKey(state.client.id, caller));
      return result.statusCode === 200 && result.body === 'ok' &&
        clientCreates === 0 && propertyCreates === 0 && operations === 2 &&
        requestInput.clientId === 'existing-jobber-client' &&
        requestInput.propertyId === 'compass-property' &&
        savedConvo.jobber_property_id === 'compass-property' &&
        savedConvo.jobber_property_address === address;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-DECIMAL-UNIT', 'decimal unit punctuation does not collide with an integer unit number', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '100 Main St Unit 1.02',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'account',
      jobber_property_id: 'decimal-unit-property',
      jobber_property_address: '100 Main St Unit 1.02'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let propertyInput;
    let requestInput;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) throw new Error('Repeat caller must reuse the Jobber client');
      if (request.query.includes('propertyCreate(')) {
        propertyInput = request.variables;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { propertyCreate: { properties: [{ id: 'integer-unit-property' }], userErrors: [] } }
          })
        };
      }
      if (request.query.includes('requestCreateNote(')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'integer-unit-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'integer-unit-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const address = '100 Main St Unit 102';
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-decimal-unit',
        fields: { service_address: address }
      }));
      return result.statusCode === 200 && result.body === 'ok' &&
        propertyInput.clientId === 'existing-jobber-client' &&
        propertyInput.input.properties[0].address.street1 === address &&
        requestInput.clientId === 'existing-jobber-client' &&
        requestInput.propertyId === 'integer-unit-property';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-UNIT-PUNCTUATION', 'hyphenated unit numbers do not reuse a property for a different unit', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '100 Main St Unit 12',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'account',
      jobber_property_id: 'unit-twelve-property',
      jobber_property_address: '100 Main St Unit 12'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let propertyInput;
    let requestInput;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) throw new Error('Repeat caller must reuse the Jobber client');
      if (request.query.includes('propertyCreate(')) {
        propertyInput = request.variables;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { propertyCreate: { properties: [{ id: 'unit-one-two-property' }], userErrors: [] } }
          })
        };
      }
      if (request.query.includes('requestCreateNote(')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'unit-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'unit-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const address = '100 Main St Unit 1-2';
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-unit-punctuation',
        fields: { service_address: address }
      }));
      return result.statusCode === 200 && result.body === 'ok' &&
        propertyInput.clientId === 'existing-jobber-client' &&
        propertyInput.input.properties[0].address.street1 === address &&
        requestInput.clientId === 'existing-jobber-client' &&
        requestInput.propertyId === 'unit-one-two-property';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-ADDRESS-CHANGE', 'same-account repeat caller creates a property for a new spoken address', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '123 Oak St',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'current-account',
      jobber_property_id: 'old-jobber-property',
      jobber_property_address: '123 Oak St'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'current-account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let clientCreates = 0;
    let propertyInput;
    let requestInput;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        clientCreates++;
        throw new Error('Same-account repeat caller must reuse the Jobber client');
      }
      if (request.query.includes('propertyCreate(')) {
        propertyInput = request.variables;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: { propertyCreate: { properties: [{ id: 'new-jobber-property' }], userErrors: [] } }
          })
        };
      }
      if (request.query.includes('requestCreateNote(')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'new-address-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'new-address-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const newAddress = '508 Oak Street, West Monroe';
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-address-change',
        fields: { service_address: newAddress }
      }));
      const savedConvo = state.convos.get(convoKey(state.client.id, caller));
      return result.statusCode === 200 && result.body === 'ok' &&
        clientCreates === 0 &&
        propertyInput.clientId === 'existing-jobber-client' &&
        propertyInput.input.properties[0].address.street1 === newAddress &&
        requestInput.clientId === 'existing-jobber-client' &&
        requestInput.propertyId === 'new-jobber-property' &&
        savedConvo.jobber_account_id === 'current-account' &&
        savedConvo.jobber_property_id === 'new-jobber-property' &&
        savedConvo.jobber_property_address === newAddress;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-ACCOUNT-CHANGE', 'a different connected Jobber account creates and saves a new client', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '123 Oak St',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'old-account-client',
      jobber_account_id: 'old-account',
      jobber_property_id: 'old-account-property',
      jobber_property_address: '123 Oak St'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'new-access-token',
      refresh_token: 'new-refresh-token',
      account_id: 'new-account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let clientCreates = 0;
    let propertyCreates = 0;
    let requestInput;
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('clientCreate(')) {
        clientCreates++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              clientCreate: {
                client: { id: 'new-account-client', clientProperties: { nodes: [{ id: 'new-account-property' }] } },
                userErrors: []
              }
            }
          })
        };
      }
      if (request.query.includes('propertyCreate(')) {
        propertyCreates++;
        throw new Error('New account must create its property with the client');
      }
      if (request.query.includes('requestCreateNote(')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreateNote: { requestNote: { id: 'new-account-note' }, userErrors: [] } } })
        };
      }
      if (request.query.includes('requestCreate(')) {
        requestInput = request.variables.input;
        return {
          ok: true,
          status: 200,
          json: async () => ({ data: { requestCreate: { request: { id: 'new-account-request' }, userErrors: [] } } })
        };
      }
      throw new Error('Unexpected Jobber GraphQL operation');
    };
    try {
      const result = await runWebhook(callPayload({ callId: 'retell-jobber-account-change' }));
      const savedConvo = state.convos.get(convoKey(state.client.id, caller));
      return result.statusCode === 200 && result.body === 'ok' &&
        clientCreates === 1 && propertyCreates === 0 &&
        requestInput.clientId === 'new-account-client' &&
        requestInput.propertyId === 'new-account-property' &&
        savedConvo.jobber_client_id === 'new-account-client' &&
        savedConvo.jobber_account_id === 'new-account' &&
        savedConvo.jobber_property_id === 'new-account-property' &&
        savedConvo.jobber_property_address === '123 Oak St';
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-PROPERTY-FAILURE', 'property creation errors preserve the old property and keep the lead', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    state.mailEnabled = true;
    const caller = '+13185550123';
    state.convos.set(convoKey(state.client.id, caller), {
      client_id: state.client.id,
      customer_phone: caller,
      name: 'Alex Smith',
      service: 'Burst pipe repair',
      address: '123 Oak St',
      status: 'active',
      messages: [],
      created_at: new Date().toISOString(),
      jobber_client_id: 'existing-jobber-client',
      jobber_account_id: 'current-account',
      jobber_property_id: 'old-jobber-property',
      jobber_property_address: '123 Oak St'
    });
    state.kv.set('jobber/' + state.client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      account_id: 'current-account',
      expires_at: new Date(Date.now() + 3600000).toISOString()
    });
    const restoreEnv = overrideEnv({
      RETELL_API_KEY: 'retell-jobber-test-key',
      OWNER_EMAIL: 'founder@example.com'
    });
    const oldFetch = global.fetch;
    const originalSend = mail.send;
    let propertyCreates = 0;
    let requestCreates = 0;
    mail.send = async options => {
      state.emails.push(clone(options));
      return { ok: true };
    };
    global.fetch = async (url, options) => {
      if (String(url) !== 'https://api.getjobber.com/api/graphql') throw new Error('Unexpected Jobber URL');
      const request = JSON.parse(options.body);
      if (request.query.includes('propertyCreate(')) {
        propertyCreates++;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            data: {
              propertyCreate: {
                properties: [],
                userErrors: [{ message: 'Property denied by Jobber', path: ['input'] }]
              }
            }
          })
        };
      }
      if (request.query.includes('requestCreate(')) requestCreates++;
      throw new Error('No further Jobber operation is expected');
    };
    try {
      const newAddress = '508 Oak Street, West Monroe';
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-property-failure',
        fields: { service_address: newAddress }
      }));
      const savedConvo = state.convos.get(convoKey(state.client.id, caller));
      return result.statusCode === 200 && result.body === 'ok' &&
        state.leads.length === 1 && state.leads[0].clientId === state.client.id &&
        propertyCreates === 1 && requestCreates === 0 &&
        savedConvo.jobber_client_id === 'existing-jobber-client' &&
        savedConvo.jobber_account_id === 'current-account' &&
        savedConvo.jobber_property_id === 'old-jobber-property' &&
        savedConvo.jobber_property_address === '123 Oak St' &&
        !savedConvo.jobber_booked_at &&
        state.emails.some(email => email.to === 'owner@example.com') &&
        state.emails.some(email => email.to === 'founder@example.com' &&
          email.text.includes('Error: Jobber mutation error: Property denied by Jobber'));
    } finally {
      global.fetch = oldFetch;
      mail.send = originalSend;
      restoreEnv();
    }
  });

  await test('T-JOBBER-WEBHOOK-SPAM', 'spam calls never contact Jobber', async () => {
    resetState(Object.assign(clientBase(), { jobber_connected_at: new Date().toISOString() }));
    const restoreEnv = overrideEnv({ RETELL_API_KEY: 'retell-jobber-test-key' });
    const oldFetch = global.fetch;
    let fetches = 0;
    global.fetch = async () => { fetches++; throw new Error('Spam calls must not contact Jobber'); };
    try {
      const result = await runWebhook(callPayload({
        callId: 'retell-jobber-spam',
        fields: { is_spam: true }
      }));
      return result.statusCode === 200 && result.body === 'ok' &&
        fetches === 0 && state.leads.length === 0 &&
        state.ownerAlerts.length === 0 && state.emails.length === 0;
    } finally {
      global.fetch = oldFetch;
      restoreEnv();
    }
  });

  await test('T-JOBBER-BOARD-REDACTION', 'connected board JSON never exposes Jobber tokens', async () => {
    const client = Object.assign(clientBase(), {
      id: 'jobber-board-client',
      jobber_token: 'mock-link-token',
      jobber_connected_at: new Date().toISOString(),
      jobber_account_name: 'Mock Jobber Account'
    });
    resetState(client);
    state.kv.set('clients/' + client.id, client);
    state.kv.set('jobber/' + client.id, {
      access_token: 'mock-access-token',
      refresh_token: 'mock-refresh-token',
      expires_at: new Date(Date.now() + 3600000).toISOString(),
      account_id: 'mock-account-id',
      account_name: 'Mock Jobber Account',
      connected_at: client.jobber_connected_at
    });
    const originalLoad = store.loadBoardEntries;
    store.loadBoardEntries = async () => [{
      phone: '+13185550123',
      name: 'Lead',
      status: 'active',
      updated_at: new Date().toISOString(),
      outcome: null,
      outcome_history: [],
      messages: []
    }];
    try {
      const result = await fresh('../../netlify/functions/board.js').handler({
        queryStringParameters: { client: client.id, token: client.board_token }
      });
      return result.statusCode === 200 &&
        !result.body.includes('mock-access-token') &&
        !result.body.includes('mock-refresh-token') &&
        !result.body.includes('mock-link-token') &&
        !result.body.includes('access_token') &&
        !result.body.includes('refresh_token') &&
        !result.body.includes('jobber_token');
    } finally {
      store.loadBoardEntries = originalLoad;
    }
  });

  console.log(`\nAI receptionist: ${checks.passed} passed, ${checks.failed} failed`);
  process.exitCode = checks.failed ? 1 : 0;
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  global.fetch = originalFetch;
  for (const key of envKeys) {
    if (originalEnv[key] === undefined) delete process.env[key];
    else process.env[key] = originalEnv[key];
  }
  store.getClientByNumber = originals.getClientByNumber;
  store.listClients = originals.listClients;
  store.getConvo = originals.getConvo;
  store.saveConvo = originals.saveConvo;
  store.saveLead = originals.saveLead;
  store.getJson = originals.getJson;
  store.putJson = originals.putJson;
  store.putJsonIfNew = originals.putJsonIfNew;
  store.deleteKey = originals.deleteKey;
  store.loadBoardEntries = originals.loadBoardEntries;
  twilio.validSignature = originals.validSignature;
  twilio.verifyTwilioRequest = originals.verifyTwilioRequest;
  twilio.sendSms = originals.sendSms;
  store.saveClient = originals.saveClient;
  alerts.sendOwnerAlert = originals.sendOwnerAlert;
  mail.send = originals.mailSend;
  mail.enabled = originals.mailEnabled;
  brain.think = originals.think;
  links.boardUrl = originals.boardUrl;
  for (const relative of [
    '../../netlify/functions/twilio-voice.js',
    '../../netlify/functions/twilio-sms.js',
    '../../netlify/functions/voice-ai-bridge.js',
    '../../netlify/functions/board-link.js',
    '../../netlify/functions/retell-webhook.js',
    '../../netlify/functions/retell-transfer.js',
    '../../netlify/functions/voice-texter-background.js',
    '../../netlify/functions/outreach-sms.js',
    '../../netlify/functions/outreach-voice.js',
    '../../netlify/functions/public-stats.js',
    '../../netlify/functions/client-admin.js',
    '../../netlify/functions/jobber-oauth.js',
    '../../netlify/lib/jobber.js'
  ]) {
    delete require.cache[require.resolve(relative)];
  }
});
