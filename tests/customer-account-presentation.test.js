const assert = require('node:assert/strict');
const test = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

const root = path.resolve(__dirname, '..');
const approvedOffers = {
  founding: { monthly_cents: 19700, setup_cents: 0, trial_days: 30 },
  standard: { monthly_cents: 29700, setup_cents: 49900, trial_days: 0 }
};
const port = 4199;
const base = `http://127.0.0.1:${port}`;
let server;
let browser;

function chromePath() {
  try {
    return execFileSync('sh', ['-lc', 'command -v google-chrome'], { encoding: 'utf8' }).trim() || null;
  } catch (error) {
    return null;
  }
}

async function waitForServer() {
  const started = Date.now();
  while (Date.now() - started < 10000) {
    try {
      if ((await fetch(`${base}/account.html`)).ok) return;
    } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('static test server did not start');
}

function fixture(overrides = {}) {
  const value = {
    email: 'owner@example.com',
    state: 'ACCOUNT_CREATED',
    blockers: ['billing'],
    terms: { version: '2026-12-23', accepted: false },
    offer: { founding_remaining: 3, offers: approvedOffers },
    billing: { plan: null, status: 'none' },
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: false, missing: [] },
    number: null,
    activation: {},
    leads: [],
    notifications: []
  };
  for (const [key, override] of Object.entries(overrides)) {
    if (override && typeof override === 'object' && !Array.isArray(override) && value[key] && typeof value[key] === 'object' && !Array.isArray(value[key])) {
      value[key] = { ...value[key], ...override };
    } else {
      value[key] = override;
    }
  }
  return value;
}

async function openAccount(data, viewport = { width: 390, height: 844 }, beforeNavigate) {
  const context = await browser.newContext({ viewport });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await page.route('**/.netlify/functions/account', route => {
    const body = route.request().method() === 'GET'
      ? (typeof data === 'function' ? data() : data)
      : { ok: true };
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) });
  });
  if (beforeNavigate) beforeNavigate(page);
  const response = await page.goto(`${base}/account.html`, { waitUntil: 'domcontentloaded' });
  assert.equal(response.status(), 200);
  await page.waitForFunction(() => document.getElementById('state').textContent !== 'Loading');
  return { context, page, errors };
}

async function closeOpened(opened) {
  await opened.context.close();
  assert.deepEqual(opened.errors, []);
}

test.before(async () => {
  server = spawn('python3', ['-m', 'http.server', String(port), '--directory', 'site'], {
    cwd: root,
    stdio: 'ignore'
  });
  await waitForServer();
  const executablePath = chromePath();
  browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath, args: ['--no-sandbox'] } : {})
  });
});

test.after(async () => {
  if (browser) await browser.close();
  if (server) server.kill();
});

test('initial checkout presentation does not promise founding pricing before eligibility loads', () => {
  const staticHtml = fs.readFileSync(path.join(root, 'site/account.html'), 'utf8').split('<script>')[0];
  const checkoutHtml = staticHtml.match(/<section id="checkout"[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(checkoutHtml, /30-day free trial|30 free days|\$197|approved founding-member price/);
  assert.match(checkoutHtml, /Checking your subscription options/);
  assert.match(checkoutHtml, /Continue securely/);
});

test('signup presents both approved plan paths without claiming founding availability', () => {
  const staticHtml = fs.readFileSync(path.join(root, 'site/signup.html'), 'utf8');
  const visibleHtml = staticHtml.replace(/<bdi data-price="[^"]+">([\s\S]*?)<\/bdi>/gi, '$1');
  assert.match(visibleHtml, /Eligible founding members: \$0 for 30 days after activation, then \$197\/month with no setup fee\./);
  assert.match(visibleHtml, /Standard plan: \$297\/month plus a one-time \$499 setup fee; no trial\./);
  assert.match(staticHtml, /Your exact offer is confirmed before secure checkout\./);
  assert.doesNotMatch(staticHtml, /first 10 founding members/);
});

test('eligible founding customer sees customer-first copy and accurate founding checkout terms', async () => {
  const opened = await openAccount(fixture());
  const { page } = opened;
  assert.equal(await page.locator('#title').textContent(), "Let's get your receptionist ready.");
  assert.match(await page.locator('#summary').textContent(), /few steps away/);
  assert.match(await page.locator('#summary').textContent(), /Bayou Plumbing/);
  assert.match(await page.locator('#summary').textContent(), /owner@example\.com/);
  assert.equal(await page.locator('#state').textContent(), 'CURRENT — Secure your offer');
  assert.equal(await page.locator('#checkout').isVisible(), true);
  assert.equal(await page.locator('#checkout-heading').textContent(), 'Activate your 30-day free trial.');
  assert.equal(await page.locator('#plan-badge').textContent(), 'Founding member');
  assert.equal(await page.locator('#slots').textContent(), '3 founding spots remain');
  assert.match(await page.locator('#plan-amount').textContent(), /\$197/);
  assert.equal(await page.locator('#plan-copy').textContent(), 'Securely save your payment method today. Your 30 free days begin only after your receptionist is activated.');
  assert.match(await page.locator('#plan-fine').textContent(), /No setup fee\. Founding rate retained\. No charge today\./);
  assert.equal(await page.locator('#checkout-legend').textContent(), 'Secure your founding-member offer.');
  assert.match(await page.locator('#terms-copy').textContent(), /founding-member price/);
  assert.equal(await page.locator('#checkout-button').textContent(), 'Continue securely');
  assert.equal(await page.locator('#terms-check').evaluate(input => input.required), true);
  assert.equal(await page.locator('#checkout-form').evaluate(form => form.checkValidity()), false);
  await page.locator('#terms-check').check();
  assert.equal(await page.locator('#checkout-form').evaluate(form => form.checkValidity()), true);
  await closeOpened(opened);
});

test('standard customer sees only standard pricing and no founding-trial promise', async () => {
  const opened = await openAccount(fixture({ offer: { founding_remaining: 0, offers: approvedOffers } }));
  const { page } = opened;
  const checkoutText = await page.locator('#checkout').innerText();
  assert.equal(await page.locator('#checkout-heading').textContent(), 'Secure your standard plan.');
  assert.equal(await page.locator('#plan-badge').textContent(), 'Standard plan');
  assert.equal(await page.locator('#slots').textContent(), 'Founding spots are filled');
  assert.match(checkoutText, /\$297/);
  assert.match(checkoutText, /\$499 one-time setup fee\. No trial\./);
  assert.match(checkoutText, /first month and one-time setup fee are collected now/);
  assert.match(checkoutText, /approved standard price/);
  assert.doesNotMatch(checkoutText, /\$197/);
  assert.doesNotMatch(checkoutText, /30-day free trial|30 free days|approved founding-member price/);
  assert.equal(await page.locator('#checkout-button').textContent(), 'Continue securely');
  await closeOpened(opened);
});

test('checkout amounts and trial duration use the API offer values', async () => {
  const offers = {
    founding: { monthly_cents: 21123, setup_cents: 5000, trial_days: 21 },
    standard: { monthly_cents: 32145, setup_cents: 45678, trial_days: 0 }
  };
  const founding = await openAccount(fixture({ offer: { founding_remaining: 1, offers } }));
  assert.equal(await founding.page.locator('#checkout-heading').textContent(), 'Activate your 21-day free trial.');
  assert.equal((await founding.page.locator('#plan-amount').textContent()).trim(), '$211.23 /month');
  assert.equal(await founding.page.locator('#plan-fine').textContent(), '$50 one-time setup fee. Founding rate retained. No charge today.');
  await closeOpened(founding);

  const standard = await openAccount(fixture({ offer: { founding_remaining: 0, offers } }));
  assert.equal((await standard.page.locator('#plan-amount').textContent()).trim(), '$321.45 /month');
  assert.match(await standard.page.locator('#plan-copy').textContent(), /^\$456\.78 one-time setup fee/);
  await closeOpened(standard);
});

test('a founding-unavailable customer can still reach the verified standard checkout presentation', async () => {
  const opened = await openAccount(fixture({
    state: 'PAYMENT_PENDING',
    billing: { status: 'founding_unavailable', plan: null },
    offer: { founding_remaining: 0, offers: approvedOffers }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#checkout').isVisible(), true);
  assert.equal(await page.locator('#checkout-heading').textContent(), 'Secure your standard plan.');
  assert.equal(await page.locator('#plan-badge').textContent(), 'Standard plan');
  await closeOpened(opened);
});

test('payment-pending checkout does not show false payment success', async () => {
  const opened = await openAccount(fixture({ state: 'PAYMENT_PENDING' }));
  const { page } = opened;
  assert.equal(await page.locator('#state').textContent(), 'CURRENT — Secure your offer');
  assert.equal(await page.locator('#billing').textContent(), 'none');
  assert.equal(await page.locator('#checkout').isVisible(), true);
  assert.equal(await page.locator('#setup-action').isVisible(), false);
  assert.match(await page.locator('#blockers').textContent(), /billing/);
  await closeOpened(opened);
});

test('checkout clicked before account data loads shows recoverable guidance instead of failing silently', async () => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  const data = fixture();
  await page.route('**/.netlify/functions/account', async route => {
    if (route.request().method() === 'GET') await new Promise(resolve => setTimeout(resolve, 400));
    route.fulfill({ contentType: 'application/json', body: JSON.stringify(route.request().method() === 'GET' ? data : { ok: true }) });
  });
  await page.goto(`${base}/account.html`, { waitUntil: 'domcontentloaded' });
  await page.locator('#terms-check').check();
  await page.locator('#checkout-button').click();
  await page.waitForFunction(() => document.getElementById('checkout-error').classList.contains('show'));
  assert.equal(await page.locator('#checkout-error').textContent(), 'Your account is still loading. Try again in a moment.');
  await page.waitForFunction(() => document.getElementById('state').textContent !== 'Loading');
  assert.equal(await page.locator('#checkout-heading').textContent(), 'Activate your 30-day free trial.');
  await context.close();
  assert.deepEqual(errors, []);
});

test('verified payment, provisioning, test, and forwarding states expose the appropriate guidance', async () => {
  const scenarios = [
    {
      name: 'checkout verified',
      data: fixture({ state: 'PAYMENT_VERIFIED', billing: { status: 'card_on_file', plan: 'founding' } }),
      state: 'CURRENT — Tell us about your business',
      heading: 'Tell us about your business.',
      link: 'Continue',
      activationVisible: false
    },
    {
      name: 'provisioning pending',
      data: fixture({
        state: 'PROVISIONING_RUNNING', billing: { status: 'card_on_file', plan: 'founding' },
        setup: { data: { business_name: 'Bayou Plumbing' }, completed: true }
      }),
      state: 'WAITING — We\'re preparing your receptionist',
      heading: 'We\'re preparing your receptionist.',
      linkHidden: true,
      activationVisible: false
    },
    {
      name: 'test required',
      data: fixture({
        state: 'TEST_READY', billing: { status: 'card_on_file', plan: 'founding' }, number: '+13185550123',
        setup: { data: { business_name: 'Bayou Plumbing' }, completed: true }
      }),
      state: 'CURRENT — Test your receptionist',
      activationVisible: true,
      dial: '+13185550123'
    },
    {
      name: 'forwarding required',
      data: fixture({
        state: 'ACTIVATION_READY', billing: { status: 'card_on_file', plan: 'founding' }, number: '+13185550123',
        setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
        activation: { test_passed_at: '2026-12-24T00:00:00Z' }
      }),
      state: 'CURRENT — Connect your business calls',
      activationVisible: true,
      dial: '+13185550123',
      activateCopy: 'The 30-day trial starts now.'
    },
    {
      name: 'standard forwarding required',
      data: fixture({
        state: 'ACTIVATION_READY', billing: { status: 'active', plan: 'standard' }, number: '+13185550123',
        setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
        activation: { test_passed_at: '2026-12-24T00:00:00Z' }
      }),
      state: 'CURRENT — Connect your business calls',
      activationVisible: true,
      dial: '+13185550123',
      activateCopy: 'Activation starts your receptionist service.'
    }
  ];
  for (const scenario of scenarios) {
    const opened = await openAccount(scenario.data);
    const { page } = opened;
    assert.equal(await page.locator('#state').textContent(), scenario.state, scenario.name);
    assert.equal(await page.locator('#activation').isVisible(), scenario.activationVisible, scenario.name);
    if (scenario.heading) assert.equal(await page.locator('#next-heading').textContent(), scenario.heading, scenario.name);
    if (scenario.link) assert.equal(await page.locator('#next-link').textContent(), scenario.link, scenario.name);
    if (scenario.linkHidden) assert.equal(await page.locator('#next-link').isVisible(), false, scenario.name);
    if (scenario.dial) assert.match(await page.locator('#dial-copy').textContent(), new RegExp(scenario.dial.replace(/[+.]/g, '\\$&')), scenario.name);
    if (scenario.activateCopy) assert.equal(await page.locator('#activate-copy').textContent(), scenario.activateCopy, scenario.name);
    await closeOpened(opened);
  }
});

test('active customer is guided to leads instead of activation steps', async () => {
  const opened = await openAccount(fixture({
    state: 'ACTIVE', billing: { status: 'trialing', plan: 'founding' }, number: '+13185550123',
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
    activation: { test_passed_at: 't', forwarding_verified_at: 'f', activated_at: 'a' },
    leads: [{ name: 'Pat', phone: '+13185550001', service: 'Water heater leak', urgency: 'urgent', updated_at: 'today' }]
  }));
  const { page } = opened;
  assert.equal(await page.locator('#state').textContent(), 'COMPLETE — Your receptionist is active');
  assert.equal(await page.locator('#title').textContent(), 'Bayou Plumbing is active');
  assert.match(await page.locator('#summary').textContent(), /answering calls and capturing leads/);
  assert.equal(await page.locator('#activation').isVisible(), false);
  assert.equal(await page.locator('#next-heading').textContent(), 'Your receptionist is active');
  assert.equal(await page.locator('#next-link').textContent(), 'View your leads');
  assert.equal(await page.locator('#next-link').getAttribute('href'), '#leads');
  assert.match(await page.locator('#lead-list').textContent(), /Pat/);
  assert.match(await page.locator('#lead-list').textContent(), /Water heater leak/);
  assert.equal(await page.locator('#portal').isVisible(), true);
  await closeOpened(opened);
});

test('active override without a test call shows the pending test-call instructions', async () => {
  const opened = await openAccount(fixture({
    state: 'ACTIVE', billing: { status: 'trialing', plan: 'founding' }, number: '+13185550123',
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
    activation: { activated_at: 'a' }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#activation').isVisible(), true);
  assert.equal(await page.locator('#forwarding-guides').isVisible(), true);
  assert.equal(await page.locator('#dial-copy').textContent(), 'Call +13185550123 and complete a service request.');
  assert.equal(await page.locator('#dial-copy a').getAttribute('href'), 'tel:+13185550123');
  assert.equal(await page.locator('#forward-start').isDisabled(), true);
  assert.equal(await page.locator('#forward-confirm').isDisabled(), true);
  assert.deepEqual(
    await page.locator('#activation .step').evaluateAll(steps => steps.map(step => step.hidden)),
    [false, false, false, true]
  );
  await closeOpened(opened);
});

test('active override with a passed test call enables forwarding verification', async () => {
  const opened = await openAccount(fixture({
    state: 'ACTIVE', billing: { status: 'trialing', plan: 'founding' }, number: '+13185550123',
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
    activation: { test_passed_at: 't', activated_at: 'a' }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#activation').isVisible(), true);
  assert.equal(await page.locator('#forward-start').isEnabled(), true);
  assert.equal(await page.locator('#forward-confirm').isDisabled(), true);
  assert.deepEqual(
    await page.locator('#activation .step').evaluateAll(steps => steps.map(step => step.hidden)),
    [false, false, false, true]
  );
  await closeOpened(opened);
});

test('active override polls an active forwarding check until confirm enables without reload', async () => {
  let getCount = 0;
  let navigations = 0;
  const opened = await openAccount(() => {
    getCount += 1;
    return fixture({
      state: 'ACTIVE', billing: { status: 'trialing', plan: 'founding' }, number: '+13185550123',
      setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
      activation: {
        test_passed_at: 't',
        forwarding_check_active: true,
        forwarding_call_seen: getCount > 1,
        activated_at: 'a'
      }
    });
  }, { width: 390, height: 844 }, page => {
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) navigations += 1;
    });
  });
  const { page } = opened;
  assert.equal(await page.locator('#activation').isVisible(), true);
  assert.equal(await page.locator('#forward-start').isDisabled(), true);
  assert.equal(await page.locator('#forward-confirm').isDisabled(), true);
  assert.deepEqual(
    await page.locator('#activation .step').evaluateAll(steps => steps.map(step => step.hidden)),
    [false, false, false, true]
  );
  await page.waitForFunction(() => !document.getElementById('forward-confirm').disabled, { timeout: 8000 });
  assert.ok(getCount >= 2, `expected status polling, got ${getCount} GET request(s)`);
  assert.equal(navigations, 1, 'status polling should not reload the page');
  await closeOpened(opened);
});

test('suspended customer sees neutral recovery guidance instead of misleading activation controls', async () => {
  const opened = await openAccount(fixture({
    state: 'SUSPENDED', billing: { status: 'canceled', plan: 'standard' }, number: '+13185550123',
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
    activation: { test_passed_at: 't', forwarding_verified_at: 'f', activated_at: 'a' }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#state').textContent(), 'NEEDS ATTENTION — Service is suspended');
  assert.equal(await page.locator('#activation').isVisible(), false);
  assert.equal(await page.locator('#next-heading').textContent(), 'Service is suspended');
  assert.equal(await page.locator('#next-copy').textContent(), 'Open billing to review recovery options.');
  assert.doesNotMatch(await page.locator('#next-copy').textContent(), /canceled|not answering calls/);
  assert.equal(await page.locator('#next-link').textContent(), 'Manage billing');
  assert.equal(await page.locator('#next-link').getAttribute('href'), '#billing-tools');
  await closeOpened(opened);
});

test('past-due customer sees neutral payment recovery guidance without unsupported service claims', async () => {
  const opened = await openAccount(fixture({
    state: 'PAST_DUE', billing: { status: 'past_due', plan: 'standard' }, number: '+13185550123',
    setup: { data: { business_name: 'Bayou Plumbing' }, completed: true },
    activation: { test_passed_at: 't', forwarding_verified_at: 'f', activated_at: 'a' }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#state').textContent(), 'NEEDS ATTENTION — Payment is past due');
  assert.equal(await page.locator('#activation').isVisible(), false);
  assert.equal(await page.locator('#next-heading').textContent(), 'Payment needs attention');
  assert.equal(await page.locator('#next-copy').textContent(), 'Open billing to review and update payment.');
  assert.doesNotMatch(await page.locator('#next-copy').textContent(), /still active|receptionist is active/);
  assert.equal(await page.locator('#next-link').textContent(), 'Manage billing');
  assert.equal(await page.locator('#next-link').getAttribute('href'), '#billing-tools');
  await closeOpened(opened);
});

test('empty Lead Board explains what will appear there', async () => {
  const opened = await openAccount(fixture({
    state: 'PAYMENT_VERIFIED', billing: { status: 'card_on_file', plan: 'founding' }
  }));
  const text = await opened.page.locator('#lead-list').innerText();
  assert.match(text, /Your captured leads will appear here\./);
  assert.match(text, /caller details, service requests, and follow-up information/);
  assert.doesNotMatch(text, /^No leads yet\.$/);
  await closeOpened(opened);
});


test('signup confirmation names the sent-to email, resend uses it, and change-email recovers', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  const posts = [];
  await page.route('**/.netlify/functions/auth', route => {
    if (route.request().method() === 'GET') {
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ signed_in: false }) });
      return;
    }
    posts.push(JSON.parse(route.request().postData() || '{}'));
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true }) });
  });
  await page.goto(`${base}/signup.html`, { waitUntil: 'domcontentloaded' });
  await page.fill('#email', 'owner@example.com');
  await page.locator('#signup-submit').click();
  await page.waitForFunction(() => !document.getElementById('sent').hidden);
  assert.equal(await page.locator('#sent-email').textContent(), 'owner@example.com');
  assert.equal(await page.locator('#signup-form fieldset').isVisible(), false);
  await page.locator('#resend').click();
  await page.waitForFunction(() => document.getElementById('resend').textContent === 'Link requested');
  assert.deepEqual(posts.map(post => post.email), ['owner@example.com', 'owner@example.com']);
  await page.locator('#change-email').click();
  assert.equal(await page.locator('#signup-form fieldset').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'email');
  await context.close();
});

test('signup send failure leaves the form editable with a clear error', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('**/.netlify/functions/auth', route => route.fulfill({
    contentType: 'application/json',
    status: route.request().method() === 'POST' ? 500 : 200,
    body: JSON.stringify(route.request().method() === 'GET' ? { signed_in: false } : { error: 'failed' })
  }));
  await page.goto(`${base}/signup.html`, { waitUntil: 'domcontentloaded' });
  await page.fill('#email', 'owner@example.com');
  await page.locator('#signup-submit').click();
  await page.waitForFunction(() => document.getElementById('form-error').classList.contains('show'));
  assert.equal(await page.locator('#form-error').textContent(), 'We could not send the link. Please try again.');
  assert.equal(await page.locator('#signup-submit').isEnabled(), true);
  assert.equal(await page.inputValue('#email'), 'owner@example.com');
  await context.close();
});

test('signed-in returning customer is routed from signup back to the account', async () => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.route('**/.netlify/functions/auth', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify({ signed_in: true })
  }));
  await page.route('**/.netlify/functions/account', route => route.fulfill({
    contentType: 'application/json', body: JSON.stringify(fixture())
  }));
  await page.goto(`${base}/signup.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForURL('**/account.html');
  assert.equal(new URL(page.url()).pathname, '/account.html');
  await context.close();
});

test('keyboard navigation reaches checkout controls with visible focus', async () => {
  const opened = await openAccount(fixture(), { width: 390, height: 844 });
  const { page } = opened;
  const stops = [];
  for (let index = 0; index < 4; index++) {
    await page.keyboard.press('Tab');
    stops.push(await page.evaluate(() => ({
      tag: document.activeElement.tagName,
      text: (document.activeElement.textContent || '').trim(),
      outline: getComputedStyle(document.activeElement).outlineWidth
    })));
  }
  assert.deepEqual(stops.map(stop => stop.tag), ['A', 'BUTTON', 'INPUT', 'BUTTON']);
  assert.ok(stops.every(stop => stop.outline !== '0px'), JSON.stringify(stops));
  assert.equal(stops[3].text, 'Continue securely');
  await closeOpened(opened);
});

test('account page passes automated accessibility checks', async () => {
  const opened = await openAccount(fixture(), { width: 390, height: 844 });
  const results = await new AxeBuilder({ page: opened.page }).analyze();
  assert.deepEqual(results.violations.map(violation => violation.id), []);
  await closeOpened(opened);
});

test('account page remains usable without horizontal overflow at required viewport widths', async () => {
  for (const width of [320, 360, 375, 390, 768, 1440]) {
    const opened = await openAccount(fixture(), { width, height: 844 });
    const { page } = opened;
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      checkoutButtonVisible: !!document.getElementById('checkout-button').offsetParent,
      termsBoxVisible: !!document.getElementById('terms-check').offsetParent,
      statusVisible: !!document.getElementById('status').offsetParent
    }));
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${width}px overflowed: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.checkoutButtonVisible, true, `${width}px checkout button hidden`);
    assert.equal(metrics.termsBoxVisible, true, `${width}px terms checkbox hidden`);
    assert.equal(metrics.statusVisible, true, `${width}px status hidden`);
    await closeOpened(opened);
  }
});

test('provider forwarding instructions use the receptionist number and fit at 320px', async () => {
  const opened = await openAccount(fixture({
    state: 'ACTIVATION_READY',
    blockers: [],
    setup: { completed: true },
    number: '+15555550123',
    activation: { test_passed_at: '2026-12-27T00:00:00.000Z' }
  }), { width: 320, height: 844 });
  const { page } = opened;
  const guides = page.locator('#forwarding-guides');
  assert.equal(await guides.isVisible(), true);
  const instructions = await guides.textContent();
  for (const provider of ['AT&T Phone / Phone Advanced', 'Verizon Wireless', 'T-Mobile', 'RingCentral call queues', 'Grasshopper extensions', 'Vonage Enterprise']) {
    assert.ok(instructions.includes(provider), `${provider} instructions missing`);
  }
  assert.ok(instructions.includes('**61*15555550123#'), 'T-Mobile no-reply code does not match its official format');
  assert.ok(instructions.includes('**67*15555550123#'), 'T-Mobile busy code does not match its official format');
  assert.doesNotMatch(instructions, /Google Voice|Ooma/);
  const numbers = await page.locator('[data-forward-number]').allTextContents();
  assert.ok(numbers.length > 0);
  assert.ok(numbers.every(number => number === '5555550123'), JSON.stringify(numbers));
  await guides.locator('summary').first().click();
  await guides.locator('details').evaluateAll(details => details.forEach(detail => { detail.open = true; }));
  const metrics = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth
  }));
  assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `320px overflowed: ${JSON.stringify(metrics)}`);
  await closeOpened(opened);
});

test('signup and setup remain usable without horizontal overflow at required viewport widths', async () => {
  for (const width of [320, 360, 375, 390, 768, 1440]) {
    for (const pageName of ['signup.html', 'setup.html']) {
      const context = await browser.newContext({ viewport: { width, height: 844 } });
      const page = await context.newPage();
      await page.route('**/.netlify/functions/auth', route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify({ signed_in: false })
      }));
      await page.route('**/.netlify/functions/account', route => route.fulfill({
        contentType: 'application/json', body: JSON.stringify(route.request().method() === 'GET' ? fixture() : { ok: true })
      }));
      const response = await page.goto(`${base}/${pageName}`, { waitUntil: 'domcontentloaded' });
      assert.equal(response.status(), 200);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
        primaryButtons: [...document.querySelectorAll('button[type="submit"]')].map(button => !!button.offsetParent)
      }));
      assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${pageName} ${width}px overflowed: ${JSON.stringify(metrics)}`);
      assert.ok(metrics.primaryButtons.length > 0 && metrics.primaryButtons.every(Boolean), `${pageName} ${width}px submit hidden`);
      await context.close();
    }
  }
});
