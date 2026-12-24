#!/usr/bin/env node

const assert = require('node:assert/strict');
const Module = require('node:module');
const originalFetch = global.fetch;

function clearModule(path) {
  delete require.cache[require.resolve(path)];
}

function loadStoreWith(fakeStore) {
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (request === '@netlify/blobs') return { getStore: () => fakeStore };
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    clearModule('../netlify/lib/store');
    return require('../netlify/lib/store');
  } finally {
    Module._load = originalLoad;
  }
}

async function testFetchDeadline() {
  const { fetchWithTimeout } = require('../netlify/lib/http');
  const started = Date.now();
  await assert.rejects(
    fetchWithTimeout('https://example.invalid', {}, 20, (_url, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new Error('aborted')));
      })
    ),
    /aborted/
  );
  assert.ok(Date.now() - started < 250, 'timeout should bound a hung request');
}

async function testConversationLock() {
  const data = new Map();
  const fakeStore = {
    async get(key, options) {
      const value = data.get(key);
      if (value == null) return null;
      return options && options.type === 'json' ? structuredClone(value) : JSON.stringify(value);
    },
    async setJSON(key, value, options) {
      if (options && options.onlyIfNew && data.has(key)) return { modified: false };
      data.set(key, structuredClone(value));
      await new Promise(resolve => setTimeout(resolve, 5));
      return { modified: true };
    },
    async delete(key) { data.delete(key); }
  };
  const { saveConvo, getConvo } = loadStoreWith(fakeStore);
  const base = { client_id: 'client', customer_phone: '+15555550000', status: 'active', messages: [] };
  await Promise.all([
    saveConvo('client', '+15555550000', Object.assign(structuredClone(base), {
      messages: [{ direction: 'in', body: 'first', at: '2026-12-24T00:00:00Z' }]
    })),
    saveConvo('client', '+15555550000', Object.assign(structuredClone(base), {
      messages: [{ direction: 'in', body: 'second', at: '2026-12-24T00:00:01Z' }]
    }))
  ]);
  const convo = await getConvo('client', '+15555550000');
  assert.deepEqual(convo.messages.map(message => message.body).sort(), ['first', 'second']);
}

async function testHealthFailure() {
  const fakeStore = {
    async get() { throw new Error('blob unavailable'); },
    async setJSON() {},
    async delete() {}
  };
  loadStoreWith(fakeStore);
  clearModule('../netlify/functions/health');
  process.env.NETLIFY = 'true';
  const { handler } = require('../netlify/functions/health');
  const response = await handler();
  assert.equal(response.statusCode, 500);
}

async function testSmsStorageFailureIsRetryable() {
  clearModule('../netlify/lib/store');
  const store = require('../netlify/lib/store');
  const twilio = require('../netlify/lib/twilio');
  const brain = require('../netlify/lib/brain');
  const originals = {
    putJsonIfNew: store.putJsonIfNew,
    getClientByNumber: store.getClientByNumber,
    deleteKey: store.deleteKey,
    verifyTwilioRequest: twilio.verifyTwilioRequest,
    think: brain.think
  };
  let markerDeleted = false;
  store.putJsonIfNew = async () => true;
  store.getClientByNumber = async () => { throw new Error('blob unavailable'); };
  store.deleteKey = async () => { markerDeleted = true; };
  twilio.verifyTwilioRequest = async () => true;
  clearModule('../netlify/functions/twilio-sms');
  const { handler } = require('../netlify/functions/twilio-sms');
  const body = new URLSearchParams({
    From: '+15555550000',
    To: '+15555551111',
    Body: 'Help',
    MessageSid: 'SM-reliability'
  }).toString();
  const response = await handler({ body, headers: {} });
  assert.equal(response.statusCode, 500);
  assert.equal(markerDeleted, true, 'failed unprocessed webhook must release its dedup marker');
  Object.assign(store, originals);
  twilio.verifyTwilioRequest = originals.verifyTwilioRequest;
  brain.think = originals.think;
}

async function testCallReconcileUsesTwilioNumber() {
  clearModule('../netlify/lib/store');
  const store = require('../netlify/lib/store');
  const originals = {
    listClients: store.listClients,
    listConvos: store.listConvos,
    getJson: store.getJson,
    putJson: store.putJson
  };
  store.listClients = async () => [{
    id: 'client',
    business_name: 'Example',
    twilio_number: '+13185550000',
    number: undefined
  }];
  store.listConvos = async () => [];
  store.getJson = async () => ({});
  store.putJson = async () => {};
  process.env.TWILIO_ACCOUNT_SID = 'AC-test';
  process.env.TWILIO_AUTH_TOKEN = 'token';
  let requestedUrl = '';
  global.fetch = async url => {
    requestedUrl = String(url);
    return { ok: true, json: async () => ({ calls: [] }) };
  };
  clearModule('../netlify/functions/call-reconcile');
  const { handler } = require('../netlify/functions/call-reconcile');
  const response = await handler();
  assert.equal(response.statusCode, 200);
  assert.match(decodeURIComponent(requestedUrl), /To=\+13185550000/);
  Object.assign(store, originals);
}

async function main() {
  await testFetchDeadline();
  await testConversationLock();
  await testHealthFailure();
  await testSmsStorageFailureIsRetryable();
  await testCallReconcileUsesTwilioNumber();
  console.log('Reliability core checks passed: deadlines, locking, health, retry, and reconciliation.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  global.fetch = originalFetch;
  delete process.env.NETLIFY;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
});
