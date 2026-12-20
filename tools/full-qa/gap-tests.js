// Gap-closing QA — covers what run.js can't: nudge timing chain, warm text,
// payment trigger, STOP compliance, plan pipeline, reporting machinery.
// Uses module interception so no real texts/emails fire; blob writes use qa-* keys.
// Usage: NETLIFY_SITE_ID/NETLIFY_API_TOKEN/TWILIO_AUTH_TOKEN in env → node tools/full-qa/gap-tests.js

const results = [];
let failures = 0;
const fs = require('fs');
const path = require('path');
function check(id, name, pass, detail) {
  results.push({ id, name, pass: !!pass });
  if (!pass) failures++;
  console.log(`${pass ? '  ✓' : '  ✗ FAIL'} [${id}] ${name}${detail ? ' — ' + detail : ''}`);
}

const BASE = 'https://tradetoolsmith.com';
process.env.RESEND_API_KEY = process.env.RESEND_API_KEY || 'qa-local';
process.env.LEAD_FROM = process.env.LEAD_FROM || 'qa@example.com';

function signTwilio(url, params, token) {
  const crypto = require('crypto');
  let s = url;
  for (const k of Object.keys(params).sort()) s += k + params[k];
  return crypto.createHmac('sha1', token).update(s).digest('base64');
}
async function sendFakeInbound(bodyText, from, token) {
  const url = BASE + '/.netlify/functions/twilio-sms';
  const params = {
    From: from, To: '+18556795203', Body: bodyText,
    MessageSid: 'SMgap' + require('crypto').createHash('md5').update(bodyText + from + Date.now()).digest('hex').slice(0, 24),
    NumMedia: '0'
  };
  const sig = signTwilio(url, params, token);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'X-Twilio-Signature': sig, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params).toString()
  });
  return r.status;
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

(async () => {
  console.log('GAP-CLOSING QA — reliability coverage for launch\n');

  // ── interception harness: capture sms/mail instead of sending ──────────
  const sent = { sms: [], mail: [] };
  const twilioLib = require('../../netlify/lib/twilio.js');
  const mailLib = require('../../netlify/lib/mail.js');
  const realSendSms = twilioLib.sendSms;
  twilioLib.sendSms = async (to, frm, body) => { sent.sms.push({ to, frm, body }); return { sid: 'QA' + Date.now() }; };
  if (mailLib.send) {
    mailLib.send = async (opts) => { sent.mail.push(opts); return { ok: true }; };
  }
  const store = require('../../netlify/lib/store.js');

  // ── atomic inbound SMS dedup regressions ────────────────────────────────
  console.log('Atomic inbound SMS deduplication');
  {
    const from = '+13185550111';
    const toNumber = '+13185158267';
    const messageBody = 'My water heater stopped working.';
    const client = {
      id: 'qa-dedup', business_name: 'QA Dedup Plumbing', owner_phone: '+13185550999',
      owner_email: 'qa-dedup@example.com', twilio_number: toNumber, board_token: 'qa-dedup-token',
      trade: 'plumbing', demo: true
    };
    const seen = new Map();
    const convos = new Map();
    const leads = new Map();
    const counts = {};
    let throwDedupStore = false;
    let thinkDelay = false;
    let thinkFailure = false;
    let replySmsResult = { ok: true };
    const reset = () => {
      seen.clear();
      convos.clear();
      leads.clear();
      Object.assign(counts, {
        claims: 0, think: 0, customerSms: 0, ownerSms: 0,
        saveConvo: 0, saveLead: 0, ownerAlerts: 0, mail: 0
      });
      throwDedupStore = false;
      thinkDelay = false;
      thinkFailure = false;
      replySmsResult = { ok: true };
    };
    const convoKey = (clientId, phone) => `${clientId}|${phone}`;
    const clone = (value) => value == null ? value : JSON.parse(JSON.stringify(value));
    const realStore = {
      getClientByNumber: store.getClientByNumber,
      getConvo: store.getConvo,
      saveConvo: store.saveConvo,
      saveLead: store.saveLead,
      putJsonIfNew: store.putJsonIfNew
    };
    const realThink = require('../../netlify/lib/brain.js').think;
    const brain = require('../../netlify/lib/brain.js');
    const alerts = require('../../netlify/lib/alerts.js');
    const realSendOwnerAlert = alerts.sendOwnerAlert;
    const realMailSend = mailLib.send;
    const realSignature = twilioLib.validSignature;
    const priorSendSms = twilioLib.sendSms;
    const metrics = require('../../netlify/lib/metrics.js');
    const realMetrics = {
      smsInbound: metrics.smsInbound,
      webhookRejected: metrics.webhookRejected,
      incr: metrics.incr
    };
    const envKeys = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'RESEND_API_KEY', 'LEAD_FROM'];
    const oldEnv = {};
    for (const key of envKeys) oldEnv[key] = process.env[key];
    const smsPath = require.resolve('../../netlify/functions/twilio-sms.js');
    const twilioPath = require.resolve('../../netlify/lib/twilio.js');
    const originalSmsModule = require.cache[smsPath];
    const originalTwilioModule = require.cache[twilioPath];
    const calls = (sid = 'SM_TEST_DUPLICATE_001', body = messageBody) => ({
      headers: {},
      body: new URLSearchParams({ MessageSid: sid, From: from, To: toNumber, Body: body, NumMedia: '0' }).toString()
    });
    const sendStub = async (_sender, recipient) => {
      if (recipient === from) {
        counts.customerSms++;
        return replySmsResult;
      }
      if (recipient === client.owner_phone) {
        counts.ownerSms++;
        return { ok: true };
      }
      return { ok: true };
    };
    const loadHandler = ({ restartTwilio = false, signature = () => true } = {}) => {
      delete require.cache[smsPath];
      if (restartTwilio) delete require.cache[twilioPath];
      const activeTwilio = require('../../netlify/lib/twilio.js');
      activeTwilio.validSignature = signature;
      activeTwilio.sendSms = sendStub;
      return require('../../netlify/functions/twilio-sms.js').handler;
    };
    const deliveryCounts = () => ({
      think: counts.think,
      customerSms: counts.customerSms,
      inbound: (convos.get(convoKey(client.id, from))?.messages || []).filter(m => m.direction === 'in').length,
      saveLead: counts.saveLead,
      ownerAlerts: counts.ownerAlerts,
      mail: counts.mail
    });
    const oneDelivery = () => {
      const result = deliveryCounts();
      return result.think === 1 && result.customerSms === 1 && result.inbound === 1 &&
        result.saveLead <= 1 && result.ownerAlerts <= 1 && result.mail <= 1;
    };

    process.env.TWILIO_ACCOUNT_SID = 'ACqaDedup';
    process.env.TWILIO_AUTH_TOKEN = 'qa-dedup-token';
    process.env.RESEND_API_KEY = 'qa-dedup-mail';
    process.env.LEAD_FROM = 'qa-dedup@example.com';
    store.getClientByNumber = async number => number === toNumber ? client : null;
    store.getConvo = async (clientId, phone) => clone(convos.get(convoKey(clientId, phone)));
    store.saveConvo = async (clientId, phone, convo) => {
      counts.saveConvo++;
      convos.set(convoKey(clientId, phone), clone(convo));
    };
    store.saveLead = async (clientId, phone, lead) => {
      counts.saveLead++;
      leads.set(convoKey(clientId, phone), clone(lead));
    };
    store.putJsonIfNew = async (key, value) => {
      counts.claims++;
      if (throwDedupStore) throw new Error('QA dedup store unavailable');
      if (seen.has(key)) return false;
      seen.set(key, clone(value));
      return true;
    };
    brain.think = async () => {
      counts.think++;
      if (thinkDelay) await sleep(200);
      if (thinkFailure) throw new Error('QA think failure');
      return { reply: 'QA dedup reply', qualified: true, name: 'QA Customer', service: 'water heater', summary: 'QA summary' };
    };
    alerts.sendOwnerAlert = async () => {
      counts.ownerAlerts++;
      return { ok: true };
    };
    mailLib.send = async () => {
      counts.mail++;
      return { ok: true };
    };
    metrics.smsInbound = async () => {};
    metrics.webhookRejected = async () => {};
    metrics.incr = async () => {};

    try {
      reset();
      let handler = loadHandler();
      const firstSequential = await handler(calls());
      const secondSequential = await handler(calls());
      check('G-dedup-1', 'sequential duplicate delivery is processed once',
        firstSequential.statusCode === 200 && firstSequential.body === '<Response/>' &&
        secondSequential.statusCode === 200 && secondSequential.body === '<Response/>' && oneDelivery(),
        JSON.stringify(deliveryCounts()));

      reset();
      handler = loadHandler();
      thinkDelay = true;
      const concurrent = await Promise.all([handler(calls()), handler(calls())]);
      check('G-dedup-2', 'concurrent duplicate delivery during AI processing is processed once',
        concurrent.every(result => result.statusCode === 200 && result.body === '<Response/>') && oneDelivery(),
        JSON.stringify(deliveryCounts()));

      reset();
      handler = loadHandler();
      await handler(calls());
      const beforeRestart = deliveryCounts();
      handler = loadHandler({ restartTwilio: true });
      const afterRestart = await handler(calls());
      check('G-dedup-3', 'duplicate remains suppressed after handler and Twilio module reload',
        afterRestart.statusCode === 200 && afterRestart.body === '<Response/>' &&
        JSON.stringify(deliveryCounts()) === JSON.stringify(beforeRestart),
        JSON.stringify(deliveryCounts()));

      reset();
      handler = loadHandler();
      await handler(calls('SM_TEST_DUPLICATE_001'));
      await handler(calls('SM_TEST_DUPLICATE_002'));
      const differentSids = deliveryCounts();
      check('G-dedup-4', 'different MessageSids are processed independently',
        differentSids.think === 2 && differentSids.customerSms === 2 && differentSids.inbound === 2,
        JSON.stringify(differentSids));

      reset();
      handler = loadHandler();
      thinkFailure = true;
      const failedAi = await handler(calls());
      const duplicateAfterAiFailure = await handler(calls());
      const aiFailureCounts = deliveryCounts();
      check('G-dedup-5', 'AI failure fallback is sent once and duplicate is suppressed',
        failedAi.statusCode === 200 && duplicateAfterAiFailure.statusCode === 200 &&
        aiFailureCounts.think === 1 && aiFailureCounts.customerSms === 1 && aiFailureCounts.inbound === 1,
        JSON.stringify(aiFailureCounts));

      reset();
      handler = loadHandler();
      replySmsResult = { ok: false };
      await handler(calls());
      await handler(calls());
      const smsFailureCounts = deliveryCounts();
      check('G-dedup-6', 'failed or unknown SMS outcome is not retried on duplicate delivery',
        smsFailureCounts.think === 1 && smsFailureCounts.customerSms === 1 && smsFailureCounts.inbound === 1,
        JSON.stringify(smsFailureCounts));

      reset();
      handler = loadHandler();
      throwDedupStore = true;
      const storeFailure = await handler(calls());
      const storeFailureCounts = deliveryCounts();
      check('G-dedup-7', 'dedup store failure fails open without losing the inbound message',
        storeFailure.statusCode === 200 && storeFailureCounts.think === 1 &&
        storeFailureCounts.customerSms === 1 && storeFailureCounts.inbound === 1,
        JSON.stringify(storeFailureCounts));

      reset();
      handler = loadHandler({ signature: realSignature });
      const unsigned = await handler(calls());
      check('G-dedup-8', 'unsigned webhook is rejected before dedup, AI, or conversation writes',
        unsigned.statusCode === 403 && counts.claims === 0 && counts.think === 0 && counts.saveConvo === 0,
        `status=${unsigned.statusCode}, claims=${counts.claims}, think=${counts.think}, saves=${counts.saveConvo}`);

      reset();
      handler = loadHandler();
      await handler(calls());
      const logLines = [];
      const originalLog = console.log;
      console.log = (...args) => logLines.push(args.map(String).join(' '));
      let duplicateLog;
      try {
        await handler(calls());
        duplicateLog = logLines.join('\n');
      } finally {
        console.log = originalLog;
      }
      check('G-dedup-9', 'duplicate log includes MessageSid but no sender or message body',
        duplicateLog.includes('duplicate delivery suppressed SM_TEST_DUPLICATE_001') &&
        !duplicateLog.includes(from) && !duplicateLog.includes(messageBody),
        duplicateLog || 'no duplicate log captured');
    } finally {
      brain.think = realThink;
      alerts.sendOwnerAlert = realSendOwnerAlert;
      mailLib.send = realMailSend;
      metrics.smsInbound = realMetrics.smsInbound;
      metrics.webhookRejected = realMetrics.webhookRejected;
      metrics.incr = realMetrics.incr;
      store.getClientByNumber = realStore.getClientByNumber;
      store.getConvo = realStore.getConvo;
      store.saveConvo = realStore.saveConvo;
      store.saveLead = realStore.saveLead;
      store.putJsonIfNew = realStore.putJsonIfNew;
      twilioLib.validSignature = realSignature;
      twilioLib.sendSms = priorSendSms;
      if (originalSmsModule) require.cache[smsPath] = originalSmsModule;
      else delete require.cache[smsPath];
      if (originalTwilioModule) require.cache[twilioPath] = originalTwilioModule;
      else delete require.cache[twilioPath];
      for (const key of envKeys) {
        if (oldEnv[key] === undefined) delete process.env[key];
        else process.env[key] = oldEnv[key];
      }
    }
  }

  // ── missed-call consent and interrupted SMS recovery regressions ───────
  console.log('Missed-call SMS switch and interrupted SMS recovery');
  {
    const customer = '+13185550111';
    const toNumber = '+13185158267';
    const clientId = 'qa-remediation';
    const defaultClient = () => ({
      id: clientId, business_name: 'QA Remediation Plumbing', owner_phone: '+13185550999',
      owner_email: 'qa-remediation@example.com', twilio_number: toNumber, number: toNumber,
      board_token: 'qa-remediation-token', trade: 'plumbing', demo: false
    });
    const copy = value => value == null ? value : JSON.parse(JSON.stringify(value));
    const key = (id, phone) => `${id}|${phone}`;
    const state = {
      docs: new Map(), clients: new Map(), convos: new Map(), claims: new Map(),
      sms: [], mail: [], fallbackAlerts: [], listCalls: [], fetchCalls: [], messageFetchCalls: [],
      inboundDateCreated: null,
      faults: {}, currentClient: null, customer, saveCalls: 0, thinkCalls: 0,
      brainReply: { reply: 'QA remediation reply' }, fetchHandler: null
    };
    const storeFns = {};
    for (const name of ['getClientByNumber', 'getConvo', 'saveConvo', 'saveLead', 'getJson', 'putJson', 'putJsonIfNew', 'listClients', 'listConvos']) {
      storeFns[name] = store[name];
    }
    const oldAlertsCache = require.cache[require.resolve('../../netlify/lib/alerts.js')];
    const oldSendSms = twilioLib.sendSms;
    const oldSignature = twilioLib.validSignature;
    const oldMailSend = mailLib.send;
    const oldThink = require('../../netlify/lib/brain.js').think;
    const brain = require('../../netlify/lib/brain.js');
    const metrics = require('../../netlify/lib/metrics.js');
    const oldMetrics = {
      smsInbound: metrics.smsInbound,
      webhookRejected: metrics.webhookRejected,
      voiceEvent: metrics.voiceEvent,
      incr: metrics.incr
    };
    const oldFetch = global.fetch;
    const oldTwilioGlobal = global.Twilio;
    const envKeys = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'RESEND_API_KEY', 'LEAD_FROM', 'INTERNAL_WEBHOOK_SECRET', 'OWNER_ALERT_EMAIL'];
    const oldEnv = {};
    for (const name of envKeys) oldEnv[name] = process.env[name];
    process.env.TWILIO_ACCOUNT_SID = 'ACqaRemediation';
    process.env.TWILIO_AUTH_TOKEN = 'qa-remediation-token';
    process.env.RESEND_API_KEY = 'qa-remediation-mail';
    process.env.LEAD_FROM = 'qa-remediation@example.com';
    process.env.INTERNAL_WEBHOOK_SECRET = 'qa-remediation-secret';
    process.env.OWNER_ALERT_EMAIL = 'qa-remediation@example.com';

    function reset(clients = [defaultClient()], from = customer) {
      state.docs.clear();
      state.clients.clear();
      state.convos.clear();
      state.claims.clear();
      state.sms.length = 0;
      state.mail.length = 0;
      state.fallbackAlerts.length = 0;
      state.listCalls.length = 0;
      state.fetchCalls.length = 0;
      state.messageFetchCalls.length = 0;
      state.inboundDateCreated = null;
      state.faults = {};
      state.customer = from;
      state.currentClient = clients[0] || null;
      state.saveCalls = 0;
      state.thinkCalls = 0;
      state.brainReply = { reply: 'QA remediation reply' };
      const index = {};
      for (const client of clients) {
        const number = client.twilio_number || client.number;
        index[number] = client.id;
        state.clients.set(number, copy(client));
        state.docs.set('clients/' + client.id, copy(client));
      }
      state.docs.set('clients/index', index);
      state.fetchHandler = async () => ({
        ok: true, status: 200,
        json: async () => ({ calls: [], messages: [] }),
        text: async () => ''
      });
    }

    store.getClientByNumber = async number => {
      if (state.faults.clientLookupOnce) {
        state.faults.clientLookupOnce = false;
        throw new Error('QA client lookup failed');
      }
      return copy(state.clients.get(number) || null);
    };
    store.getConvo = async (id, phone) => {
      if (state.faults.getConvoOnce) {
        state.faults.getConvoOnce = false;
        throw new Error('QA getConvo failed');
      }
      return copy(state.convos.get(key(id, phone)) || null);
    };
    store.saveConvo = async (id, phone, convo) => {
      state.saveCalls++;
      if (state.faults.saveAt === state.saveCalls) {
        state.faults.saveAt = 0;
        throw new Error('QA saveConvo failed');
      }
      if (state.faults.saveHangAt === state.saveCalls) return new Promise(() => {});
      state.convos.set(key(id, phone), copy(convo));
    };
    store.saveLead = async () => {
      if (state.faults.saveLead) {
        state.faults.saveLead = false;
        throw new Error('QA saveLead failed');
      }
    };
    store.getJson = async (blobKey, fallback) => copy(state.docs.has(blobKey) ? state.docs.get(blobKey) : fallback);
    store.putJson = async (blobKey, value) => { state.docs.set(blobKey, copy(value)); };
    store.putJsonIfNew = async (blobKey, value) => {
      if (state.faults.claimThrow) {
        state.faults.claimThrow = false;
        throw new Error('QA atomic claim failed');
      }
      if (state.claims.has(blobKey)) return false;
      state.claims.set(blobKey, copy(value));
      return true;
    };
    store.listClients = async () => {
      const index = state.docs.get('clients/index') || {};
      return [...new Set(Object.values(index))].map(id => copy(state.docs.get('clients/' + id))).filter(Boolean);
    };
    store.listConvos = async id => [...state.convos.entries()]
      .filter(([conversationKey]) => conversationKey.startsWith(id + '|'))
      .map(([, convo]) => copy(convo));

    twilioLib.validSignature = () => true;
    twilioLib.sendSms = async (sender, recipient, body) => {
      const record = { sender, recipient, body, status: 'sent', dateCreated: new Date().toISOString() };
      state.sms.push(record);
      if (recipient === state.customer && state.faults.sendThrow) {
        state.faults.sendThrow = false;
        record.status = 'failed';
        throw new Error('QA customer send threw');
      }
      if (recipient === state.customer && state.faults.sendFalse) {
        state.faults.sendFalse = false;
        record.status = 'failed';
        return { ok: false };
      }
      if (recipient === state.currentClient?.owner_phone && state.faults.ownerAlertThrow) {
        state.faults.ownerAlertThrow = false;
        record.status = 'failed';
        throw new Error('QA owner alert threw');
      }
      return { ok: true, sid: 'QASM' + state.sms.length };
    };
    mailLib.send = async message => { state.mail.push(message); return { ok: true }; };
    brain.think = async () => {
      state.thinkCalls++;
      if (state.faults.thinkNever) return new Promise(() => {});
      if (state.faults.thinkThrow) throw new Error('QA think failed');
      return copy(state.brainReply);
    };
    metrics.smsInbound = async () => {};
    metrics.webhookRejected = async () => {};
    metrics.voiceEvent = async () => {};
    metrics.incr = async () => {};
    delete require.cache[require.resolve('../../netlify/lib/alerts.js')];
    require('../../netlify/lib/alerts.js');
    state.fetchHandler = async (url, options) => {
      state.fetchCalls.push({ url: String(url), options });
      return { ok: true, status: 200, json: async () => ({ calls: [], messages: [] }), text: async () => '' };
    };
    global.fetch = (...args) => state.fetchHandler(...args);

    const load = relative => {
      const absolute = require.resolve(relative);
      delete require.cache[absolute];
      return require(relative);
    };
    const smsEvent = (sid = 'SM_QA_CRASH_001', from = customer, to = toNumber, body = 'My water heater stopped working.') => ({
      headers: {},
      body: new URLSearchParams({ MessageSid: sid, From: from, To: to, Body: body, NumMedia: '0' }).toString()
    });
    const runSms = async (sid, from = customer, to = toNumber, body = 'My water heater stopped working.') =>
      load('../../netlify/functions/twilio-sms.js').handler(smsEvent(sid, from, to, body));
    const storedConvo = (client = state.currentClient, from = state.customer) => state.convos.get(key(client.id, from));
    const customerAttempts = () => state.sms.filter(message => message.recipient === state.customer);
    const successfulCustomerSms = () => customerAttempts().filter(message => message.status === 'sent');
    const ownerAlerts = () => state.sms.filter(message => message.recipient === state.currentClient?.owner_phone);

    class MockMessagingResponse {
      constructor() { this.messages = []; }
      message(body) { this.messages.push(body); }
    }
    global.Twilio = { twiml: { MessagingResponse: MockMessagingResponse } };
    const fallback = require('../../tools/twilio-fallback/functions/sms-fallback.js');
    const runFallback = (from = state.customer, to = toNumber, body = 'My water heater stopped working.', messageSid = null) => new Promise((resolve, reject) => {
      const messages = sid => ({
        fetch: async () => {
          state.messageFetchCalls.push(sid);
          if (state.faults.fallbackFetchThrow) throw new Error('QA inbound message fetch failed');
          return { dateCreated: state.inboundDateCreated };
        }
      });
      messages.list = async options => {
        state.listCalls.push(options);
        if (state.faults.fallbackListThrow) throw new Error('QA Twilio list failed');
        return state.sms
          .filter(message => message.sender === options.from && message.recipient === options.to && message.status === 'sent')
          .map(message => ({ dateCreated: message.dateCreated, status: message.status }));
      };
      messages.create = async message => { state.fallbackAlerts.push(message); return { sid: 'SM_QA_FALLBACK' }; };
      const client = { messages };
      fallback.handler({ FALLBACK_ALERT_PHONE: '+13185550888', getTwilioClient: () => client },
        { From: from, To: to, Body: body, ...(messageSid ? { MessageSid: messageSid } : {}) },
        (error, result) => error ? reject(error) : resolve(result));
    });
    const runRecovery = async now => load('../../netlify/functions/sms-recovery.js').run(now);
    const responseData = result => JSON.parse(result.body);
    const inboundCount = (convo = storedConvo()) => (convo?.messages || []).filter(message => message.direction === 'in').length;
    const crashSid = suffix => `SM_QA_CRASH_${suffix}`;

    try {
      const disabledClient = Object.assign(defaultClient(), { voice_greeting: 'Old greeting promising a text' });
      reset([disabledClient]);
      const workerUrl = 'https://tradetoolsmith.com/.netlify/functions/voice-texter-background';
      state.fetchHandler = async url => {
        state.fetchCalls.push({ url: String(url) });
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      };
      const disabledVoice = await load('../../netlify/functions/twilio-voice.js').handler({
        headers: {},
        body: new URLSearchParams({ CallSid: 'CA_QA_MCS_001', To: toNumber, From: customer }).toString()
      });
      const missedCallConvo = storedConvo();
      check('G-mcs-1', 'disabled voice flow records and alerts without invoking the SMS worker',
        state.fetchCalls.every(call => call.url !== workerUrl) && !/\btext\b/i.test(disabledVoice.body) &&
        disabledVoice.body.includes("Hi, thanks for calling QA Remediation Plumbing! We're on a job right now and can't pick up.") &&
        disabledVoice.body.includes("No problem — we'll make sure the team knows you called.") &&
        !disabledVoice.body.includes('Old greeting promising a text') &&
        missedCallConvo?.messages.some(message => message.direction === 'in' &&
          message.body === '[missed call]' && message.call_sid === 'CA_QA_MCS_001' &&
          message.voice_only === true) &&
        ownerAlerts().length === 1 && ownerAlerts()[0].body.includes('Automatic text-back is OFF') &&
        successfulCustomerSms().length === 0,
        `worker=${state.fetchCalls.length}, owner alerts=${ownerAlerts().length}`);

      const enabledClient = Object.assign({}, defaultClient(), {
        missed_call_sms: true, voice_greeting: 'Original production greeting'
      });
      reset([enabledClient]);
      let workerCalls = 0;
      state.fetchHandler = async url => {
        if (String(url) === workerUrl) workerCalls++;
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      };
      const enabledVoice = await load('../../netlify/functions/twilio-voice.js').handler({
        headers: {},
        body: new URLSearchParams({ CallSid: 'CA_QA_MCS_002', To: toNumber, From: customer }).toString()
      });
      const enabledMissedCall = storedConvo()?.messages.find(message => message.body === '[missed call]');
      const enabledOwnerEmail = state.mail.find(message => message.to === enabledClient.owner_email);
      check('G-mcs-2', 'enabled voice flow asks for press-2 consent without invoking the worker',
        workerCalls === 0 &&
        enabledVoice.body.includes("Hi, thanks for calling QA Remediation Plumbing! We're on a job right now and can't pick up.") &&
        enabledVoice.body.includes('press 2') &&
        enabledVoice.body.includes('message and data rates may apply') &&
        enabledVoice.body.includes('HELP') && enabledVoice.body.includes('STOP') &&
        enabledVoice.body.includes('slash S M S') &&
        !enabledVoice.body.includes('Original production greeting') &&
        enabledVoice.body.includes('<Gather input="speech dtmf" numDigits="1"') &&
        enabledVoice.body.includes("No problem — we'll make sure the team knows you called.") &&
        enabledMissedCall?.call_sid === 'CA_QA_MCS_002' && enabledMissedCall.voice_only === true &&
        ownerAlerts().length === 1 &&
        ownerAlerts()[0].body === `Missed call from ${customer} to QA Remediation Plumbing. Please call them back.` &&
        enabledOwnerEmail?.text === `Missed call from ${customer} to QA Remediation Plumbing. Please call them back.`,
        `worker calls=${workerCalls}, owner alerts=${ownerAlerts().length}, missed call recorded=${!!enabledMissedCall}`);

      reset([enabledClient]);
      const pressedCallSid = 'CA_QA_PRESS2_001';
      const press2Invocations = [];
      state.fetchHandler = async (url, options) => {
        if (String(url) === workerUrl) {
          const saved = copy(storedConvo());
          const params = new URLSearchParams(options.body);
          press2Invocations.push({
            savedConsent: saved?.sms_consent,
            savedInbound: saved?.messages.find(message => message.body === '[pressed 2 — asked for a text]'),
            params
          });
        }
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      };
      const press2 = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: customer, To: toNumber, Digits: '2', CallSid: pressedCallSid
        }).toString()
      });
      const press2Convo = storedConvo();
      const press2Params = press2Invocations[0]?.params;
      check('G-ivr-press2-1', 'pressing 2 saves call-bound consent before invoking the worker',
        press2.body.includes("Thanks — we're texting you now from this number. Talk soon.") &&
        press2Convo?.sms_consent?.method === 'ivr-keypress' &&
        press2Convo.sms_consent.digits === '2' &&
        press2Convo.sms_consent.call_sid === pressedCallSid &&
        press2Convo.sms_consent.number === toNumber &&
        press2Convo.sms_consent.script_version === 'ivr-2026-12-14' &&
        press2Invocations.length === 1 &&
        press2Invocations[0].savedConsent?.call_sid === pressedCallSid &&
        press2Invocations[0].savedInbound?.call_sid === pressedCallSid &&
        press2Invocations[0].savedInbound?.voice_only === true &&
        press2Params?.get('secret') === process.env.INTERNAL_WEBHOOK_SECRET &&
        press2Params?.get('caller') === customer &&
        press2Params?.get('toNumber') === toNumber &&
        press2Params?.get('clientId') === clientId &&
        press2Params?.get('callSid') === pressedCallSid,
        `invoke count=${press2Invocations.length}, saved SID=${press2Convo?.sms_consent?.call_sid}`);

      reset([enabledClient]);
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'closed',
        messages: [], created_at: new Date().toISOString()
      });
      let closedInvokeCount = 0;
      state.fetchHandler = async url => {
        if (String(url) === workerUrl) closedInvokeCount++;
        return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
      };
      const closedPress2 = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: customer, To: toNumber, Digits: '2', CallSid: 'CA_QA_PRESS2_CLOSED'
        }).toString()
      });
      check('G-ivr-press2-closed', 'pressing 2 on a closed thread records no consent and does not invoke the worker',
        closedPress2.body.includes("You've opted out of texts from us. Text START to this number to turn them back on. We'll let the team know you called.") &&
        !storedConvo()?.sms_consent && closedInvokeCount === 0 && state.sms.length === 0,
        `invoke count=${closedInvokeCount}, consent=${!!storedConvo()?.sms_consent}`);

      reset([disabledClient]);
      const disabledPress2 = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({
          From: customer, To: toNumber, Digits: '2', CallSid: 'CA_QA_PRESS2_DISABLED'
        }).toString()
      });
      check('G-ivr-press2-disabled', 'pressing 2 while SMS is disabled does not record consent',
        disabledPress2.body.includes("No problem — we'll make sure the team knows you called.") &&
        !storedConvo()?.sms_consent && state.fetchCalls.length === 0 && state.sms.length === 0,
        `consent=${!!storedConvo()?.sms_consent}, invokes=${state.fetchCalls.length}`);

      reset([disabledClient]);
      const speech = 'Please call about a roof leak.';
      const action = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({ From: customer, To: toNumber, SpeechResult: speech }).toString()
      });
      const digitsAction = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({ From: customer, To: toNumber, Digits: '1' }).toString()
      });
      const noSpeechAction = await load('../../netlify/functions/twilio-voice-action.js').handler({
        headers: {},
        body: new URLSearchParams({ From: customer, To: toNumber }).toString()
      });
      check('G-mcs-3', 'disabled voice speech is saved and escalated without AI or caller SMS',
        action.body.includes("Got it — we've passed your message to the team.") &&
        digitsAction.body.includes('<Dial') &&
        digitsAction.body.includes("Sorry, nobody could pick up — we've let the team know you called.") &&
        noSpeechAction.body.includes("Thanks for calling — we'll make sure the team knows you called.") &&
        storedConvo()?.messages.some(message => message.direction === 'in' && message.body === speech + ' [left by voice]' && message.voice_only === true) &&
        state.thinkCalls === 0 && successfulCustomerSms().length === 0 && ownerAlerts().length === 1 &&
        ownerAlerts()[0].body.includes(speech),
        `think=${state.thinkCalls}, customer SMS=${successfulCustomerSms().length}, owner=${ownerAlerts().length}`);

      reset([disabledClient]);
      const worker = await load('../../netlify/functions/voice-texter-background.js').handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET, caller: customer, toNumber,
          clientId, callSid: 'CA_QA_MCS_003'
        }).toString()
      });
      check('G-mcs-4', 'background worker returns no consent without a matching call-bound grant',
        worker.statusCode === 200 && worker.body === 'no consent' && state.sms.length === 0,
        `status=${worker.statusCode}, sends=${state.sms.length}`);

      reset([defaultClient()]);
      const helpResult = await runSms('SM_QA_HELP_001', customer, toNumber, '  hElP  ');
      const infoResult = await runSms('SM_QA_INFO_001', customer, toNumber, ' INFO ');
      const helpConvo = storedConvo();
      check('G-help-1', 'HELP and INFO are saved without AI or any SMS reply',
        helpResult.statusCode === 200 && helpResult.body === '<Response/>' &&
        infoResult.statusCode === 200 && infoResult.body === '<Response/>' &&
        helpConvo?.messages.filter(message => message.direction === 'in').length === 2 &&
        !helpConvo?.processing && state.thinkCalls === 0 && state.sms.length === 0,
        `inbound=${helpConvo?.messages.filter(message => message.direction === 'in').length}, think=${state.thinkCalls}, sends=${state.sms.length}`);

      reset([enabledClient]);
      const noConsentWorker = await load('../../netlify/functions/voice-texter-background.js').handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET, caller: customer, toNumber,
          clientId, callSid: 'CA_QA_WORKER_NO_CONSENT'
        }).toString()
      });
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        sms_consent: { call_sid: 'CA_QA_WORKER_DIFFERENT_SID' },
        messages: [], created_at: new Date().toISOString()
      });
      const mismatchedConsentWorker = await load('../../netlify/functions/voice-texter-background.js').handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET, caller: customer, toNumber,
          clientId, callSid: 'CA_QA_WORKER_MISMATCH'
        }).toString()
      });
      check('G-worker-consent-1', 'worker sends nothing without matching call-bound consent',
        noConsentWorker.statusCode === 200 && noConsentWorker.body === 'no consent' &&
        mismatchedConsentWorker.statusCode === 200 && mismatchedConsentWorker.body === 'no consent' &&
        state.sms.length === 0 && state.thinkCalls === 0,
        `no consent=${noConsentWorker.body}, mismatched=${mismatchedConsentWorker.body}, sends=${state.sms.length}`);

      reset([enabledClient]);
      const openerCallSid = 'CA_QA_OPENER_SID_001';
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        sms_consent: { call_sid: openerCallSid }, messages: [], created_at: new Date().toISOString()
      });
      const confirmationText = `${enabledClient.business_name}: Thanks for calling — sorry we missed you! What can we help you with? Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
      const openerWorker = load('../../netlify/functions/voice-texter-background.js');
      await openerWorker.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET, caller: customer, toNumber,
          clientId, callSid: openerCallSid
        }).toString()
      });
      await openerWorker.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET, caller: customer, toNumber,
          clientId, callSid: openerCallSid
        }).toString()
      });
      const openerMessage = storedConvo()?.messages.find(message => message.direction === 'out');
      check('G-call-sid-1', 'voice opener stores its call SID',
        state.sms.filter(message => message.recipient === customer).length === 1 &&
        openerMessage?.call_sid === openerCallSid &&
        openerMessage.body === confirmationText &&
        (openerMessage.body.match(/\bSTOP\b/g) || []).length === 1 &&
        state.thinkCalls === 0 && state.mail.length === 0,
        `call_sid=${openerMessage?.call_sid || 'missing'}, sends=${state.sms.filter(message => message.recipient === customer).length}`);

      const reconcileClient = Object.assign({}, disabledClient, { number: toNumber });
      reset([reconcileClient]);
      state.fetchHandler = async () => ({
        ok: true, status: 200,
        json: async () => ({ calls: [{
          direction: 'inbound', from: customer, start_time: new Date(Date.now() - 3600000).toISOString(),
          status: 'no-answer', duration: '0'
        }] }),
        text: async () => ''
      });
      const reconcile = await load('../../netlify/functions/call-reconcile.js').handler();
      check('G-mcs-5', 'disabled missed-call reconciliation records the gap without sending SMS',
        JSON.parse(reconcile.body).gaps === 1 && state.sms.length === 0 &&
        state.mail.some(message => message.text.includes('NOT RECOVERED')),
        `gaps=${JSON.parse(reconcile.body).gaps}, SMS=${state.sms.length}`);

      const enabledReconcileClient = Object.assign({}, enabledClient, { number: toNumber });
      const handledCallSid = 'CA_QA_RECONCILE_HANDLED_001';
      reset([enabledReconcileClient]);
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        messages: [{
          direction: 'in', body: '[missed call]',
          at: new Date(Date.now() - 3600000).toISOString(),
          call_sid: handledCallSid, voice_only: true
        }],
        created_at: new Date(Date.now() - 3600000).toISOString()
      });
      state.fetchHandler = async () => ({
        ok: true, status: 200,
        json: async () => ({ calls: [{
          sid: handledCallSid, direction: 'inbound', from: customer,
          start_time: new Date(Date.now() - 3600000).toISOString(),
          status: 'no-answer', duration: '0'
        }] }),
        text: async () => ''
      });
      const handledReconcile = await load('../../netlify/functions/call-reconcile.js').handler();
      check('G-reconcile-handled-1', 'voice-only call record prevents recovery and NOT RECOVERED alert',
        JSON.parse(handledReconcile.body).gaps === 0 && state.sms.length === 0 &&
        !state.mail.some(message => message.text.includes('NOT RECOVERED')),
        `gaps=${JSON.parse(handledReconcile.body).gaps}, SMS=${state.sms.length}`);

      const recoveryCallSid = 'CA_QA_RECONCILE_SID_001';
      reset([enabledReconcileClient]);
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        sms_consent: { method: 'ivr-keypress', digits: '2', call_sid: recoveryCallSid },
        messages: [{
          direction: 'in', body: '[missed call]', call_sid: recoveryCallSid,
          at: new Date(Date.now() - 3600000).toISOString(), voice_only: true
        }, {
          direction: 'out', body: 'Failed opener', call_sid: recoveryCallSid,
          at: new Date(Date.now() - 3500000).toISOString(), failed: true
        }],
        created_at: new Date(Date.now() - 3600000).toISOString()
      });
      state.fetchHandler = async () => ({
        ok: true, status: 200,
        json: async () => ({ calls: [{
          sid: recoveryCallSid, direction: 'inbound', from: customer,
          start_time: new Date(Date.now() - 3600000).toISOString(),
          status: 'no-answer', duration: '0'
        }] }),
        text: async () => ''
      });
      const recovered = await load('../../netlify/functions/call-reconcile.js').handler();
      const recoveryMessage = storedConvo()?.messages.find(message => message.recovered);
      check('G-call-sid-2', 'call reconciliation recovers only matching consent and stores the call SID',
        JSON.parse(recovered.body).gaps === 0 &&
        state.sms.filter(message => message.recipient === customer).length === 1 &&
        recoveryMessage?.call_sid === recoveryCallSid &&
        recoveryMessage.body === confirmationText &&
        !state.mail.some(message => message.text.includes('NOT RECOVERED')),
        `call_sid=${recoveryMessage?.call_sid || 'missing'}, gaps=${JSON.parse(recovered.body).gaps}`);

      const RealDate = global.Date;
      let followupNow = Date.parse('2025-01-15T18:00:00.000Z');
      global.Date = class MockDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [followupNow])); }
        static now() { return followupNow; }
      };
      try {
        reset([disabledClient]);
        const voiceOnlyAt = new RealDate(followupNow).toISOString();
        state.convos.set(key(clientId, customer), {
          client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
          messages: [
            { direction: 'in', body: '[missed call]', at: voiceOnlyAt, voice_only: true },
            { direction: 'in', body: 'Please call about a roof leak. [left by voice]', at: voiceOnlyAt, voice_only: true }
          ],
          written_consent_at: voiceOnlyAt,
          created_at: voiceOnlyAt
        });
        const followups = load('../../netlify/functions/followup-sequence.js');
        followupNow += 4 * 24 * 3600000;
        await followups.handler();
        check('G-mcs-6', 'voice-only missed-call and speech entries do not trigger follow-ups',
          successfulCustomerSms().length === 0,
          `customer SMS=${successfulCustomerSms().length}`);

        const withRealInbound = storedConvo();
        withRealInbound.messages.push({
          direction: 'in', body: 'I need a water heater repair.',
          at: new RealDate(followupNow - 3600000).toISOString()
        });
        await store.saveConvo(clientId, customer, withRealInbound);
        await followups.handler();
        const beforeDue = successfulCustomerSms().length;
        followupNow += 3600000;
        await followups.handler();
        check('G-mcs-7', 'a real inbound SMS restores follow-up eligibility at the normal interval',
          beforeDue === 0 && successfulCustomerSms().length === 1,
          `before due=${beforeDue}, at due=${successfulCustomerSms().length}`);

        reset([enabledClient]);
        followupNow = Date.parse('2025-01-15T18:00:00.000Z');
        state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' });
        await load('../../netlify/functions/twilio-voice-action.js').handler({
          headers: {},
          body: new URLSearchParams({
            From: customer, To: toNumber, Digits: '2', CallSid: 'CA_QA_MCS_008'
          }).toString()
        });
        const enabledVoicemail = storedConvo();
        enabledVoicemail.written_consent_at = new RealDate(followupNow).toISOString();
        enabledVoicemail.service = 'water heater repair';
        enabledVoicemail.messages.push({
          direction: 'in', body: 'I still need a water heater repair.',
          at: new RealDate(followupNow).toISOString()
        });
        await store.saveConvo(clientId, customer, enabledVoicemail);
        const enabledInbound = enabledVoicemail?.messages.find(message => message.direction === 'in');
        followupNow += 3 * 3600000;
        state.sms.length = 0;
        await load('../../netlify/functions/followup-sequence.js').handler();
        check('G-mcs-8', 'press-2 consent followed by a real text remains eligible with written consent',
          enabledInbound?.body === '[pressed 2 — asked for a text]' && enabledInbound.voice_only === true &&
          enabledVoicemail.sms_consent?.call_sid === 'CA_QA_MCS_008' &&
          successfulCustomerSms().length === 1,
          `consent SID=${enabledVoicemail.sms_consent?.call_sid}, follow-up SMS=${successfulCustomerSms().length}`);

        const inboundAt = new RealDate(Date.parse('2025-01-15T15:00:00.000Z')).toISOString();
        reset([defaultClient()]);
        followupNow = Date.parse('2025-01-15T18:00:00.000Z');
        state.convos.set(key(clientId, customer), {
          client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
          messages: [{ direction: 'in', body: 'Need a water heater repair.', at: inboundAt }],
          created_at: inboundAt
        });
        state.sms.length = 0;
        await load('../../netlify/functions/followup-sequence.js').handler();
        check('G-consent-followup-1', 'due follow-up is withheld without written consent',
          successfulCustomerSms().length === 0,
          `customer SMS=${successfulCustomerSms().length}`);

        reset([defaultClient()]);
        state.convos.set(key(clientId, customer), {
          client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
          messages: [{ direction: 'in', body: 'Need a water heater repair.', at: inboundAt }],
          written_consent_at: inboundAt, created_at: inboundAt
        });
        state.sms.length = 0;
        await load('../../netlify/functions/followup-sequence.js').handler();
        check('G-consent-followup-2', 'due follow-up sends when written consent is present',
          successfulCustomerSms().length === 1,
          `customer SMS=${successfulCustomerSms().length}`);

        const reviewClient = Object.assign({}, defaultClient(), {
          google_review_link: 'https://reviews.example/qa'
        });
        const reviewRequestAt = new RealDate(followupNow - 3600000).toISOString();
        reset([reviewClient]);
        state.convos.set(key(clientId, customer), {
          client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
          messages: [{ direction: 'in', body: 'Need a water heater repair.', at: inboundAt }],
          review_request_at: reviewRequestAt, created_at: inboundAt
        });
        state.sms.length = 0;
        await load('../../netlify/functions/review-requests.js').handler();
        check('G-consent-review-1', 'review request is withheld without written consent',
          successfulCustomerSms().length === 0,
          `customer SMS=${successfulCustomerSms().length}`);

        reset([reviewClient]);
        state.convos.set(key(clientId, customer), {
          client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
          messages: [{ direction: 'in', body: 'Need a water heater repair.', at: inboundAt }],
          written_consent_at: inboundAt, review_request_at: reviewRequestAt, created_at: inboundAt
        });
        state.sms.length = 0;
        await load('../../netlify/functions/review-requests.js').handler();
        check('G-consent-review-2', 'review request sends when written consent is present',
          successfulCustomerSms().length === 1,
          `customer SMS=${successfulCustomerSms().length}`);
      } finally {
        global.Date = RealDate;
      }

      reset([defaultClient()]);
      state.faults.clientLookupOnce = true;
      let handler = load('../../netlify/functions/twilio-sms.js').handler;
      const crashLogs = [];
      const realConsoleError = console.error;
      console.error = (...args) => crashLogs.push(args);
      let result;
      try { result = await handler(smsEvent(crashSid('CLIENT'))); }
      finally { console.error = realConsoleError; }
      const clientLookupFallback = await runFallback();
      const clientLookupDuplicate = await handler(smsEvent(crashSid('CLIENT')));
      check('G-crash-1', 'client lookup failure returns 500, alerts nobody, and fallback sends once',
        result.statusCode === 500 && clientLookupDuplicate.statusCode === 200 &&
        state.sms.length === 0 && ownerAlerts().length === 0 &&
        clientLookupFallback.messages.length === 1 &&
        crashLogs.some(args => args.length === 3 && args[0] === 'sms processing interrupted' &&
          args[1] === crashSid('CLIENT') && args[2] === 'QA client lookup failed') &&
        !crashLogs.flat().join(' ').includes(customer) &&
        successfulCustomerSms().length + clientLookupFallback.messages.length <= 1,
        `status=${result.statusCode}, fallback=${clientLookupFallback.messages.length}`);

      reset([defaultClient()]);
      state.faults.getConvoOnce = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('GETCONVO')));
      const getConvoFallback = await runFallback();
      const getConvoDuplicate = await handler(smsEvent(crashSid('GETCONVO')));
      check('G-crash-2', 'conversation lookup failure is recovered to durable inbound state',
        result.statusCode === 500 && getConvoDuplicate.statusCode === 200 &&
        storedConvo()?.messages.some(message => message.direction === 'in' && message.sid === crashSid('GETCONVO')) &&
        ownerAlerts().length <= 1 && getConvoFallback.messages.length === 1 &&
        successfulCustomerSms().length + getConvoFallback.messages.length <= 1,
        `status=${result.statusCode}, inbound=${inboundCount()}, alerts=${ownerAlerts().length}`);

      reset([defaultClient()]);
      state.faults.saveAt = 1;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('INITIALSAVE')));
      const initialSaveFallback = await runFallback();
      const initialSaveDuplicate = await handler(smsEvent(crashSid('INITIALSAVE')));
      check('G-crash-3', 'initial persistence failure retries the durable inbound save before fallback',
        result.statusCode === 500 && initialSaveDuplicate.statusCode === 200 &&
        storedConvo()?.messages.some(message => message.direction === 'in' && message.sid === crashSid('INITIALSAVE')) &&
        !storedConvo()?.processing && ownerAlerts().length <= 1 && initialSaveFallback.messages.length === 1 &&
        successfulCustomerSms().length + initialSaveFallback.messages.length <= 1,
        `status=${result.statusCode}, inbound=${inboundCount()}, fallback=${initialSaveFallback.messages.length}`);

      reset([defaultClient()]);
      state.faults.sendThrow = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('SENDTHROW')));
      const sendThrowFallback = await runFallback();
      const throwConvo = storedConvo();
      const throwDuplicate = await handler(smsEvent(crashSid('SENDTHROW')));
      check('G-crash-4', 'customer send throw returns 200 after attempt and persists interruption',
        result.statusCode === 200 && throwDuplicate.statusCode === 200 &&
        customerAttempts().length === 1 && throwConvo?.interrupted?.reply_sent === true &&
        throwConvo.messages.some(message => message.direction === 'in' && message.sid === crashSid('SENDTHROW')) &&
        !throwConvo.processing && ownerAlerts().length <= 1 &&
        successfulCustomerSms().length + sendThrowFallback.messages.length <= 1,
        `status=${result.statusCode}, customer attempts=${customerAttempts().length}, fallback=${sendThrowFallback.messages.length}`);

      reset([defaultClient()]);
      state.faults.sendFalse = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('SENDFALSE')));
      const sendFalseFallback = await runFallback();
      const falseConvo = storedConvo();
      const falseDuplicate = await handler(smsEvent(crashSid('SENDFALSE')));
      check('G-crash-5', 'unknown customer send outcome is failed and not retried',
        result.statusCode === 200 && falseDuplicate.statusCode === 200 &&
        customerAttempts().length === 1 && falseConvo?.messages.some(message => message.direction === 'out' && message.failed) &&
        state.mail.some(message => message.subject.includes('interrupted text')) && ownerAlerts().length <= 1 &&
        successfulCustomerSms().length + sendFalseFallback.messages.length <= 1,
        `status=${result.statusCode}, customer attempts=${customerAttempts().length}, fallback=${sendFalseFallback.messages.length}`);

      reset([defaultClient()]);
      state.faults.saveAt = 2;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('FINALSAVE')));
      const finalSaveFallback = await runFallback();
      const finalSaveDuplicate = await handler(smsEvent(crashSid('FINALSAVE')));
      check('G-crash-6', 'final save failure after a reply does not produce a fallback double text',
        result.statusCode === 200 && finalSaveDuplicate.statusCode === 200 &&
        customerAttempts().length === 1 && successfulCustomerSms().length + finalSaveFallback.messages.length <= 1 &&
        finalSaveFallback.messages.length === 0 && storedConvo()?.interrupted?.reply_sent === true &&
        ownerAlerts().length <= 1,
        `customer SMS=${customerAttempts().length}, holding=${finalSaveFallback.messages.length}`);

      reset([defaultClient()]);
      state.brainReply = { reply: 'QA qualified reply', qualified: true, name: 'QA Customer', service: 'roof repair', summary: 'Qualified test' };
      state.faults.saveLead = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('SAVELEAD')));
      const saveLeadFallback = await runFallback();
      const saveLeadDuplicate = await handler(smsEvent(crashSid('SAVELEAD')));
      check('G-crash-7', 'lead persistence failure preserves inbound state and avoids duplicate alerts or texts',
        result.statusCode === 200 && saveLeadDuplicate.statusCode === 200 &&
        storedConvo()?.messages.some(message => message.direction === 'in' && message.sid === crashSid('SAVELEAD')) &&
        customerAttempts().length === 1 && ownerAlerts().length <= 1 && saveLeadFallback.messages.length === 0,
        `customer SMS=${customerAttempts().length}, owner alerts=${ownerAlerts().length}, fallback=${saveLeadFallback.messages.length}`);

      reset([defaultClient()]);
      state.brainReply = { reply: 'QA qualified reply', qualified: true, name: 'QA Customer', service: 'roof repair', summary: 'Qualified test' };
      state.faults.ownerAlertThrow = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('OWNERALERT')));
      const ownerAlertFallback = await runFallback();
      const ownerAlertDuplicate = await handler(smsEvent(crashSid('OWNERALERT')));
      check('G-crash-8', 'owner-alert delivery exception is contained after the customer reply',
        result.statusCode === 200 && ownerAlertDuplicate.statusCode === 200 &&
        customerAttempts().length === 1 && storedConvo()?.messages.some(message => message.direction === 'in' && message.sid === crashSid('OWNERALERT')) &&
        ownerAlerts().length === 1 && ownerAlertFallback.messages.length === 0,
        `status=${result.statusCode}, owner attempts=${ownerAlerts().length}, fallback=${ownerAlertFallback.messages.length}`);

      reset([defaultClient()]);
      state.faults.thinkThrow = true;
      state.faults.sendFalse = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent(crashSid('FALLBACKFAIL')));
      const failedFallbackReply = storedConvo()?.messages.find(message => message.direction === 'out');
      const failedFallbackDelivery = await runFallback();
      const failedFallbackDuplicate = await handler(smsEvent(crashSid('FALLBACKFAIL')));
      check('G-crash-9', 'failed AI fallback reply is recorded and the same SID cannot retry it',
        result.statusCode === 200 && failedFallbackDuplicate.statusCode === 200 &&
        failedFallbackReply?.fallback === true && failedFallbackReply.failed === true &&
        customerAttempts().length === 1 && state.mail.some(message => message.subject.includes('interrupted text')) &&
        successfulCustomerSms().length + failedFallbackDelivery.messages.length <= 1,
        `customer attempts=${customerAttempts().length}, fallback=${failedFallbackDelivery.messages.length}`);

      reset([defaultClient()]);
      state.faults.thinkNever = true;
      const killSid1 = crashSid('KILL001');
      const killedBeforeReply = load('../../netlify/functions/twilio-sms.js').handler(smsEvent(killSid1));
      for (let i = 0; i < 30 && !storedConvo()?.processing; i++) await sleep(10);
      const killFallback1 = await runFallback();
      const sweepNow1 = Date.now() + 6 * 60e3;
      state.fetchHandler = async url => ({
        ok: true, status: 200,
        json: async () => ({ messages: [{
          sid: killSid1, from: customer, to: toNumber, direction: 'inbound',
          body: 'My water heater stopped working.', num_media: '0',
          date_sent: new Date(sweepNow1 - 6 * 60e3).toISOString()
        }] }),
        text: async () => ''
      });
      const killSweep1 = responseData(await runRecovery(sweepNow1));
      const alertsAfterKill1 = ownerAlerts().length;
      const killSweepAgain1 = responseData(await runRecovery(sweepNow1 + 5 * 60e3));
      check('G-kill-1', 'killed processing without a reply gets one fallback hold and one stalled recovery alert',
        !!killedBeforeReply && killFallback1.messages.length === 1 &&
        killSweep1.stalled === 1 && killSweepAgain1.stalled === 0 &&
        inboundCount() === 1 && alertsAfterKill1 === 1 && ownerAlerts().length === 1 &&
        successfulCustomerSms().length === 0,
        `holding=${killFallback1.messages.length}, stalled=${killSweep1.stalled}/${killSweepAgain1.stalled}`);

      reset([defaultClient()]);
      state.faults.saveHangAt = 2;
      const killSid2 = crashSid('KILL002');
      const killedAfterReply = load('../../netlify/functions/twilio-sms.js').handler(smsEvent(killSid2));
      for (let i = 0; i < 30 && (!storedConvo()?.processing || !successfulCustomerSms().length); i++) await sleep(10);
      const killFallback2 = await runFallback();
      const sweepNow2 = Date.now() + 6 * 60e3;
      state.fetchHandler = async () => ({
        ok: true, status: 200,
        json: async () => ({ messages: [{
          sid: killSid2, from: customer, to: toNumber, direction: 'inbound',
          body: 'My water heater stopped working.', num_media: '0',
          date_sent: new Date(sweepNow2 - 6 * 60e3).toISOString()
        }] }),
        text: async () => ''
      });
      const killSweep2 = responseData(await runRecovery(sweepNow2));
      const alertsAfterKill2 = ownerAlerts().length;
      const killSweepAgain2 = responseData(await runRecovery(sweepNow2 + 5 * 60e3));
      check('G-kill-2', 'killed final save is recognized as already replied and recovered once',
        !!killedAfterReply && killFallback2.messages.length === 0 &&
        state.fallbackAlerts[0]?.body === `SYSTEM FALLBACK — primary webhook errored after the system had already replied.\nFrom: ${customer}\nMessage: My water heater stopped working.\nCheck the thread.` &&
        killSweep2.stalled === 1 && killSweepAgain2.stalled === 0 &&
        inboundCount() === 1 && alertsAfterKill2 === 1 && ownerAlerts().length === 1 &&
        successfulCustomerSms().length === 1,
        `customer SMS=${successfulCustomerSms().length}, holding=${killFallback2.messages.length}, stalled=${killSweep2.stalled}/${killSweepAgain2.stalled}`);

      const oldMessage = (sid, from = customer, body = 'My water heater stopped working.', at = Date.now() - 10 * 60e3) => ({
        sid, from, to: toNumber, direction: 'inbound', body, num_media: '0', date_sent: new Date(at).toISOString()
      });
      reset([defaultClient()]);
      const recoveryNow1 = Date.now();
      const photoMessage = Object.assign(oldMessage('SM_QA_SWEEP_001', customer), { num_media: '2' });
      state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ messages: [photoMessage] }), text: async () => '' });
      const sweepMissing = responseData(await runRecovery(recoveryNow1));
      const recoveredConvo = storedConvo();
      check('G-sweep-1', 'missing inbound is backfilled with SID and interruption state',
        sweepMissing.recovered === 1 && recoveredConvo?.messages.some(message => message.sid === 'SM_QA_SWEEP_001' &&
          message.recovered && message.media === 2 && message.body.endsWith(' [sent photo(s)]')) &&
        recoveredConvo?.interrupted?.sid === 'SM_QA_SWEEP_001' && ownerAlerts().length === 1,
        `recovered=${sweepMissing.recovered}, owner alerts=${ownerAlerts().length}`);

      const firstSweepAlerts = ownerAlerts().length;
      const sweepRepeat = responseData(await runRecovery(recoveryNow1 + 1000));
      check('G-sweep-2', 'recovery rerun is idempotent for inbound and contractor alert',
        sweepRepeat.recovered === 0 && inboundCount() === 1 && ownerAlerts().length === firstSweepAlerts,
        `recovered=${sweepRepeat.recovered}, inbound=${inboundCount()}, alerts=${ownerAlerts().length}`);

      reset([defaultClient()]);
      const handledAt = new Date(recoveryNow1 - 10 * 60e3).toISOString();
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        messages: [{ direction: 'in', body: 'My water heater stopped working.', at: handledAt, sid: 'SM_QA_SWEEP_003' }],
        created_at: handledAt
      });
      state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ messages: [oldMessage('SM_QA_SWEEP_003', customer, undefined, recoveryNow1 - 10 * 60e3)] }), text: async () => '' });
      const sweepHandled = responseData(await runRecovery(recoveryNow1));
      check('G-sweep-3', 'already handled inbound with matching SID is left untouched',
        sweepHandled.recovered === 0 && state.saveCalls === 0 && inboundCount() === 1 && ownerAlerts().length === 0,
        `recovered=${sweepHandled.recovered}, saves=${state.saveCalls}`);

      reset([defaultClient()]);
      state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ messages: [oldMessage('SM_QA_SWEEP_004', customer, undefined, Date.now() - 2 * 60e3)] }), text: async () => '' });
      const sweepRecent = responseData(await runRecovery(Date.now()));
      check('G-sweep-4', 'inbound newer than three minutes is skipped',
        sweepRecent.checked === 0 && sweepRecent.recovered === 0 && !storedConvo() && ownerAlerts().length === 0,
        `checked=${sweepRecent.checked}, recovered=${sweepRecent.recovered}`);

      reset([defaultClient()]);
      const legacyAt = new Date(recoveryNow1 - 10 * 60e3).toISOString();
      state.convos.set(key(clientId, customer), {
        client_id: clientId, customer_phone: customer, channel: 'sms', status: 'active',
        messages: [{ direction: 'in', body: 'My water heater stopped working. [sent photo(s)]', at: legacyAt }],
        created_at: legacyAt
      });
      state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ messages: [oldMessage('SM_QA_SWEEP_005', customer, undefined, recoveryNow1 - 10 * 60e3)] }), text: async () => '' });
      const sweepLegacy = responseData(await runRecovery(recoveryNow1));
      check('G-sweep-5', 'legacy inbound body and timestamp match prevents a backfill',
        sweepLegacy.recovered === 0 && inboundCount() === 1 && ownerAlerts().length === 0,
        `recovered=${sweepLegacy.recovered}, inbound=${inboundCount()}`);

      reset([defaultClient()]);
      state.fetchHandler = async () => ({ ok: true, status: 200, json: async () => ({ messages: [oldMessage('SM_QA_SWEEP_006', customer, 'STOP')] }), text: async () => '' });
      const sweepStop = responseData(await runRecovery(recoveryNow1));
      check('G-sweep-6', 'STOP backfill closes the conversation without alerting',
        sweepStop.recovered === 1 && storedConvo()?.status === 'closed' &&
        storedConvo()?.messages.some(message => message.sid === 'SM_QA_SWEEP_006') && ownerAlerts().length === 0,
        `status=${storedConvo()?.status}, alerts=${ownerAlerts().length}`);

      reset([defaultClient(), Object.assign({}, defaultClient(), { twilio_number: '+13185158268', number: '+13185158268' })]);
      state.fetchHandler = async url => {
        const requested = new URL(String(url));
        if (requested.searchParams.get('To') === toNumber) {
          return {
            ok: true, status: 200,
            json: async () => ({ messages: [
              oldMessage('SM_QA_SWEEP_OWN', '+13185158268'),
              oldMessage('SM_QA_SWEEP_OWNER', '+13185550999')
            ] }),
            text: async () => ''
          };
        }
        throw new Error('QA Twilio API unavailable');
      };
      const sweepErrorsAndOwn = responseData(await runRecovery(recoveryNow1));
      check('G-sweep-7', 'Twilio API errors are counted while own-number and owner senders are skipped',
        sweepErrorsAndOwn.errors === 1 && sweepErrorsAndOwn.checked === 0 &&
        sweepErrorsAndOwn.recovered === 0 && ownerAlerts().length === 0,
        `errors=${sweepErrorsAndOwn.errors}, checked=${sweepErrorsAndOwn.checked}`);

      reset([defaultClient()]);
      state.faults.sendFalse = true;
      handler = load('../../netlify/functions/twilio-sms.js').handler;
      result = await handler(smsEvent('SM_QA_TWDOWN_001'));
      const failedOutbound = storedConvo()?.messages.find(message => message.direction === 'out');
      const twdownDuplicate = await handler(smsEvent('SM_QA_TWDOWN_001'));
      check('G-twdown-1', 'failed reply is marked, alerted by email, and never resent',
        result.statusCode === 200 && twdownDuplicate.statusCode === 200 &&
        failedOutbound?.failed === true && customerAttempts().length === 1 &&
        state.mail.some(message => message.subject.includes('interrupted text') && message.text.includes('qa-remediation-token')) &&
        ownerAlerts().length <= 1,
        `customer attempts=${customerAttempts().length}, owner alerts=${ownerAlerts().length}, mail=${state.mail.length}`);

      const responseOnListError = await (async () => {
        reset([defaultClient()]);
        state.faults.fallbackListThrow = true;
        return runFallback();
      })();
      check('G-twdown-2', 'fallback list failure preserves the existing holding reply and alert',
        responseOnListError.messages.length === 1 &&
        state.fallbackAlerts[0]?.body.startsWith('SYSTEM FALLBACK ACTIVE — a customer texted during an outage.'),
        `holding=${responseOnListError.messages.length}, alert=${state.fallbackAlerts[0]?.body.slice(0, 32)}`);

      reset([defaultClient()]);
      const beforeInboundNow = Date.now();
      state.inboundDateCreated = new Date(beforeInboundNow - 30000).toISOString();
      state.sms.push({
        sender: toNumber, recipient: state.customer, body: 'Reply to the previous message.',
        status: 'sent', dateCreated: new Date(beforeInboundNow - 90000).toISOString()
      });
      const priorReplyFallback = await runFallback(
        state.customer, toNumber, 'A new question.', 'SM_QA_FB_PRIOR_REPLY'
      );
      check('G-fb-1', 'reply sent before the inbound message does not suppress the holding reply',
        priorReplyFallback.messages.length === 1 &&
        state.fallbackAlerts[0]?.body.startsWith('SYSTEM FALLBACK ACTIVE — a customer texted during an outage.') &&
        state.messageFetchCalls.includes('SM_QA_FB_PRIOR_REPLY'),
        `holding=${priorReplyFallback.messages.length}, fetches=${state.messageFetchCalls.length}`);

      reset([defaultClient()]);
      const afterInboundNow = Date.now();
      state.inboundDateCreated = new Date(afterInboundNow - 60000).toISOString();
      state.sms.push({
        sender: toNumber, recipient: state.customer, body: 'Reply to this message.',
        status: 'sent', dateCreated: new Date(afterInboundNow - 30000).toISOString()
      });
      const afterInboundFallback = await runFallback(
        state.customer, toNumber, 'A new question.', 'SM_QA_FB_AFTER_REPLY'
      );
      check('G-fb-2', 'reply sent after the inbound message suppresses holding text and alerts',
        afterInboundFallback.messages.length === 0 &&
        state.fallbackAlerts[0]?.body.startsWith('SYSTEM FALLBACK — primary webhook errored after the system had already replied.') &&
        state.messageFetchCalls.includes('SM_QA_FB_AFTER_REPLY'),
        `holding=${afterInboundFallback.messages.length}, alert=${state.fallbackAlerts.length}`);

      reset([defaultClient()]);
      const failedFetchNow = Date.now();
      state.faults.fallbackFetchThrow = true;
      state.inboundDateCreated = new Date(failedFetchNow - 30000).toISOString();
      state.sms.push({
        sender: toNumber, recipient: state.customer, body: 'Recent reply before unavailable timestamp.',
        status: 'sent', dateCreated: new Date(failedFetchNow - 90000).toISOString()
      });
      const failedFetchFallback = await runFallback(
        state.customer, toNumber, 'A new question.', 'SM_QA_FB_FETCH_ERROR'
      );
      check('G-fb-3', 'inbound timestamp fetch failure falls back to the existing recent window',
        failedFetchFallback.messages.length === 0 &&
        state.fallbackAlerts[0]?.body.startsWith('SYSTEM FALLBACK — primary webhook errored after the system had already replied.') &&
        state.messageFetchCalls.includes('SM_QA_FB_FETCH_ERROR'),
        `holding=${failedFetchFallback.messages.length}, fetches=${state.messageFetchCalls.length}`);
    } finally {
      store.getClientByNumber = storeFns.getClientByNumber;
      store.getConvo = storeFns.getConvo;
      store.saveConvo = storeFns.saveConvo;
      store.saveLead = storeFns.saveLead;
      store.getJson = storeFns.getJson;
      store.putJson = storeFns.putJson;
      store.putJsonIfNew = storeFns.putJsonIfNew;
      store.listClients = storeFns.listClients;
      store.listConvos = storeFns.listConvos;
      twilioLib.sendSms = oldSendSms;
      twilioLib.validSignature = oldSignature;
      mailLib.send = oldMailSend;
      brain.think = oldThink;
      metrics.smsInbound = oldMetrics.smsInbound;
      metrics.webhookRejected = oldMetrics.webhookRejected;
      metrics.voiceEvent = oldMetrics.voiceEvent;
      metrics.incr = oldMetrics.incr;
      global.fetch = oldFetch;
      if (oldTwilioGlobal === undefined) delete global.Twilio;
      else global.Twilio = oldTwilioGlobal;
      for (const name of envKeys) {
        if (oldEnv[name] === undefined) delete process.env[name];
        else process.env[name] = oldEnv[name];
      }
      for (const relative of [
        '../../netlify/functions/twilio-voice.js',
        '../../netlify/functions/twilio-voice-action.js',
        '../../netlify/functions/voice-texter-background.js',
        '../../netlify/functions/call-reconcile.js',
        '../../netlify/functions/twilio-sms.js',
        '../../netlify/functions/sms-recovery.js'
      ]) delete require.cache[require.resolve(relative)];
      if (oldAlertsCache) require.cache[require.resolve('../../netlify/lib/alerts.js')] = oldAlertsCache;
      else delete require.cache[require.resolve('../../netlify/lib/alerts.js')];
    }
  }

  // ── founder callback form contract ─────────────────────────────────────
  console.log('Founder callback form contract');
  {
    const siteDir = path.join(__dirname, '../../site');
    const exactNotice = '<p class="notice">By tapping below, you agree Jacob may call you about your request. <a href="/privacy.html" target="_blank">Privacy policy</a> / <a href="/terms.html" target="_blank">terms</a>.</p>';
    const removedFields = ['email', 'problem', 'hours_per_week', 'current_method', 'intent', 'business', 'sms_consent'];
    const issues = [];
    let pageCount = 0;
    for (const name of fs.readdirSync(siteDir).filter(name => name.endsWith('.html'))) {
      const html = fs.readFileSync(path.join(siteDir, name), 'utf8');
      const form = html.match(/<form\b[^>]*\bname="tool-request"[^>]*>[\s\S]*?<\/form>/);
      if (!form || !/\bname="phone"/.test(form[0])) continue;
      pageCount++;
      const fieldsets = form[0].match(/<fieldset\b[^>]*>/g) || [];
      if (fieldsets.length !== 1 || !/\bdata-step="1"/.test(fieldsets[0] || '')) issues.push(`${name}: form is not single-step`);
      if (!/<input\b[^>]*\bname="name"[^>]*\bautocomplete="name"[^>]*\brequired\b/.test(form[0])) issues.push(`${name}: required name field is missing`);
      if (!/<input\b[^>]*\bname="phone"[^>]*\btype="tel"[^>]*\brequired\b/.test(form[0])) issues.push(`${name}: required mobile field is missing`);
      if (/<select\b[^>]*\bname="trade"/.test(form[0])) issues.push(`${name}: trade is still collected in a select`);
      if (name === 'index.html' && /\bname="trade"/.test(form[0])) issues.push(`${name}: home form should not send a trade`);
      if (name !== 'index.html' && !/<input\b[^>]*\btype="hidden"[^>]*\bname="trade"[^>]*\bvalue="(?:HVAC|Plumbing)"/.test(form[0])) issues.push(`${name}: known trade hidden field is missing`);
      for (const field of removedFields) {
        if (new RegExp(`\\bname="${field}"`).test(form[0])) issues.push(`${name}: removed field ${field} remains`);
      }
      if (/name="tool-start"|id="next"|id="back"|Step 1 of 3/.test(html)) issues.push(`${name}: old partial or multi-step form remains`);
      const expectedSubmitLabel = name === 'index.html' ? 'Get set up' : 'Have Jacob call me back';
      if (!form[0].includes(expectedSubmitLabel)) issues.push(`${name}: callback submit label is missing`);
      const notices = form[0].match(/<p class="notice">[\s\S]*?<\/p>/g) || [];
      if (notices.length !== 1 || notices[0] !== exactNotice) issues.push(`${name}: notice does not match required copy`);
    }
    const appJs = fs.readFileSync(path.join(siteDir, 'assets/app.js'), 'utf8');
    if (/savePartial|tool-start/.test(appJs)) issues.push('app.js retains the partial-form request');
    check('G-callback-form', 'lead forms request name and mobile, with known trade only on trade pages', pageCount === 3 && issues.length === 0,
      `pages=${pageCount}${issues.length ? `; ${issues.slice(0, 3).join('; ')}` : ''}`);
  }

  {
    const envKeys = ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TT_MARKETING_NUMBER', 'OWNER_EMAIL', 'OWNER_SMS_EMAIL', 'META_CAPI_TOKEN', 'META_PIXEL_ID'];
    const oldEnv = {};
    for (const key of envKeys) oldEnv[key] = process.env[key];
    const storeFns = {
      getClientByNumber: store.getClientByNumber,
      getConvo: store.getConvo,
      saveConvo: store.saveConvo
    };
    const marketingNumber = '+18556795203';
    const marketingClient = {
      id: 'qa-consent-client', business_name: 'Trade Toolsmith', twilio_number: marketingNumber
    };
    const formConvos = new Map();
    const formConvoKey = (clientId, phone) => `${clientId}|${phone}`;
    let failFormSave = false;
    store.getClientByNumber = async number => number === marketingNumber ? marketingClient : null;
    store.getConvo = async (clientId, phone) => {
      const convo = formConvos.get(formConvoKey(clientId, phone));
      return convo ? JSON.parse(JSON.stringify(convo)) : null;
    };
    store.saveConvo = async (clientId, phone, convo) => {
      if (failFormSave) throw new Error('QA consent store failed');
      formConvos.set(formConvoKey(clientId, phone), JSON.parse(JSON.stringify(convo)));
    };
    process.env.TWILIO_ACCOUNT_SID = 'ACqaConsent';
    process.env.TWILIO_AUTH_TOKEN = 'qa-consent-token';
    process.env.TT_MARKETING_NUMBER = marketingNumber;
    process.env.OWNER_EMAIL = '';
    process.env.OWNER_SMS_EMAIL = '';
    process.env.META_CAPI_TOKEN = '';
    process.env.META_PIXEL_ID = '';

    const originalFetch = global.fetch;
    const originalSendSms = twilioLib.sendSms;
    const originalMailSend = mailLib.send;
    const capturedSms = [];
    const capturedMail = [];
    const fetches = [];
    twilioLib.sendSms = async (from, to, body) => {
      capturedSms.push({ from, to, body });
      return { ok: true };
    };
    mailLib.send = async (message) => { capturedMail.push(message); return { ok: true }; };
    global.fetch = async (url) => {
      fetches.push(String(url));
      return { ok: true, status: 200, text: async () => '', json: async () => ({}) };
    };
    delete require.cache[require.resolve('../../netlify/functions/submission-created.js')];
    try {
      const submission = require('../../netlify/functions/submission-created.js');
      const noConsent = {
        form_name: 'tool-request',
        data: { name: 'QA Customer', email: 'qa-consent@example.com', phone: '+15005550195', problem: 'A missed call' }
      };
      await submission.handler({ body: JSON.stringify({ payload: noConsent }) });
      const noConsentEmail = capturedMail.filter(message => message.to === noConsent.data.email);
      check('G-callback-1', 'website lead is not emailed or texted as a prospect',
        capturedSms.length === 0 && noConsentEmail.length === 0 &&
        !formConvos.has(formConvoKey(marketingClient.id, noConsent.data.phone)),
        `caller SMS=${capturedSms.length}, lead emails=${noConsentEmail.length}`);

      capturedSms.length = 0;
      capturedMail.length = 0;
      const withConsent = {
        form_name: 'tool-request',
        data: {
          name: 'QA Customer', email: 'qa-consent@example.com', phone: '+15005550195',
          sms_consent: 'yes', problem: 'A missed call', page: 'plumbing'
        }
      };
      await submission.handler({ body: JSON.stringify({ payload: withConsent }) });
      const consentSms = capturedSms.filter(message => message.to === withConsent.data.phone);
      const consentConvo = formConvos.get(formConvoKey(marketingClient.id, withConsent.data.phone));
      check('G-callback-2', 'legacy form SMS consent does not text the prospect or invoke plan drafting',
        consentSms.length === 0 && fetches.every(url => !url.includes('plan-draft-background')),
        `caller SMS=${consentSms.length}, plan-draft fetches=${fetches.filter(url => url.includes('plan-draft-background')).length}`);
      check('G-callback-3', 'website lead does not create a prospect SMS conversation',
        !consentConvo && !formConvos.has(formConvoKey(marketingClient.id, withConsent.data.phone)),
        `conversation saved=${!!consentConvo}`);

      capturedSms.length = 0;
      const failingConsent = {
        form_name: 'tool-request',
        data: { name: 'QA Customer', email: 'qa-consent@example.com', phone: '+15005550196', sms_consent: 'yes', problem: 'A missed call' }
      };
      failFormSave = true;
      const storeFailureResult = await submission.handler({ body: JSON.stringify({ payload: failingConsent }) });
      failFormSave = false;
      check('G-callback-4', 'legacy form consent does not send a text or require a prospect conversation',
        storeFailureResult.statusCode === 200 &&
        capturedSms.filter(message => message.to === failingConsent.data.phone).length === 0 &&
        !formConvos.has(formConvoKey(marketingClient.id, failingConsent.data.phone)),
        `status=${storeFailureResult.statusCode}, text=${capturedSms.length}`);
    } finally {
      global.fetch = originalFetch;
      twilioLib.sendSms = originalSendSms;
      mailLib.send = originalMailSend;
      store.getClientByNumber = storeFns.getClientByNumber;
      store.getConvo = storeFns.getConvo;
      store.saveConvo = storeFns.saveConvo;
      delete require.cache[require.resolve('../../netlify/functions/submission-created.js')];
      for (const key of envKeys) {
        if (oldEnv[key] === undefined) delete process.env[key];
        else process.env[key] = oldEnv[key];
      }
    }
  }

  {
    const caller = '+15005550197';
    const toNumber = '+18556795203';
    const realGetClientByNumber = store.getClientByNumber;
    const storedDemoClient = await realGetClientByNumber(toNumber);
    const demoClient = storedDemoClient && Object.assign({}, storedDemoClient, { missed_call_sms: true });
    store.getClientByNumber = async number => number === toNumber
      ? demoClient
      : realGetClientByNumber(number);
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const encoded = encodeURIComponent(caller);
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realSendSms = twilioLib.sendSms;
    const realMailSend = mailLib.send;
    const captured = [];
    const optOutLine = 'Reply STOP to opt out.';
    const suffix = Date.now();
    let reply = 'QA voice opener';

    const clearConvo = async () => {
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      const index = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete index[caller];
      await store.putJson(`convos-index/${clientId}`, index);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
    };
    const seedConvo = async (messages) => {
      await clearConvo();
      await store.saveConvo(clientId, caller, {
        client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
        messages, created_at: new Date().toISOString()
      });
    };

    brain.think = async () => ({ reply });
    twilioLib.sendSms = async (from, to, body) => {
      captured.push({ from, to, body });
      return { ok: true };
    };
    mailLib.send = async () => ({ ok: true });
    delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
    try {
      const worker = require('../../netlify/functions/voice-texter-background.js');
      const runWorker = async callSid => {
        const convo = await store.getConvo(clientId, caller) || {
          client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
          messages: [], created_at: new Date().toISOString()
        };
        convo.sms_consent = { method: 'ivr-keypress', digits: '2', call_sid: callSid };
        await store.saveConvo(clientId, caller, convo);
        return worker.handler({
          body: new URLSearchParams({
            secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
            clientId, callSid
          }).toString()
        });
      };
      const outbound = async () => {
        const convo = await store.getConvo(clientId, caller);
        return [...convo.messages].reverse().find(message => message.direction === 'out');
      };

      await clearConvo();
      captured.length = 0;
      await runWorker(`CAqaOptOutNew${suffix}`);
      const newCallerSms = captured.filter(message => message.to === caller);
      const newCallerOutbound = await outbound();
      const expectedConfirmation = `${demoClient.business_name}: Thanks for calling — sorry we missed you! What can we help you with? Msg & data rates may apply. Reply HELP for help, STOP to opt out.`;
      check('G-optout-1', 'consented voice opener sends the exact confirmation and stores its call SID',
        newCallerSms.length === 1 && newCallerSms[0].body === expectedConfirmation &&
        (newCallerSms[0].body.match(/\bSTOP\b/g) || []).length === 1 &&
        newCallerOutbound.body === newCallerSms[0].body &&
        newCallerOutbound.call_sid === `CAqaOptOutNew${suffix}`,
        `caller SMS=${newCallerSms.length}, stored exact=${!!(newCallerOutbound && newCallerSms[0] && newCallerOutbound.body === newCallerSms[0].body)}`);

      await seedConvo([{ direction: 'out', body: 'Prior successful reply', at: new Date(Date.now() - 6 * 60e3).toISOString() }]);
      captured.length = 0;
      await runWorker(`CAqaOptOutRepeat${suffix}`);
      const repeatSms = captured.filter(message => message.to === caller);
      check('G-optout-2', 'a consented repeat opener keeps its single STOP disclosure',
        repeatSms.length === 1 && repeatSms[0].body === expectedConfirmation &&
        (repeatSms[0].body.match(/\bSTOP\b/g) || []).length === 1,
        `caller SMS=${repeatSms.length}, STOP count=${repeatSms[0]?.body.match(/\bSTOP\b/g)?.length || 0}`);

      await seedConvo([{
        direction: 'out', body: 'Failed prior reply',
        at: new Date(Date.now() - 30e3).toISOString(), failed: true
      }]);
      captured.length = 0;
      await runWorker(`CAqaOptOutRetry${suffix}`);
      const retrySms = captured.filter(message => message.to === caller);
      const retryOutbound = await outbound();
      check('G-optout-3', 'failed outbound retries the exact confirmation without duplicating STOP',
        retrySms.length === 1 && retrySms[0].body === expectedConfirmation &&
        (retrySms[0].body.match(/\bSTOP\b/g) || []).length === 1 &&
        retryOutbound.body === retrySms[0].body &&
        retryOutbound.call_sid === `CAqaOptOutRetry${suffix}`,
        `caller SMS=${retrySms.length}, stored exact=${!!(retryOutbound && retrySms[0] && retryOutbound.body === retrySms[0].body)}`);

      await clearConvo();
      const longFirstText = twilioLib.withOptOut({ messages: [] }, 'x'.repeat(400), demoClient);
      check('G-optout-5', '400-character first text with branding and opt-out stays within 425 characters',
        longFirstText.length <= 425 && longFirstText.includes(`${demoClient.business_name}: `) &&
        longFirstText.endsWith(optOutLine),
        `sent length=${longFirstText.length}`);
    } finally {
      brain.think = realThink;
      twilioLib.sendSms = realSendSms;
      mailLib.send = realMailSend;
      store.getClientByNumber = realGetClientByNumber;
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      await clearConvo();
    }
  }

  {
    const caller = '+15005550196';
    const toNumber = '+18556795203';
    const realGetClientByNumber = store.getClientByNumber;
    const storedDemoClient = await realGetClientByNumber(toNumber);
    const demoClient = storedDemoClient && Object.assign({}, storedDemoClient, { missed_call_sms: true });
    store.getClientByNumber = async number => number === toNumber
      ? demoClient
      : realGetClientByNumber(number);
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const encoded = encodeURIComponent(caller);
    const suffix = Date.now();
    const sids = [`SMqaOptOutFirst${suffix}`, `SMqaOptOutSecond${suffix}`];
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realSignature = twilioLib.validSignature;
    const realSendSms = twilioLib.sendSms;
    const captured = [];
    let thinkCalls = 0;

    const clearConvo = async () => {
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      const index = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete index[caller];
      await store.putJson(`convos-index/${clientId}`, index);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
      for (const sid of sids) await store.deleteKey(`sms-seen/${sid}`);
    };

    brain.think = async () => { thinkCalls++; return { reply: 'QA inbound reply' }; };
    twilioLib.validSignature = () => true;
    twilioLib.sendSms = async (from, to, body) => {
      captured.push({ from, to, body });
      return { ok: true };
    };
    delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
    try {
      await clearConvo();
      const smsHandler = require('../../netlify/functions/twilio-sms.js');
      const inbound = (body, sid) => smsHandler.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, Body: body, MessageSid: sid }).toString()
      });
      await inbound('First QA message', sids[0]);
      const firstSms = captured.find(message => message.to === caller);
      const afterFirst = await store.getConvo(clientId, caller);
      const firstOutbound = [...afterFirst.messages].reverse().find(message => message.direction === 'out');
      captured.length = 0;
      await inbound('Second QA message', sids[1]);
      const secondSms = captured.find(message => message.to === caller);
      const afterSecond = await store.getConvo(clientId, caller);
      const secondOutbound = [...afterSecond.messages].reverse().find(message => message.direction === 'out');
      check('G-optout-4', 'SMS conversation gets the opt-out line only on its first AI reply',
        !!demoClient && thinkCalls === 2 && firstSms?.body.endsWith('Reply STOP to opt out.') &&
        firstSms.body.startsWith(`${demoClient.business_name}: `) &&
        firstSms.body.split('Reply STOP to opt out.').length - 1 === 1 &&
        firstOutbound?.body === firstSms.body && !!secondSms && !secondSms.body.includes('Reply STOP to opt out.') &&
        !secondSms.body.startsWith(`${demoClient.business_name}: `) &&
        secondOutbound?.body === secondSms.body,
        `think calls=${thinkCalls}, first suffix=${!!(firstSms && firstSms.body.endsWith('Reply STOP to opt out.'))}, second suffix=${!!(secondSms && secondSms.body.includes('Reply STOP to opt out.'))}`);
    } finally {
      brain.think = realThink;
      twilioLib.validSignature = realSignature;
      twilioLib.sendSms = realSendSms;
      store.getClientByNumber = realGetClientByNumber;
      delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
      await clearConvo();
    }
  }

  {
    const followups = require('../../netlify/functions/followup-sequence.js');
    const business = { business_name: 'QA Test Plumbing' };
    let allBranded = typeof followups.followupText === 'function';
    for (const n of [1, 2, 3]) {
      for (const service of ['roof leak', '']) {
        const text = followups.followupText({ name: 'QA Customer', service }, business, n);
        if (!text.includes(business.business_name)) allBranded = false;
      }
    }
    const noBusinessN2 = followups.followupText({ name: 'QA Customer', service: 'roof leak' }, {}, 2);
    check('G-followup-1', 'all three follow-ups identify the business when configured',
      allBranded && !noBusinessN2.includes('us here'),
      'checked touches 1–3 with and without service; timing constants are not exported');
  }

  {
    const client = { business_name: 'QA Test Plumbing' };
    const first = twilioLib.withOptOut({ messages: [] }, 'Hello, how can we help?', client);
    check('G-brand-1', 'first text prefixes a missing business name and adds STOP',
      first === 'QA Test Plumbing: Hello, how can we help? Reply STOP to opt out.',
      first);

    const alreadyNamed = twilioLib.withOptOut(
      { messages: [] }, 'QA test plumbing here — thanks for reaching out.', client
    );
    check('G-brand-2', 'first text that already names the business is not double-prefixed',
      alreadyNamed.startsWith('QA test plumbing here') &&
      (alreadyNamed.match(/QA test plumbing/ig) || []).length === 1 &&
      alreadyNamed.endsWith('Reply STOP to opt out.'),
      alreadyNamed);

    const secondBody = 'Thanks, we will follow up shortly.';
    const second = twilioLib.withOptOut(
      { messages: [{ direction: 'out', body: 'Earlier successful text.' }] },
      secondBody, client
    );
    check('G-brand-3', 'later texts remain unchanged without another prefix or STOP line',
      second === secondBody,
      second);
  }

  // ── closed-thread voice regressions ───────────────────────────────────
  console.log('Closed-thread voice regressions');
  {
    const caller = '+15005550199';
    const toNumber = '+18556795203';
    const storedDemoClient = await store.getClientByNumber(toNumber);
    const demoClient = storedDemoClient && Object.assign({}, storedDemoClient, { missed_call_sms: true });
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const realGetClientByNumber = store.getClientByNumber;
    store.getClientByNumber = async number => {
      if (number === toNumber) return demoClient;
      const client = await realGetClientByNumber(number);
      return client;
    };
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realValidSignature = twilioLib.validSignature;
    const realQaSendSms = twilioLib.sendSms;
    let thinkCalls = 0;
    brain.think = async () => { thinkCalls++; return { reply: 'QA repeat caller opener' }; };
    twilioLib.validSignature = () => true;

    const resetConvo = async (convo) => {
      const encoded = encodeURIComponent(caller);
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      await store.saveConvo(clientId, caller, convo);
    };
    const clearVoiceConvo = async () => {
      const encoded = encodeURIComponent(caller);
      await store.deleteKey(`convos/${clientId}/${encoded}`);
      await store.deleteKey(`convo/${clientId}/${encoded}`);
      const convoIndex = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete convoIndex[caller];
      await store.putJson(`convos-index/${clientId}`, convoIndex);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
    };
    const oldOutbound = new Date(Date.now() - 10 * 60e3).toISOString();
    const makeConvo = (status, consentCallSid = null) => ({
      client_id: clientId, customer_phone: caller, channel: 'sms', status,
      messages: [
        { direction: 'in', body: 'QA voice test', at: new Date(Date.now() - 11 * 60e3).toISOString() },
        { direction: 'out', body: 'Previous reply', at: oldOutbound }
      ],
      ...(consentCallSid ? { sms_consent: { method: 'ivr-keypress', digits: '2', call_sid: consentCallSid } } : {}),
      created_at: new Date(Date.now() - 12 * 60e3).toISOString()
    });

    try {
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const background = require('../../netlify/functions/voice-texter-background.js');
      await resetConvo(makeConvo('closed', 'CAqaClosedThread'));
      sent.sms.length = 0; sent.mail.length = 0;
      const closedBefore = await store.getConvo(clientId, caller);
      const closedResult = await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaClosedThread'
        }).toString()
      });
      const closedAfter = await store.getConvo(clientId, caller);
      const callerSms = sent.sms.filter(m => m.frm === caller);
      const ownerEmails = sent.mail.filter(m => m.to === demoClient?.owner_email);
      check('G-closed-1', 'closed missed-call thread stays silent without a routine owner notice',
        !!demoClient && closedResult.statusCode === 200 &&
        closedResult.body === 'closed thread — no text' &&
        callerSms.length === 0 && ownerEmails.length === 0 &&
        closedAfter.messages.length === closedBefore.messages.length &&
        !closedAfter.opener_pending_at && !closedAfter.opener_call_sid,
        `status=${closedResult.statusCode}, caller SMS=${callerSms.length}, owner email=${ownerEmails.length}`);

      await resetConvo(makeConvo('active', 'CAqaActiveRepeat'));
      sent.sms.length = 0; sent.mail.length = 0;
      await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaActiveRepeat'
        }).toString()
      });
      const repeatCallerSms = sent.sms.filter(m => m.frm === caller);
      check('G-closed-2', 'active repeat caller still gets an opener after five quiet minutes',
        repeatCallerSms.length === 1 &&
        repeatCallerSms[0].body === `${demoClient.business_name}: Thanks for calling — sorry we missed you! What can we help you with? Msg & data rates may apply. Reply HELP for help, STOP to opt out.`,
        `caller SMS=${repeatCallerSms.length}`);

      delete require.cache[require.resolve('../../netlify/functions/twilio-voice-action.js')];
      const voiceAction = require('../../netlify/functions/twilio-voice-action.js');
      const speech = 'Please call about a roof leak.';
      await resetConvo(makeConvo('closed'));
      sent.sms.length = 0; sent.mail.length = 0;
      const thinkCallsBefore = thinkCalls;
      const actionResult = await voiceAction.handler({
        headers: {},
        body: new URLSearchParams({
          From: caller, To: toNumber, SpeechResult: speech, CallSid: 'CAqaClosedVoiceMessage'
        }).toString()
      });
      const recorded = await store.getConvo(clientId, caller);
      const voiceCallerSms = sent.sms.filter(m => m.frm === caller);
      const voiceOwnerSms = sent.sms.filter(m => m.frm === demoClient?.owner_phone);
      const voiceOwnerEmails = sent.mail.filter(m => m.to === demoClient?.owner_email);
      check('G-closed-3', 'closed voice message is recorded without caller text or AI response',
        !!demoClient && actionResult.statusCode === 200 &&
        actionResult.body.includes("Got it — we've passed your message to the team.") &&
        voiceCallerSms.length === 0 &&
        recorded.messages.some(m => m.direction === 'in' && m.body === speech + ' [left by voice]' &&
          m.call_sid === 'CAqaClosedVoiceMessage' && m.voice_only === true) &&
        voiceOwnerSms.length === 1 &&
        voiceOwnerSms[0].body === `Missed call from ${caller} to ${demoClient.business_name} — caller said "${speech}". Please call them back.` &&
        voiceOwnerEmails.length === 1 &&
        voiceOwnerEmails[0].text.includes(`Missed call from ${caller} to ${demoClient.business_name} — caller said "${speech}". Please call them back.`) &&
        thinkCalls === thinkCallsBefore,
        `caller SMS=${voiceCallerSms.length}, recorded=${recorded.messages.some(m => m.body === speech + ' [left by voice]')}`);

      const emptyConvo = {
        client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
        messages: [], created_at: new Date().toISOString()
      };
      emptyConvo.sms_consent = { method: 'ivr-keypress', digits: '2', call_sid: 'CAqaFailedFirst' };
      await resetConvo(emptyConvo);
      twilioLib.sendSms = async (from, recipient, body) => {
        sent.sms.push({ to: from, frm: recipient, body });
        return recipient === caller ? { ok: false } : { ok: true };
      };
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const failedBackground = require('../../netlify/functions/voice-texter-background.js');
      sent.sms.length = 0; sent.mail.length = 0;
      await failedBackground.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaFailedFirst'
        }).toString()
      });
      const afterFailure = await store.getConvo(clientId, caller);
      const lastFailedOutbound = [...afterFailure.messages].reverse().find(m => m.direction === 'out');
      const failedOwnerAlert = sent.sms.find(m => m.frm === demoClient?.owner_phone && /FAILED/.test(m.body));
      check('G-failed-1', 'failed opener is marked failed and owner receives failure alert',
        !!lastFailedOutbound && lastFailedOutbound.failed === true &&
        lastFailedOutbound.call_sid === 'CAqaFailedFirst' && !!failedOwnerAlert,
        `failed=${!!(lastFailedOutbound && lastFailedOutbound.failed)}, owner alert=${!!failedOwnerAlert}`);

      twilioLib.sendSms = async (from, recipient, body) => {
        sent.sms.push({ to: from, frm: recipient, body });
        return { ok: true };
      };
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      const retryBackground = require('../../netlify/functions/voice-texter-background.js');
      const retryCallSid = 'CAqaFailedRetry';
      const failedAt = Date.parse(lastFailedOutbound.at);
      const RealDate = global.Date;
      const retryOriginalFetch = global.fetch;
      const workerUrl = 'https://tradetoolsmith.com/.netlify/functions/voice-texter-background';
      let workerInvokes = 0;
      global.Date = class FixedDate extends RealDate {
        constructor(...args) { super(...(args.length ? args : [failedAt])); }
        static now() { return failedAt; }
      };
      global.fetch = async (url, options) => {
        if (String(url) === workerUrl) {
          workerInvokes++;
          await retryBackground.handler({ body: options.body });
          return { ok: true, status: 200 };
        }
        return retryOriginalFetch(url, options);
      };
      try {
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice-action.js')];
        const retryAction = require('../../netlify/functions/twilio-voice-action.js');
        sent.sms.length = 0; sent.mail.length = 0;
        const retryResult = await retryAction.handler({
          headers: {},
          body: new URLSearchParams({
            From: caller, To: toNumber, Digits: '2', CallSid: retryCallSid
          }).toString()
        });
        const retrySms = sent.sms.filter(m => m.frm === caller);
        const retryMessages = (await store.getConvo(clientId, caller)).messages;
        const retryOutbound = retryMessages.find(message =>
          message.direction === 'out' && message.call_sid === retryCallSid
        );
        check('G-failed-2', 'second press-2 retries after a failed opener within one minute',
          retryResult.statusCode === 200 && workerInvokes === 1 && retrySms.length === 1 &&
          retrySms[0].body === `${demoClient.business_name}: Thanks for calling — sorry we missed you! What can we help you with? Msg & data rates may apply. Reply HELP for help, STOP to opt out.` &&
          !!retryOutbound && !retryOutbound.failed &&
          retryMessages.some(message => message.direction === 'out' &&
            message.call_sid === 'CAqaFailedFirst' && message.failed === true),
          `worker invokes=${workerInvokes}, caller SMS=${retrySms.length}, retry saved=${!!retryOutbound}, failed record retained=${retryMessages.some(message => message.call_sid === 'CAqaFailedFirst' && message.failed === true)}`);
      } finally {
        global.fetch = retryOriginalFetch;
        global.Date = RealDate;
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice-action.js')];
      }

      const voiceWorkerUrl = 'https://tradetoolsmith.com/.netlify/functions/voice-texter-background';
      const originalFetch = global.fetch;
      const workerFetches = [];
      twilioLib.validSignature = () => true;
      global.fetch = async (url, options) => {
        const requestedUrl = String(url);
        if (requestedUrl === voiceWorkerUrl) {
          workerFetches.push({ url: requestedUrl, options });
          return { ok: true, status: 200 };
        }
        return originalFetch(url, options);
      };
      try {
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice.js')];
        const voice = require('../../netlify/functions/twilio-voice.js');
        const recentFailed = {
          client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
          messages: [{ direction: 'out', body: 'Failed opener', at: new Date(Date.now() - 30e3).toISOString(), auto: true, failed: true }],
          created_at: new Date(Date.now() - 60e3).toISOString()
        };
        await resetConvo(recentFailed);
        const failedCallSid = 'CAqaFailed' + Date.now();
        await voice.handler({
          headers: {},
          body: new URLSearchParams({ CallSid: failedCallSid, To: toNumber, From: caller }).toString()
        });
        check('G-failed-3', 'voice webhook does not invoke worker for recent failed outbound without keypad consent',
          workerFetches.length === 0,
          `worker fetches=${workerFetches.length}`);

        const recentSuccessful = {
          client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
          messages: [{ direction: 'out', body: 'Successful opener', at: new Date(Date.now() - 30e3).toISOString(), auto: true }],
          created_at: new Date(Date.now() - 60e3).toISOString()
        };
        await resetConvo(recentSuccessful);
        workerFetches.length = 0;
        await voice.handler({
          headers: {},
          body: new URLSearchParams({ CallSid: 'CAqaRecentSuccess' + Date.now(), To: toNumber, From: caller }).toString()
        });
        check('G-failed-4', 'voice webhook does not invoke worker after recent successful outbound',
          workerFetches.length === 0,
          `worker fetches=${workerFetches.length}`);
      } finally {
        global.fetch = originalFetch;
        twilioLib.validSignature = realValidSignature;
        delete require.cache[require.resolve('../../netlify/functions/twilio-voice.js')];
      }
      await clearVoiceConvo();
    } finally {
      brain.think = realThink;
      twilioLib.validSignature = realValidSignature;
      twilioLib.sendSms = realQaSendSms;
      store.getClientByNumber = realGetClientByNumber;
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      delete require.cache[require.resolve('../../netlify/functions/twilio-voice-action.js')];
      delete require.cache[require.resolve('../../netlify/functions/twilio-voice.js')];
    }
  }

  // ── STOP opt-out behavior through the local SMS handler ────────────────
  console.log('STOP opt-out behavior (local webhook handler)');
  {
    const caller = '+15005550198';
    const toNumber = '+18556795203';
    const storedDemoClient = await store.getClientByNumber(toNumber);
    const demoClient = storedDemoClient && Object.assign({}, storedDemoClient, { missed_call_sms: true });
    const clientId = demoClient ? demoClient.id : 'demo-ridgeline';
    const realGetClientByNumber = store.getClientByNumber;
    store.getClientByNumber = async number => {
      if (number === toNumber) return demoClient;
      const client = await realGetClientByNumber(number);
      return client;
    };
    const encoded = encodeURIComponent(caller);
    const suffix = Date.now();
    const stopSid = `SMqaStop${suffix}`;
    const followupSid = `SMqaStopFollowup${suffix}`;
    const seenKeys = [`sms-seen/${stopSid}`, `sms-seen/${followupSid}`];
    const brain = require('../../netlify/lib/brain.js');
    const realThink = brain.think;
    const realValidSignature = twilioLib.validSignature;
    const realQaSendSms = twilioLib.sendSms;
    let thinkCalls = 0;

    const clearStopConvo = async () => {
      for (const key of [
        `convos/${clientId}/${encoded}`, `convo/${clientId}/${encoded}`,
        `convos/${clientId}/${caller}`, `convo/${clientId}/${caller}`
      ]) await store.deleteKey(key);
      const convoIndex = (await store.getJson(`convos-index/${clientId}`, {})) || {};
      delete convoIndex[caller];
      await store.putJson(`convos-index/${clientId}`, convoIndex);
      const board = await store.getJson(`board/${clientId}`, null);
      if (board && board.entries) {
        delete board.entries[caller];
        await store.putJson(`board/${clientId}`, board);
      }
      for (const key of seenKeys) await store.deleteKey(key);
    };
    const seedActiveConvo = async () => {
      await clearStopConvo();
      await store.saveConvo(clientId, caller, {
        client_id: clientId, customer_phone: caller, channel: 'sms', status: 'active',
        messages: [
          { direction: 'in', body: 'QA prior question', at: new Date(Date.now() - 2 * 60e3).toISOString() },
          { direction: 'out', body: 'QA prior reply', at: new Date(Date.now() - 60e3).toISOString() }
        ],
        created_at: new Date(Date.now() - 3 * 60e3).toISOString()
      });
    };

    brain.think = async () => { thinkCalls++; return { reply: 'QA should not reply after STOP' }; };
    twilioLib.validSignature = () => true;
    twilioLib.sendSms = async (from, recipient, body) => {
      sent.sms.push({ to: from, frm: recipient, body });
      return { ok: true };
    };
    delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
    delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
    try {
      await seedActiveConvo();
      const smsHandler = require('../../netlify/functions/twilio-sms.js');
      sent.sms.length = 0;
      const stopResult = await smsHandler.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, Body: 'STOP', MessageSid: stopSid }).toString()
      });
      const afterStop = await store.getConvo(clientId, caller);
      check('G-stop-1', 'STOP closes the conversation without AI or caller SMS',
        !!demoClient && afterStop?.status === 'closed' && thinkCalls === 0 &&
        sent.sms.every(m => m.frm !== caller) && !/<Message\b/i.test(stopResult.body),
        `status=${afterStop?.status}, think calls=${thinkCalls}, caller SMS=${sent.sms.filter(m => m.frm === caller).length}`);

      sent.sms.length = 0;
      const followupResult = await smsHandler.handler({
        headers: {},
        body: new URLSearchParams({ From: caller, To: toNumber, Body: 'Are you still there?', MessageSid: followupSid }).toString()
      });
      const afterFollowup = await store.getConvo(clientId, caller);
      check('G-stop-2', 'closed-thread follow-up is recorded silently without AI',
        afterFollowup?.status === 'closed' &&
        afterFollowup.messages.some(m => m.direction === 'in' && m.body === 'Are you still there?') &&
        thinkCalls === 0 && sent.sms.every(m => m.frm !== caller) &&
        !/<Message\b/i.test(followupResult.body),
        `status=${afterFollowup?.status}, think calls=${thinkCalls}, SMS recipients=${sent.sms.map(m => m.frm).join(',') || 'none'}`);

      sent.sms.length = 0;
      const background = require('../../netlify/functions/voice-texter-background.js');
      await background.handler({
        body: new URLSearchParams({
          secret: process.env.INTERNAL_WEBHOOK_SECRET || '', caller, toNumber,
          clientId, callSid: 'CAqaStopClosed' + suffix
        }).toString()
      });
      const afterVoice = await store.getConvo(clientId, caller);
      check('G-stop-3', 'closed-thread voice opener stays silent after STOP',
        afterVoice?.status === 'closed' && sent.sms.every(m => m.frm !== caller),
        `status=${afterVoice?.status}, caller SMS=${sent.sms.filter(m => m.frm === caller).length}`);
    } finally {
      brain.think = realThink;
      twilioLib.validSignature = realValidSignature;
      twilioLib.sendSms = realQaSendSms;
      store.getClientByNumber = realGetClientByNumber;
      delete require.cache[require.resolve('../../netlify/functions/twilio-sms.js')];
      delete require.cache[require.resolve('../../netlify/functions/voice-texter-background.js')];
      await clearStopConvo();
    }
  }

  // ── GAP 1+5: nudge timing chain + warm text ────────────────────────────
  console.log('Gap 1/5 — nudge escalation chain + customer warm text');
  {
    // construct a qualified, unacknowledged lead aged 20 minutes on a qa client
    const qaClient = {
      id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
      owner_email: 'qa@example.com', twilio_number: '+18556795203', board_token: 'qa-token', trade: 'plumbing'
    };
    await store.putJson('clients/qa-gaptest', qaClient);
    // ensure listClients includes it — check how clients are listed
    const ids = (await store.getJson('clients/ids', [])) || [];
    if (!ids.includes('qa-gaptest')) { ids.push('qa-gaptest'); await store.putJson('clients/ids', ids); }

    const phone = '+15551110001';
    const convo = {
      client_id: 'qa-gaptest', customer_phone: phone, channel: 'sms', status: 'active',
      messages: [{ direction: 'in', body: 'my pipe burst', at: new Date(Date.now() - 20 * 60e3).toISOString() }],
      created_at: new Date(Date.now() - 25 * 60e3).toISOString(),
      owner_alerted: true, qualified: true, qualified_at: new Date(Date.now() - 20 * 60e3).toISOString(),
      name: 'Test Customer', service: 'burst pipe', urgency: 'emergency', updated_at: new Date(Date.now() - 20 * 60e3).toISOString()
    };
    await store.deleteKey(`convos/qa-gaptest/${encodeURIComponent(phone)}`);
    await store.saveConvo('qa-gaptest', phone, convo);

    sent.sms.length = 0; sent.mail.length = 0;
    // fresh-require owner-nudge AFTER interception is in place
    delete require.cache[require.resolve('../../netlify/functions/owner-nudge.js')];
    const nudge = require('../../netlify/functions/owner-nudge.js');
    await (nudge.handler ? nudge.handler({}) : Promise.resolve());

    const ownerNudge = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.1', 'nudge fires at 15+ min unacknowledged', !!ownerNudge, ownerNudge ? '' : 'no nudge captured');
    check('G1.2', 'nudge contains customer identity and minutes', ownerNudge && /Test Customer/.test(ownerNudge.body) && /2\d min/.test(ownerNudge.body), ownerNudge ? ownerNudge.body.slice(0, 80) : 'none');
    const warm = sent.sms.find(m => /next in line|finishing up on a job/i.test(m.body));
    check('G5.1', 'customer warm text sent (once)', !!warm, warm ? '' : 'no warm text captured');
    check('G5.2', 'warm text branded with business name', warm && /QA Gap Test Plumbing/.test(warm.body), warm ? '' : 'missing');
    check('G5.4', 'first customer warm text includes the STOP line',
      warm && warm.body.endsWith('Reply STOP to opt out.'),
      warm ? warm.body.slice(-24) : 'no warm text captured');

    // second run: warm text must NOT repeat, nudge count should increment then cap
    sent.sms.length = 0;
    await (nudge.handler ? nudge.handler({}) : Promise.resolve());
    const warm2 = sent.sms.find(m => /next in line|finishing up on a job/i.test(m.body));
    check('G5.3', 'warm text never repeats', !warm2, warm2 ? 'DUPLICATE WARM TEXT' : 'correctly absent');

    // simulate nudge cap: set nudge_count to 2, run again → no nudge
    const convo2 = await store.getConvo('qa-gaptest', phone);
    convo2.nudge_count = 2; convo2.last_nudge_at = new Date().toISOString();
    await store.saveConvo('qa-gaptest', phone, convo2);
    sent.sms.length = 0;
    // age the last_nudge so throttle doesn't mask the cap test
    convo2.last_nudge_at = new Date(Date.now() - 20 * 60e3).toISOString();
    await store.saveConvo('qa-gaptest', phone, convo2);
    delete require.cache[require.resolve('../../netlify/functions/owner-nudge.js')];
    const nudge2 = require('../../netlify/functions/owner-nudge.js');
    await (nudge2.handler ? nudge2.handler({}) : Promise.resolve());
    const nudge3 = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.3', 'nudges cap at 2 then permanent silence', !nudge3, nudge3 ? 'CAP VIOLATED' : 'correctly silent');

    // outcome marked → no nudges (board-is-ack behavior)
    convo2.outcome = 'booked';
    await store.saveConvo('qa-gaptest', phone, convo2);
    sent.sms.length = 0;
    await (nudge2.handler ? nudge2.handler({}) : Promise.resolve());
    const nudge4 = sent.sms.find(m => /still waiting/i.test(m.body));
    check('G1.4', 'marked outcome suppresses all nudges', !nudge4, nudge4 ? 'nudge fired despite outcome' : 'correctly silent');
  }

  // ── GAP 2: payment trigger — first booked job ──────────────────────────
  console.log('Gap 2 — payment trigger (founding first booked job)');
  {
    const lo = require('../../netlify/functions/lead-outcome.js');
    const client = {
      id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
      twilio_number: '+18556795203', terms: 'founding', board_token: 'qa-token'
    };
    const originalPaymentLink = process.env.FOUNDING_PAYMENT_LINK;
    process.env.FOUNDING_PAYMENT_LINK = 'https://qa.example/payment';
    sent.sms.length = 0; sent.mail.length = 0;
    const convo = { customer_phone: '+15551110001', outcome: 'booked', name: 'Test Customer' };
    await lo.triggerPaymentCheck(client, convo);
    const congrats = sent.sms.find(m => /first booked job/i.test(m.body) || /congrats/i.test(m.body));
    check('G2.1', 'payment trigger fires on first booked', !!congrats || sent.mail.length > 0, `sms=${sent.sms.length} mail=${sent.mail.length}`);
    const pricingCopy = sent.sms.find(m => /\$197\/month/.test(m.body) && !/\$1,000/.test(m.body));
    check('G2.2', 'payment text states $197/month and no setup fee', !!pricingCopy, congrats ? congrats.body.slice(0, 120) : 'no message captured');
    const alertMail = sent.mail.find(m => /PAYMENT TRIGGER/i.test(m.subject || ''));
    check('G2.3', 'founder notification email fired', !!alertMail, alertMail ? '' : 'no mail captured');

    // idempotency: payment_triggered_at set → second trigger does nothing
    sent.sms.length = 0; sent.mail.length = 0;
    const client2 = Object.assign({}, client, { payment_triggered_at: new Date().toISOString() });
    await lo.triggerPaymentCheck(client2, convo);
    check('G2.4', 'payment trigger fires only once ever', sent.sms.length === 0 && sent.mail.length === 0, `sms=${sent.sms.length} mail=${sent.mail.length}`);

    delete process.env.FOUNDING_PAYMENT_LINK;
    sent.sms.length = 0; sent.mail.length = 0;
    await lo.triggerPaymentCheck(Object.assign({}, client, {
      id: 'qa-gaptest-nolink', payment_triggered_at: undefined
    }), convo);
    const allBodies = sent.sms.map(message => message.body).join(' ') +
      ' ' + sent.mail.map(message => (message.text || '') + (message.subject || '')).join(' ');
    check('G2.5', 'no literal "undefined" in any payment-trigger message without link configured',
      !/undefined/.test(allBodies), allBodies.slice(0, 100));
    const fallbackCopy = sent.sms.find(message => /personally follow up/i.test(message.body));
    check('G2.6', 'without link: payment-trigger message explains the personal follow-up',
      !!fallbackCopy, fallbackCopy ? '' : 'no fallback copy captured');
    if (originalPaymentLink === undefined) delete process.env.FOUNDING_PAYMENT_LINK;
    else process.env.FOUNDING_PAYMENT_LINK = originalPaymentLink;
  }

  // ── GAP 4: STOP compliance through the live webhook ────────────────────
  console.log('Gap 4 — STOP compliance (live production webhook)');
  {
    const token = process.env.TWILIO_AUTH_TOKEN;
    if (process.env.G2_ALLOW_LIVE !== '1') {
      console.log('  Skipped live STOP webhook checks; G2_ALLOW_LIVE=1 is required');
    } else if (!token) {
      check('G4.1', 'STOP compliance', false, 'no TWILIO_AUTH_TOKEN — skipped');
    } else {
      const phone = '+13185559966';
      await sendFakeInbound('my sink is leaking', phone, token);
      await sleep(8000);
      await sendFakeInbound('STOP', phone, token);
      await sleep(4000);
      await sendFakeInbound('hello? anyone there?', phone, token);
      await sleep(7000);
      const convo = await store.getConvo('demo-ridgeline', phone);
      const stopIdx = convo ? convo.messages.findIndex(m => /stop/i.test(m.body)) : -1;
      const outsAfterStop = convo && stopIdx >= 0 ? convo.messages.filter((m, i) => m.direction === 'out' && i > stopIdx) : [];
      check('G4.1', 'convo closed after STOP', convo && convo.status === 'closed', convo ? `status=${convo.status}` : 'no convo');
      check('G4.2', 'zero outbound messages after STOP', outsAfterStop.length === 0, `${outsAfterStop.length} sent after stop`);
    }
  }

  // ── GAP 3: plan pipeline ───────────────────────────────────────────────
  console.log('Gap 3 — plan pipeline');
  {
    // verify the drafting + rendering machinery loads and produces content for sample input
    try {
      const plangen = require('../../netlify/lib/plangen.js');
      check('G3.1', 'plangen module loads with required exports', typeof plangen.draftPlanContent === 'function' && typeof plangen.renderPlanHtml === 'function');
      const scen = { title: 'AC dies', customer: 'ac died', reply: 'on it', outcome: 'booked' };
      const html = plangen.renderPlanHtml(
        { business: 'QA Test Plumbing', name: 'QA Test Plumbing', trade: 'plumbing' },
        { opening: 'Test opening', leak_math: 'math', how_it_works: 'how',
          sample_scenario_1: scen, sample_scenario_2: scen, sample_scenario_3: scen,
          owner_experience: 'exp', recovery_math: 'rec', close: 'close' });
      check('G3.2', 'plan HTML renders with content sections', html && html.includes('QA Test Plumbing') && html.includes('Test opening') && html.length > 3000, html ? `${html.length} chars` : 'empty');
      check('G3.3', 'plan HTML escapes injected markup', !plangen.renderPlanHtml({ business: '<script>alert(1)</script>', name: 'x' }, { opening: '<img src=x onerror=alert(1)>', leak_math: '', how_it_works: '', owner_experience: '', recovery_math: '', close: '' }).includes('<script>alert'));
    } catch (e) {
      check('G3.1', 'plangen module loads', false, e.message);
    }
    // live: the previously generated real test plan renders
    // read the real stored plan to get its id + token, then verify live view
    let planChecked = false;
    try {
      const storeMod = require('../../netlify/lib/store.js');
      const { getStore } = require('@netlify/blobs');
      const bs = getStore({ name: 'lead-response', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN });
      const listed = await bs.list({ prefix: 'plans/' });
      const key = (listed.blobs || []).map(b => b.key).find(k => k.split('/').length === 2);
      if (key) {
        const id = key.split('/')[1];
        const plan = await storeMod.getJson(key, null);
        if (plan && plan.token) {
          const pv = await fetch(`${BASE}/.netlify/functions/plan-view?id=${encodeURIComponent(id)}&token=${encodeURIComponent(plan.token)}`);
          const body = await pv.text();
          check('G3.4', 'real generated plan viewable in production', pv.status === 200 && body.length > 1000, `${pv.status}`);
          planChecked = true;
        }
      }
    } catch (e) {}
    if (!planChecked) check('G3.4', 'real generated plan viewable in production', false, 'no plan found in store');
  }

  // ── GAP 6: reporting machinery ─────────────────────────────────────────
  console.log('Gap 6 — weekly report + backup');
  {
    try {
      // recreate the qa client with a conversation so the report exercises the real math path
      const qaClient = {
        id: 'qa-gaptest', business_name: 'QA Gap Test Plumbing', owner_phone: '+19990001111',
        owner_email: 'qa@example.com', twilio_number: '+18556795203', board_token: 'qa-token', trade: 'plumbing'
      };
      await store.putJson('clients/qa-gaptest', qaClient);
      const ids = (await store.getJson('clients/ids', [])) || [];
      if (!ids.includes('qa-gaptest')) { ids.push('qa-gaptest'); await store.putJson('clients/ids', ids); }
      delete require.cache[require.resolve('../../netlify/functions/weekly-report.js')];
      const wr = require('../../netlify/functions/weekly-report.js');
      sent.mail.length = 0;
      const res = await (wr.handler ? wr.handler({}) : Promise.resolve());
      check('G6.1', 'weekly report executes without error', true, '');
      const report = sent.mail.find(m => /qa@example\.com/.test(m.to || '') || /QA Gap Test/.test(m.subject || m.text || ''));
      check('G6.1b', 'weekly report actually composed for active client', !!report || sent.mail.length > 0, `mail=${sent.mail.length}`);
    } catch (e) {
      check('G6.1', 'weekly report executes without error', false, e.message.slice(0, 100));
    }
    try {
      delete require.cache[require.resolve('../../netlify/functions/data-backup.js')];
      const bu = require('../../netlify/functions/data-backup.js');
      const res = await (bu.handler ? bu.handler({}) : Promise.resolve());
      const ok = res && (res.statusCode === 200 || (res.status && res.status === 200));
      check('G6.2', 'data backup executes successfully', ok !== false, '');
    } catch (e) {
      check('G6.2', 'data backup executes successfully', false, e.message.slice(0, 100));
    }
  }

  // cleanup qa keys
  try {
    const ids = (await store.getJson('clients/ids', [])) || [];
    const filtered = ids.filter(i => i !== 'qa-gaptest');
    await store.putJson('clients/ids', filtered);
  } catch (e) {}

  const passed = results.filter(r => r.pass).length;
  console.log(`\n${passed}/${results.length} gap checks passing`);
  if (failures) {
    console.log('FAILURES:');
    for (const r of results.filter(r => !r.pass)) console.log(`  [${r.id}] ${r.name}`);
    process.exit(1);
  }
  console.log('ALL GAP TESTS GREEN');
})().catch(e => { console.error('harness error', e); process.exit(1); });
