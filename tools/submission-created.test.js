const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const Module = require('node:module');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const mailPath = require.resolve(path.join(root, 'netlify/lib/mail.js'));
const handlerPath = require.resolve(path.join(root, 'netlify/functions/submission-created.js'));
const oldMail = require.cache[mailPath] || null;
const oldHandler = require.cache[handlerPath] || null;
const oldFetch = global.fetch;
const envKeys = ['OWNER_EMAIL', 'OWNER_SMS_EMAIL', 'META_CAPI_TOKEN', 'META_PIXEL_ID'];
const oldEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
const sent = [];
const fetchCalls = [];

const mockMail = new Module(mailPath);
mockMail.filename = mailPath;
mockMail.loaded = true;
mockMail.exports = {
  send: async message => {
    sent.push(message);
    return { ok: true };
  }
};
require.cache[mailPath] = mockMail;
delete require.cache[handlerPath];

global.fetch = async (url, options) => {
  fetchCalls.push({ url: String(url), options });
  return { ok: true, status: 200, text: async () => '' };
};
process.env.OWNER_EMAIL = 'owner@example.com';
process.env.OWNER_SMS_EMAIL = 'sms@example.com';
process.env.META_CAPI_TOKEN = 'test-token';
process.env.META_PIXEL_ID = 'test-pixel';

const sha = value => crypto.createHash('sha256').update(value).digest('hex');

async function run() {
  try {
    const { handler } = require(handlerPath);
    const lead = {
      form_name: 'tool-request',
      data: {
        name: 'Taylor Prospects',
        email: 'lead@example.com',
        phone: '+1 (555) 123-4567',
        trade: 'HVAC',
        utm_content: 'winter-ad',
        page: 'hvac',
        landing_page: 'https://tradetoolsmith.com/hvac.html',
        lead_event_id: 'lead-test-1',
        fbp: 'fbp-test',
        fbc: 'fbc-test',
        ua: 'test-agent'
      }
    };
    const result = await handler({ body: JSON.stringify({ payload: lead }) });

    assert.equal(result.statusCode, 200);
    assert.deepEqual(sent.map(message => message.to).sort(), ['owner@example.com', 'sms@example.com']);
    assert.ok(sent.every(message => message.subject === 'CALL BACK NOW: Taylor Prospects +1 (555) 123-4567'));
    assert.ok(sent.every(message => message.text === 'Call back within 15 min. Taylor Prospects, HVAC, +1 (555) 123-4567. From: winter-ad'));
    assert.ok(sent.every(message => message.text.length < 300));
    assert.ok(sent.every(message => message.to !== lead.data.email));
    assert.equal(fetchCalls.length, 1);
    assert.ok(fetchCalls.every(call => !call.url.includes('plan-draft-background')));

    const event = JSON.parse(fetchCalls[0].options.body).data[0];
    assert.equal(event.event_name, 'Lead');
    assert.equal(event.event_id, 'lead-test-1');
    assert.deepEqual(event.user_data.em, [sha('lead@example.com')]);
    assert.deepEqual(event.user_data.ph, [sha('15551234567')]);
    assert.equal(event.user_data.fbp, 'fbp-test');
    assert.equal(event.user_data.fbc, 'fbc-test');
    assert.equal(event.user_data.client_user_agent, 'test-agent');

    sent.length = 0;
    process.env.OWNER_SMS_EMAIL = 'OWNER@example.com';
    const withoutEmail = {
      form_name: 'tool-request',
      data: { name: 'Jordan Caller', phone: '+1 555 111 2222', trade: 'Plumbing', page: 'plumbing' }
    };
    await handler({ body: JSON.stringify({ payload: withoutEmail }) });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'owner@example.com');
    assert.equal(sent[0].text, 'Call back within 15 min. Jordan Caller, Plumbing, +1 555 111 2222. From: plumbing');
    const eventWithoutEmail = JSON.parse(fetchCalls[1].options.body).data[0];
    assert.equal(Object.hasOwn(eventWithoutEmail.user_data, 'em'), false);
    assert.equal(fetchCalls.length, 2);
    assert.ok(fetchCalls.every(call => !call.url.includes('plan-draft-background')));

    sent.length = 0;
    const withoutTrade = {
      form_name: 'tool-request',
      data: { name: 'Casey Caller', phone: '+1 555 222 3333', page: 'home' }
    };
    await handler({ body: JSON.stringify({ payload: withoutTrade }) });

    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, 'owner@example.com');
    assert.equal(sent[0].subject, 'CALL BACK NOW: Casey Caller +1 555 222 3333');
    assert.equal(sent[0].text, 'Call back within 15 min. Casey Caller, +1 555 222 3333. From: home');
    assert.equal(sent[0].text.includes(',,') || sent[0].text.includes(', ,'), false);
    assert.equal(fetchCalls.length, 3);
    assert.ok(fetchCalls.every(call => !call.url.includes('plan-draft-background')));

    console.log('submission-created callback alerts and CAPI passed');
  } finally {
    global.fetch = oldFetch;
    for (const key of envKeys) {
      if (oldEnv[key] === undefined) delete process.env[key];
      else process.env[key] = oldEnv[key];
    }
    delete require.cache[handlerPath];
    delete require.cache[mailPath];
    if (oldHandler) require.cache[handlerPath] = oldHandler;
    if (oldMail) require.cache[mailPath] = oldMail;
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
