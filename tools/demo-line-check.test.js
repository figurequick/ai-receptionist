const assert = require('node:assert/strict');
const store = require('../netlify/lib/store');
const mail = require('../netlify/lib/mail');
const agentConfig = require('../retell/agent_config.json');
const llmConfig = require('../retell/llm_config.json');

const functionPath = require.resolve('../netlify/functions/demo-line-check');
const originalEnv = Object.fromEntries([
  'DEMO_CHECK_FROM_NUMBER',
  'TT_DEMO_NUMBER',
  'SITE_URL',
  'OWNER_ALERT_EMAIL',
  'TWILIO_ACCOUNT_SID',
  'TWILIO_AUTH_TOKEN',
  'RETELL_API_KEY',
  'RETELL_AGENT_ID',
  'RETELL_AGENT_VERSION'
].map(key => [key, process.env[key]]));
const originalFetch = global.fetch;
const originalGetJson = store.getJson;
const originalPutJson = store.putJson;
const originalSend = mail.send;
const CHECK_FROM = '+13183746366';
const DEMO = '+13185558267';
const RETELL_AGENT_ID = 'agent-demo-line-check-test';
const TODAY = '2026-12-20';
const NOW = Date.parse(`${TODAY}T13:10:00.000Z`);
const STATE_KEY = `demo-line-check/${TODAY}`;
const WEBHOOK_KEY = `demo-line-check-call/${TODAY}`;
const EXPECTED_VOICE_URL = 'https://tradetoolsmith.com/.netlify/functions/twilio-voice';
const blobs = new Map();
const emails = [];
let mailOutcomes = [];
let requests = [];
let run;

function response(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data
  };
}

function reset() {
  blobs.clear();
  emails.length = 0;
  mailOutcomes = [];
  requests = [];
}

function setPlacedState({ placedAt = NOW - 6 * 60 * 1000, done = false } = {}) {
  blobs.set(STATE_KEY, {
    call_sid: 'CA_TEST_CALL',
    placed_at: new Date(placedAt).toISOString(),
    ...(done ? { done: true } : {})
  });
}

function validCalls({
  incomingNumber = { phone_number: DEMO, voice_url: EXPECTED_VOICE_URL, voice_method: 'POST' },
  inboundCalls = [{
    sid: 'CA_INBOUND',
    from: CHECK_FROM,
    to: DEMO,
    direction: 'inbound',
    status: 'completed',
    start_time: new Date(NOW - 5 * 60 * 1000).toISOString()
  }],
  childCalls = [{
    sid: 'CA_SIP',
    to: 'sip:test@sip.retellai.com',
    status: 'completed',
    duration: '15'
  }],
  postStatus = 201
} = {}) {
  global.fetch = async (url, options = {}) => {
    const parsed = new URL(String(url));
    requests.push({ url: parsed, options });

    if (parsed.hostname === 'api.retellai.com') {
      if (parsed.pathname === `/get-agent/${RETELL_AGENT_ID}`) {
        const agent = structuredClone(agentConfig);
        agent.is_published = true;
        agent.response_engine.version = '7';
        return response(agent);
      }
      if (parsed.pathname === `/get-retell-llm/${agentConfig.response_engine.llm_id}`) {
        const llm = structuredClone(llmConfig);
        llm.is_published = true;
        return response(llm);
      }
      if (parsed.pathname.startsWith('/v2/get-call/')) {
        return response({ agent_version: 0 });
      }
      throw new Error(`Unexpected Retell request: ${parsed}`);
    }

    if (options.method === 'POST') {
      return response({ sid: 'CA_TEST_CALL' }, postStatus);
    }
    if (parsed.pathname.endsWith('/IncomingPhoneNumbers.json')) {
      return response({ incoming_phone_numbers: incomingNumber ? [incomingNumber] : [] });
    }
    if (parsed.pathname.endsWith('/Calls.json') && parsed.searchParams.has('ParentCallSid')) {
      return response({ calls: childCalls });
    }
    if (parsed.pathname.endsWith('/Calls.json')) {
      return response({ calls: inboundCalls });
    }
    throw new Error(`Unexpected request: ${parsed}`);
  };
}

function setWebhookRecord(record = {}) {
  blobs.set(WEBHOOK_KEY, Object.assign({
    call_id: 'CA_RETELL',
    at: new Date(NOW - 5 * 60 * 1000).toISOString(),
    greeting_ok: true
  }, record));
}

function loadHandler() {
  delete require.cache[functionPath];
  ({ run } = require(functionPath));
}

async function runTests() {
  try {
    process.env.DEMO_CHECK_FROM_NUMBER = CHECK_FROM;
    process.env.TT_DEMO_NUMBER = DEMO;
    process.env.SITE_URL = 'https://tradetoolsmith.com';
    process.env.OWNER_ALERT_EMAIL = 'owner@example.com';
    process.env.TWILIO_ACCOUNT_SID = 'AC_TEST';
    process.env.TWILIO_AUTH_TOKEN = 'twilio-test-token';
    process.env.RETELL_API_KEY = 'retell-test-key';
    process.env.RETELL_AGENT_ID = RETELL_AGENT_ID;
    process.env.RETELL_AGENT_VERSION = '0';
    store.getJson = async (key, fallback) => blobs.has(key) ? blobs.get(key) : fallback;
    store.putJson = async (key, value) => { blobs.set(key, structuredClone(value)); };
    mail.send = async message => {
      emails.push(structuredClone(message));
      const outcome = mailOutcomes.length ? mailOutcomes.shift() : { ok: true };
      if (outcome instanceof Error) throw outcome;
      return outcome;
    };
    loadHandler();

    reset();
    validCalls();
    let result = await run(NOW);
    const placed = blobs.get(STATE_KEY);
    assert.deepEqual(placed, {
      call_sid: 'CA_TEST_CALL',
      placed_at: new Date(NOW).toISOString()
    });
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.method, 'POST');
    assert.equal(requests[0].url.pathname, '/2010-04-01/Accounts/AC_TEST/Calls.json');
    const callBody = new URLSearchParams(requests[0].options.body);
    assert.equal(callBody.get('To'), DEMO);
    assert.equal(callBody.get('From'), CHECK_FROM);
    assert.equal(callBody.get('Twiml'), '<Response><Pause length="20"/></Response>');
    assert.equal(emails.length, 0);
    assert.equal(result.statusCode, 200);
    console.log('✓ places a call when no state exists');

    reset();
    setPlacedState({ placedAt: NOW - 4 * 60 * 1000 });
    validCalls();
    result = await run(NOW);
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body).waiting, true);
    assert.equal(requests.length, 0);
    assert.equal(emails.length, 0);
    console.log('✓ no-op while the call is under five minutes old');

    reset();
    setPlacedState();
    setWebhookRecord();
    validCalls();
    result = await run(NOW);
    assert.equal(result.statusCode, 200);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 0);
    const callsRequest = requests.find(request =>
      request.url.pathname.endsWith('/Calls.json') && !request.url.searchParams.has('ParentCallSid')
    );
    assert.ok(callsRequest.url.search.includes('StartTime%3E='));
    assert.equal(callsRequest.url.search.includes('%3E%3D'), false);
    assert.equal(callsRequest.url.searchParams.get('StartTime>'), TODAY);
    assert.ok(requests.some(request => request.url.searchParams.get('ParentCallSid') === 'CA_INBOUND'));
    console.log('✓ successful checks mark done without email');

    reset();
    setPlacedState();
    validCalls();
    mailOutcomes = [{ ok: false }, { ok: true }];
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, undefined);
    assert.equal(blobs.get(STATE_KEY).call_sid, 'CA_TEST_CALL');
    assert.equal(emails.length, 1);
    await run(NOW + 10 * 60 * 1000);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 2);
    console.log('✓ failed email leaves state retryable and a later run resends');

    reset();
    setPlacedState();
    validCalls();
    mailOutcomes = [new Error('mail unavailable')];
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, undefined);
    assert.equal(emails.length, 1);
    console.log('✓ thrown mail error leaves state retryable');

    reset();
    setPlacedState();
    validCalls();
    mailOutcomes = [{ skipped: true }];
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    console.log('✓ skipped mail is treated as complete');

    reset();
    setPlacedState();
    setWebhookRecord();
    validCalls({ inboundCalls: [] });
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /No inbound call/);
    console.log('✓ missing inbound call produces a failure email');

    reset();
    setPlacedState();
    setWebhookRecord();
    validCalls({
      inboundCalls: [{
        sid: 'CA_OLD_INBOUND',
        from: CHECK_FROM,
        to: DEMO,
        direction: 'inbound',
        status: 'completed',
        start_time: new Date(NOW - 8 * 60 * 1000).toISOString()
      }]
    });
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /No inbound call/);
    assert.equal(requests.some(request => request.url.searchParams.has('ParentCallSid')), false);
    console.log('✓ successful SIP call from before this check is ignored');

    reset();
    setPlacedState();
    setWebhookRecord({ at: new Date(NOW - 7 * 60 * 1000).toISOString() });
    validCalls();
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /webhook record predates/);
    console.log('✓ same-day webhook record from before placement does not satisfy the check');

    reset();
    setPlacedState();
    setWebhookRecord();
    validCalls({
      incomingNumber: {
        phone_number: DEMO,
        voice_url: 'https://wrong.example/twilio-voice',
        voice_method: 'GET'
      }
    });
    result = await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.equal(emails[0].to, 'owner@example.com');
    assert.equal(emails[0].subject, 'Demo line check FAILED');
    assert.match(emails[0].text, /voice URL/);
    assert.match(emails[0].text, /voice method/);
    assert.match(emails[0].text, /Call \(318\) 515-8267 to confirm/);
    console.log('✓ wrong voice URL and method produce one failure email');

    for (const childCalls of [
      [],
      [{ sid: 'CA_SHORT', to: 'sip:test@sip.retellai.com', status: 'completed', duration: '9' }]
    ]) {
      reset();
      setPlacedState();
      setWebhookRecord();
      validCalls({ childCalls });
      await run(NOW);
      assert.equal(blobs.get(STATE_KEY).done, true);
      assert.equal(emails.length, 1);
      assert.match(emails[0].text, /No completed SIP child call/);
    }
    console.log('✓ missing or short SIP child call produces a failure email');

    reset();
    setPlacedState();
    validCalls();
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /webhook record.*missing/i);
    console.log('✓ missing Retell webhook record produces a failure email');

    reset();
    setPlacedState();
    setWebhookRecord({ call_id: 'CA_RETELL', greeting_ok: false });
    validCalls();
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /virtual assistant/);
    console.log('✓ failed greeting check produces a failure email');

    reset();
    validCalls({ postStatus: 400 });
    await run(NOW);
    assert.equal(blobs.get(STATE_KEY).done, true);
    assert.equal(blobs.get(STATE_KEY).failure.includes('400'), true);
    assert.equal(emails.length, 1);
    assert.match(emails[0].text, /Could not place the demo line test call/);
    assert.equal(requests.length, 1);
    console.log('✓ failed call POST sends an email and marks the day done');

    reset();
    setPlacedState({ done: true });
    validCalls();
    result = await run(NOW);
    assert.equal(result.statusCode, 200);
    assert.equal(JSON.parse(result.body).skipped, true);
    assert.equal(requests.length, 0);
    assert.equal(emails.length, 0);
    console.log('✓ done state is a no-op');

    console.log('demo-line-check tests passed');
  } finally {
    global.fetch = originalFetch;
    store.getJson = originalGetJson;
    store.putJson = originalPutJson;
    mail.send = originalSend;
    delete require.cache[functionPath];
    for (const [key, value] of Object.entries(originalEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

runTests().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
