const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const Module = require('node:module');
const path = require('node:path');
const test = require('node:test');

const w = require('../tools/activation/fakes');
const store = require('../netlify/lib/store');
const { personalDemoFor } = require('../netlify/lib/demo-check');

const DEMO_NUMBER = '+13185550999';
const CHECK_CALLER = '+13185550123';
const ENDPOINT = require('../netlify/functions/demo-personalize').handler;

function validInput(overrides = {}) {
  return {
    business_name: 'Bayou & Sons, LLC',
    trade: 'plumbing',
    phone: '318-555-0123',
    ...overrides
  };
}

function parsed(response) {
  return { status: response.statusCode, body: JSON.parse(response.body) };
}

function endpointRequest(body, ip = '203.0.113.20') {
  return ENDPOINT(w.post(body, {
    headers: { 'x-nf-client-connection-ip': ip }
  }));
}

function demoClient(overrides = {}) {
  return {
    id: 'shared-demo',
    business_name: 'Shared Demo Company',
    trade: 'plumbing',
    city: 'Monroe',
    twilio_number: DEMO_NUMBER,
    ai_receptionist: true,
    self_serve: false,
    owner_phone: '+13185550001',
    owner_email: 'owner@demo.test',
    demo_close: 'Thank you for trying the shared demo.',
    ...overrides
  };
}

function retellFetchStub() {
  const originalFetch = global.fetch;
  const requests = [];
  global.fetch = async (input, options = {}) => {
    if (String(input) === 'https://api.retellai.com/v2/register-phone-call') {
      requests.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ call_id: `retell-call-${requests.length}` }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      });
    }
    return originalFetch(input, options);
  };
  return {
    requests,
    restore() { global.fetch = originalFetch; }
  };
}

function twilioEvent({ caller, callSid }) {
  return w.twilioSigned({
    From: caller,
    To: DEMO_NUMBER,
    CallSid: callSid
  }, 'ACmain');
}

let webhookEffects;
let personalWebhook;

function loadWebhookWithEffectSpies() {
  const target = require.resolve('../netlify/functions/retell-webhook');
  delete require.cache[target];
  webhookEffects = {
    ownerSms: 0,
    smsFormatting: 0,
    email: 0,
    notify: 0,
    founderText: 0,
    booking: 0,
    jobber: 0,
    provisioning: 0
  };
  const originalLoad = Module._load;
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === target) {
      if (request === '../lib/alerts') return {
        sendOwnerAlert: async () => {
          webhookEffects.ownerSms += 1;
          return { ok: true, sid: 'SM-owner' };
        },
        aiCallAlertSms: () => {
          webhookEffects.smsFormatting += 1;
          return 'owner alert';
        },
        leadAlertEmail: () => ({ text: 'lead email', html: '<p>lead email</p>' }),
        sendTeamLeadAlerts: async () => ({ ok: true })
      };
      if (request === '../lib/mail') return {
        send: async () => { webhookEffects.email += 1; },
        enabled: () => true
      };
      if (request === '../lib/notify') return {
        notifyOwner: async () => { webhookEffects.notify += 1; return { ok: true }; }
      };
      if (request === '../lib/http') return {
        fetchWithTimeout: async () => {
          webhookEffects.founderText += 1;
          return { ok: true, status: 200 };
        }
      };
      if (request === '../lib/booking') return {
        dispatchBooking: async () => { webhookEffects.booking += 1; }
      };
      if (request === '../lib/jobber') return {
        createJobberBooking: async () => { webhookEffects.jobber += 1; }
      };
      if (request === '../lib/provisioning') return {
        recordTestCall: async () => { webhookEffects.provisioning += 1; }
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    personalWebhook = require(target).handler;
  } finally {
    Module._load = originalLoad;
  }
}

function retellEvent(call) {
  return w.retellSigned({ event: 'call_analyzed', call });
}

test.beforeEach(() => {
  w.reset();
  process.env.TT_DEMO_NUMBER = DEMO_NUMBER;
  process.env.TWILIO_AUTH_TOKEN = 'tok-ACmain';
});

test('personal-demo endpoint validates input and stores only a short-lived personalization', async () => {
  const invalidInputs = [
    validInput({ business_name: 'A' }),
    validInput({ business_name: 'A'.repeat(61) }),
    validInput({ business_name: 'Bayou <Plumbing>' }),
    validInput({ business_name: '   ' }),
    validInput({ trade: 'electrical' }),
    validInput({ phone: '555-0100' })
  ];
  for (const input of invalidInputs) {
    const response = parsed(await endpointRequest(input));
    assert.equal(response.status, 400, JSON.stringify(input));
  }

  const now = Date.now();
  const response = parsed(await endpointRequest(validInput()));
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { ok: true, demo_number: DEMO_NUMBER });

  const normalized = '+13185550123';
  const record = await store.getJson(`demo-personal/${normalized}`, null);
  assert.deepEqual(record, {
    business_name: 'Bayou & Sons, LLC',
    trade: 'plumbing',
    expires_at: record.expires_at
  });
  assert.ok(record.expires_at >= now + 15 * 60 * 1000 - 1000);
  assert.ok(record.expires_at <= now + 15 * 60 * 1000 + 1000);
  assert.deepEqual(await personalDemoFor(normalized, DEMO_NUMBER, now), record);

  await store.putJson(`demo-personal/${normalized}`, {
    ...record,
    expires_at: now - 1
  });
  assert.equal(await personalDemoFor(normalized, DEMO_NUMBER, now), null);
});

test('personal demo record reads and writes use strong blob consistency', async () => {
  const storePath = require.resolve('../netlify/lib/store');
  const cachedStore = require.cache[storePath];
  const originalLoad = Module._load;
  const calls = [];
  const fakeStore = {
    async get(key, options) {
      calls.push({ method: 'get', options });
      return null;
    },
    async getWithMetadata(key, options) {
      calls.push({ method: 'getWithMetadata', options });
      return null;
    },
    async setJSON(key, value, conditions) {
      calls.push({ method: 'setJSON', conditions });
      return { modified: true, etag: '"test"' };
    }
  };
  const priorSiteId = process.env.NETLIFY_SITE_ID;
  const priorToken = process.env.NETLIFY_API_TOKEN;
  delete process.env.NETLIFY_SITE_ID;
  delete process.env.NETLIFY_API_TOKEN;
  Module._load = function (request, parent, isMain) {
    if (request === '@netlify/blobs') return {
      getStore(options) {
        calls.push({ method: 'getStore', options });
        if (typeof options === 'string') throw new Error('missing test context');
        return fakeStore;
      }
    };
    return originalLoad.call(this, request, parent, isMain);
  };
  delete require.cache[storePath];
  try {
    const isolatedStore = require(storePath);
    await isolatedStore.getJson('demo-personal/+13185550123', null, { consistency: 'strong' });
    await isolatedStore.updateJson('demo-personal/+13185550123', () => ({ trade: 'plumbing' }), {
      consistency: 'strong'
    });
    const storeConfigs = calls.filter(call => call.method === 'getStore').map(call => call.options);
    assert.ok(storeConfigs.length >= 2);
    assert.ok(storeConfigs.every(options => options.consistency === 'strong'));
    assert.ok(calls.some(call =>
      call.method === 'get' && call.options.consistency === 'strong'
    ));
    assert.ok(calls.some(call =>
      call.method === 'getWithMetadata' && call.options.consistency === 'strong'
    ));
  } finally {
    Module._load = originalLoad;
    delete require.cache[storePath];
    if (cachedStore) require.cache[storePath] = cachedStore;
    if (priorSiteId === undefined) delete process.env.NETLIFY_SITE_ID;
    else process.env.NETLIFY_SITE_ID = priorSiteId;
    if (priorToken === undefined) delete process.env.NETLIFY_API_TOKEN;
    else process.env.NETLIFY_API_TOKEN = priorToken;
  }
});

test('personal-demo endpoint rate-limits by both client IP and normalized phone', async () => {
  for (let index = 0; index < 6; index += 1) {
    const response = parsed(await endpointRequest(
      validInput({ phone: `318-555-${String(1000 + index)}` }),
      '203.0.113.31'
    ));
    assert.equal(response.status, index < 5 ? 200 : 429, `IP attempt ${index + 1}`);
  }

  w.reset();
  process.env.TT_DEMO_NUMBER = DEMO_NUMBER;
  for (let index = 0; index < 6; index += 1) {
    const response = parsed(await endpointRequest(
      validInput({ phone: '318-555-0199' }),
      `203.0.113.${40 + index}`
    ));
    assert.equal(response.status, index < 5 ? 200 : 429, `phone attempt ${index + 1}`);
  }
});

test('personal-demo endpoint makes no outbound calls or notification side effects', async () => {
  let outboundCalls = 0;
  const originalFetch = global.fetch;
  global.fetch = async (...args) => {
    outboundCalls += 1;
    return originalFetch(...args);
  };
  try {
    const response = parsed(await endpointRequest(validInput()));
    assert.equal(response.status, 200);
    assert.equal(outboundCalls, 0);
    assert.equal(w.world.emails.length, 0);
    assert.equal(w.world.twilio.seq, 0);
    assert.deepEqual(w.world.dispatched, []);
  } finally {
    global.fetch = originalFetch;
  }
});

test('only the matching unexpired caller gets personal variables on the shared demo line', async () => {
  await store.saveClient(demoClient());
  const personalized = parsed(await endpointRequest(validInput()));
  assert.equal(personalized.status, 200);

  const expiredCaller = '+13185550124';
  await store.putJson(`demo-personal/${expiredCaller}`, {
    business_name: 'Expired Plumbing',
    trade: 'plumbing_hvac',
    expires_at: Date.now() - 1
  });
  await store.putJson('demo-personal/+13185550125', {
    business_name: 'Another Caller',
    trade: 'hvac',
    expires_at: Date.now() + 15 * 60 * 1000
  });

  const stub = retellFetchStub();
  try {
    const voice = w.fn('twilio-voice');
    const matching = await voice(twilioEvent({
      caller: CHECK_CALLER,
      callSid: 'CA-personal-matched'
    }));
    const expired = await voice(twilioEvent({
      caller: expiredCaller,
      callSid: 'CA-personal-expired'
    }));
    const mismatch = await voice(twilioEvent({
      caller: '+13185550126',
      callSid: 'CA-personal-mismatch'
    }));

    assert.equal(matching.statusCode, 200);
    assert.match(matching.body, /sip:retell-call-1@sip\.retellai\.com/);
    assert.equal(expired.statusCode, 200);
    assert.equal(mismatch.statusCode, 200);

    const matchedCall = stub.requests[0];
    assert.equal(matchedCall.retell_llm_dynamic_variables.business_name, 'Bayou & Sons, LLC');
    assert.equal(matchedCall.retell_llm_dynamic_variables.trade, 'plumbing');
    assert.equal(matchedCall.retell_llm_dynamic_variables.close_step,
      'Then say exactly: "Thank you for trying the shared demo."');
    assert.equal(matchedCall.metadata.personal_demo, true);
    assert.ok(await store.getJson('personal-demo-call/CA-personal-matched', null));
    assert.equal(await store.getJson('personal-demo-call/CA-personal-expired', null), null);

    for (const ordinaryCall of stub.requests.slice(1)) {
      assert.equal(ordinaryCall.retell_llm_dynamic_variables.business_name, 'Shared Demo Company');
      assert.equal(ordinaryCall.metadata.personal_demo, undefined);
    }
    assert.equal(await store.getConvo('shared-demo', CHECK_CALLER), null);
    assert.ok(await store.getConvo('shared-demo', expiredCaller));
    assert.ok(await store.getConvo('shared-demo', '+13185550126'));
    assert.equal(w.world.emails.length, 0);
    assert.equal(w.world.twilio.seq, 0);
  } finally {
    stub.restore();
  }
});

test('call reconciliation skips marked personal-demo calls', async () => {
  await store.saveClient(demoClient({ demo: true }));
  await store.updateJson('personal-demo-call/CA-personal-reconcile', () => ({
    at: new Date().toISOString()
  }), { consistency: 'strong' });

  const originalFetch = global.fetch;
  const originalLoad = Module._load;
  const sent = [];
  const target = require.resolve('../netlify/functions/call-reconcile');
  delete require.cache[target];
  const started = new Date().toISOString();
  global.fetch = async () => ({
    ok: true,
    json: async () => ({
      calls: [
        {
          sid: 'CA-personal-reconcile',
          direction: 'inbound',
          start_time: started,
          from: CHECK_CALLER,
          status: 'no-answer',
          duration: '0'
        },
        {
          sid: 'CA-ordinary-reconcile',
          direction: 'inbound',
          start_time: started,
          from: '+13185550126',
          status: 'no-answer',
          duration: '0'
        }
      ]
    })
  });
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === target && request === '../lib/mail') {
      return {
        send: async message => { sent.push(message); },
        enabled: () => true
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const response = await require(target).handler();
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { checked: 2, gaps: 1 });
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /\(318\) 555-0126/);
    assert.doesNotMatch(sent[0].text, new RegExp(CHECK_CALLER.replace(/[+]/g, '\\+')));
  } finally {
    Module._load = originalLoad;
    global.fetch = originalFetch;
    delete require.cache[target];
  }
});

test('call reconciliation continues and alerts when a personal-demo marker read fails', async () => {
  const regularNumber = '+13185550888';
  await store.saveClient(demoClient({ demo: true }));
  await store.saveClient(demoClient({
    id: 'ordinary-reconcile',
    twilio_number: regularNumber,
    demo: false
  }));

  const originalFetch = global.fetch;
  const originalLoad = Module._load;
  const originalGetJsonOrThrow = store.getJsonOrThrow;
  const originalConsoleError = console.error;
  const sent = [];
  const errors = [];
  let markerReads = 0;
  const target = require.resolve('../netlify/functions/call-reconcile');
  delete require.cache[target];
  const started = new Date().toISOString();
  global.fetch = async input => {
    const number = new URL(String(input)).searchParams.get('To');
    return {
      ok: true,
      json: async () => ({
        calls: [{
          sid: number === DEMO_NUMBER ? 'CA-marker-error' : 'CA-after-marker-error',
          direction: 'inbound',
          start_time: started,
          from: number === DEMO_NUMBER ? CHECK_CALLER : '+13185550126',
          status: 'no-answer',
          duration: '0'
        }]
      })
    };
  };
  store.getJsonOrThrow = async (key, fallback, options) => {
    if (key.startsWith('personal-demo-call/')) {
      markerReads += 1;
      throw new Error('blob unavailable');
    }
    return originalGetJsonOrThrow(key, fallback, options);
  };
  console.error = (...args) => errors.push(args);
  Module._load = function (request, parent, isMain) {
    if (parent && parent.filename === target && request === '../lib/mail') {
      return {
        send: async message => { sent.push(message); },
        enabled: () => true
      };
    }
    return originalLoad.call(this, request, parent, isMain);
  };
  try {
    const response = await require(target).handler();
    assert.equal(response.statusCode, 200);
    assert.deepEqual(JSON.parse(response.body), { checked: 2, gaps: 2 });
    assert.equal(markerReads, 1);
    assert.match(errors.flat().join(' '), /personal demo marker read failed for CA-marker-error/);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /\(318\) 555-0123/);
    assert.match(sent[0].text, /\(318\) 555-0126/);
  } finally {
    Module._load = originalLoad;
    global.fetch = originalFetch;
    store.getJsonOrThrow = originalGetJsonOrThrow;
    console.error = originalConsoleError;
    delete require.cache[target];
  }
});

test('personal-demo webhook stores no lead and calls no alert, notification, or booking dependency', async () => {
  await store.saveClient(demoClient({ self_serve: true }));
  loadWebhookWithEffectSpies();

  const response = await personalWebhook(retellEvent({
    call_id: 'retell-personal-hook',
    from_number: CHECK_CALLER,
    to_number: DEMO_NUMBER,
    metadata: {
      client_id: 'shared-demo',
      call_sid: 'CA-personal-hook',
      personal_demo: true
    },
    transcript: 'Caller asked for a repair.',
    call_analysis: {
      call_summary: 'Repair request',
      custom_analysis_data: {
        caller_name: 'Pat',
        job_description: 'Leaking pipe',
        text_consent: true
      }
    }
  }));

  assert.equal(response.statusCode, 200);
  assert.equal(response.body, 'personal demo');
  assert.equal(await store.getConvo('shared-demo', CHECK_CALLER), null);
  assert.deepEqual(await store.listLeads('shared-demo'), []);
  assert.deepEqual(webhookEffects, {
    ownerSms: 0,
    smsFormatting: 0,
    email: 0,
    notify: 0,
    founderText: 0,
    booking: 0,
    jobber: 0,
    provisioning: 0
  });
});

test('ordinary tenant voice calls still create a lead and notify the owner', async () => {
  const regularNumber = '+13185550888';
  const caller = '+13185550127';
  await store.saveClient(demoClient({
    id: 'ordinary-tenant',
    twilio_number: regularNumber,
    self_serve: false
  }));
  loadWebhookWithEffectSpies();
  webhookEffects = Object.fromEntries(Object.keys(webhookEffects).map(key => [key, 0]));

  const response = await personalWebhook(retellEvent({
    call_id: 'retell-ordinary-hook',
    from_number: caller,
    to_number: regularNumber,
    metadata: {
      client_id: 'ordinary-tenant',
      call_sid: 'CA-ordinary-hook'
    },
    transcript: 'Caller asks about a clogged drain.',
    call_analysis: {
      call_summary: 'Clogged drain request',
      custom_analysis_data: {
        caller_name: 'Jordan',
        job_description: 'Clogged drain',
        text_consent: false
      }
    }
  }));

  assert.equal(response.statusCode, 200);
  assert.equal(response.body, 'ok');
  const leads = await store.listLeads('ordinary-tenant');
  assert.equal(leads.length, 1);
  assert.equal(leads[0].lead.service, 'Clogged drain');
  assert.equal(webhookEffects.ownerSms, 1);
  assert.equal(webhookEffects.email, 1);
  assert.equal(webhookEffects.founderText, 0);
  assert.equal(webhookEffects.booking, 0);
  assert.equal(webhookEffects.jobber, 0);
});

test('personalized demo form submits and remains within narrow and desktop viewports', async () => {
  const testsRoot = path.resolve(__dirname, '..');
  const siteRoot = path.join(testsRoot, 'site');
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const file = path.join(siteRoot, pathname === '/' ? 'index.html' : pathname.slice(1));
    if (!file.startsWith(siteRoot)) {
      response.writeHead(403).end();
      return;
    }
    fs.readFile(file, (error, content) => {
      if (error) {
        response.writeHead(404).end();
        return;
      }
      const type = file.endsWith('.html') ? 'text/html'
        : file.endsWith('.css') ? 'text/css'
          : file.endsWith('.js') ? 'text/javascript'
            : 'application/octet-stream';
      response.writeHead(200, { 'Content-Type': type }).end(content);
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const { chromium } = require('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    for (const width of [320, 390, 1440]) {
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/.netlify/functions/demo-personalize', async route => {
        assert.equal(route.request().method(), 'POST');
        const requestBody = route.request().postDataJSON();
        assert.deepEqual(requestBody, {
          business_name: 'Bayou Plumbing',
          trade: 'plumbing',
          phone: '318-555-0123'
        });
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ ok: true, demo_number: DEMO_NUMBER })
        });
      });
      await page.goto(`http://127.0.0.1:${address.port}/`, { waitUntil: 'domcontentloaded' });
      await page.locator('#personal-demo-form').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#personal-demo-form').getAttribute('method'), 'post');
      assert.equal(
        await page.locator('#personal-demo-form').getAttribute('action'),
        '/.netlify/functions/demo-personalize'
      );
      await page.locator('#personal-demo-business').fill('Bayou Plumbing');
      await page.locator('#personal-demo-trade').selectOption('plumbing');
      await page.locator('#personal-demo-phone').fill('318-555-0123');
      await page.locator('#personal-demo-form button[type="submit"]').click();
      await page.waitForFunction(() => {
        const result = document.getElementById('personal-demo-result');
        return result && result.querySelector('a[href^="tel:"]');
      });
      const result = await page.locator('#personal-demo-result').innerText();
      assert.match(result, /Call \(318\) 555-0999 from this phone in the next 15 minutes\./);
      assert.equal(await page.locator('#personal-demo-result a').getAttribute('href'), `tel:${DEMO_NUMBER}`);
      const dimensions = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        document: document.documentElement.scrollWidth,
        form: (() => {
          const rect = document.getElementById('personal-demo-form').getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        })(),
        controls: Array.from(document.querySelectorAll(
          '#personal-demo-form input, #personal-demo-form select, #personal-demo-form button'
        )).map(element => {
          const rect = element.getBoundingClientRect();
          return { left: rect.left, right: rect.right };
        })
      }));
      assert.ok(dimensions.document <= dimensions.viewport + 1,
        `${width}px viewport overflows to ${dimensions.document}px`);
      assert.ok(dimensions.form.left >= 0 && dimensions.form.right <= width + 1,
        `${width}px form extends outside viewport`);
      assert.ok(dimensions.controls.every(rect => rect.left >= 0 && rect.right <= width + 1),
        `${width}px form control extends outside viewport`);
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
  }
});
