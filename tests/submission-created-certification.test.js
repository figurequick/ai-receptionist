#!/usr/bin/env node

const assert = require('node:assert/strict');

const mail = require('../netlify/lib/mail');
const store = require('../netlify/lib/store');
const originals = {
  enabled: mail.enabled,
  send: mail.send,
  putJsonIfNew: store.putJsonIfNew
};
const originalFetch = global.fetch;
const originalOwner = process.env.OWNER_SMS_EMAIL;

const seen = new Set();
const messages = [];
const requests = [];

mail.enabled = () => true;
mail.send = async message => {
  messages.push(message);
  return { ok: true };
};
store.putJsonIfNew = async (key, value) => {
  if (seen.has(key)) return false;
  seen.add(key);
  return true;
};
global.fetch = async (url, options) => {
  requests.push({ url, options });
  return { ok: true };
};
process.env.OWNER_SMS_EMAIL = 'owner-qa@example.com';

delete require.cache[require.resolve('../netlify/functions/submission-created')];
const { handler } = require('../netlify/functions/submission-created');

async function main() {
  for (const formId of ['hero-form', 'final-form']) {
    seen.clear();
    messages.length = 0;
    requests.length = 0;
    const payload = {
      id: `qa-redesign-${formId}-20261222`,
      form_name: 'tool-request',
      data: {
        name: `Release QA ${formId}`,
        phone: '+13185550123',
        trade: 'Plumbing / HVAC',
        problem: 'QA callback request from the approved redesign; do not contact a real customer.',
        intent: 'Start right away',
        page: 'home'
      }
    };
    const first = await handler({ body: JSON.stringify({ payload }) });
    const duplicate = await handler({ body: JSON.stringify({ payload }) });
    assert.deepEqual(first, { statusCode: 200, body: 'ok' });
    assert.deepEqual(duplicate, { statusCode: 200, body: 'duplicate' });
    assert.equal(messages.length, 1, `${formId} should produce one owner alert`);
    assert.equal(messages[0].to, 'owner-qa@example.com');
    assert.match(messages[0].subject, /HOT lead/);
    assert.match(messages[0].text, /Release QA/);
    assert.equal(messages.some(message => message.to === payload.data.phone), false);
    assert.equal(requests.length, 0, `${formId} must not invoke plan drafting without an email`);
  }
  console.log('Submission-created certification passed for hero and final forms, including deduplication.');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
}).finally(() => {
  global.fetch = originalFetch;
  mail.enabled = originals.enabled;
  mail.send = originals.send;
  store.putJsonIfNew = originals.putJsonIfNew;
  if (originalOwner === undefined) delete process.env.OWNER_SMS_EMAIL;
  else process.env.OWNER_SMS_EMAIL = originalOwner;
});
