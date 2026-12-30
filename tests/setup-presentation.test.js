const assert = require('node:assert/strict');
const test = require('node:test');
const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

const root = path.resolve(__dirname, '..');
const port = 4191;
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
      if ((await fetch(`${base}/setup.html`)).ok) return;
    } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('static test server did not start');
}

function fixture(overrides = {}) {
  const value = {
    email: 'owner@example.com',
    state: 'PAYMENT_VERIFIED',
    blockers: [],
    terms: { version: '2026-12-23', accepted: true },
    offer: { founding_remaining: 3, offers: {} },
    billing: { plan: 'founding', status: 'card_on_file' },
    setup: { data: {}, completed: false, missing: [] },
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

async function openSetup(data = fixture(), options = {}) {
  const context = await browser.newContext({ viewport: options.viewport || { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  const posts = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource:')) errors.push(message.text());
  });
  await page.route('**/.netlify/functions/account', async route => {
    const request = route.request();
    if (request.method() === 'GET') {
      if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(typeof data === 'function' ? data() : data) });
      return;
    }
    const body = JSON.parse(request.postData() || '{}');
    posts.push(body);
    if (options.post) {
      const result = await options.post(body, posts.length);
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(result.body || { ok: true }), status: result.status || 200 });
      return;
    }
    route.fulfill({ contentType: 'application/json', body: JSON.stringify({ ok: true, missing: [] }) });
  });
  const response = await page.goto(`${base}/setup.html`, { waitUntil: 'domcontentloaded' });
  assert.equal(response.status(), 200);
  if (!options.skipLoadWait) {
    await page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  }
  return { context, page, errors, posts };
}

// Wizard steps hide later fields; set them the way typing would (input event
// included) when a test only cares about save/error behavior.
async function setField(page, selector, value) {
  await page.evaluate(([sel, val]) => {
    const el = document.querySelector(sel);
    el.value = val;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
  }, [selector, value]);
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

test('verified saved setup data and account email prefill editable empty fields', async () => {
  const opened = await openSetup(fixture({
    setup: { data: {
      business_name: 'Bayou Plumbing', industry: 'plumbing', city: 'Monroe', owner_first_name: 'Sam',
      owner_email: 'alerts@example.com', owner_phone: '+13185550101', business_phone: '+13185550102',
      transfer_number: '+13185550103'
    }, completed: false }
  }));
  const { page } = opened;
  assert.equal(await page.inputValue('#business_name'), 'Bayou Plumbing');
  assert.equal(await page.inputValue('#industry'), 'plumbing');
  assert.equal(await page.inputValue('#city'), 'Monroe');
  assert.equal(await page.inputValue('#owner_first_name'), 'Sam');
  assert.equal(await page.inputValue('#owner_email'), 'alerts@example.com');
  assert.equal(await page.inputValue('#owner_phone'), '(318) 555-0101');
  assert.equal(await page.inputValue('#business_phone'), '(318) 555-0102');
  assert.equal(await page.inputValue('#transfer_number'), '(318) 555-0103');
  await closeOpened(opened);
});

test('verified account email prefills only when no saved owner email exists', async () => {
  const opened = await openSetup(fixture());
  assert.equal(await opened.page.inputValue('#owner_email'), 'owner@example.com');
  assert.equal(await opened.page.inputValue('#business_name'), '');
  assert.equal(await opened.page.locator('#business_name').evaluate(input => input.disabled), false);
  await closeOpened(opened);

  const blankOpened = await openSetup(fixture({ setup: { data: { owner_email: '' }, completed: false } }));
  assert.equal(await blankOpened.page.inputValue('#owner_email'), 'owner@example.com');
  await closeOpened(blankOpened);
});

test('unverified browser data does not supply the business name or override a saved draft', async () => {
  const emptyOpened = await openSetup(fixture());
  await emptyOpened.page.evaluate(() => sessionStorage.setItem('tt_business', 'Fallback Plumbing'));
  await emptyOpened.page.reload({ waitUntil: 'domcontentloaded' });
  await emptyOpened.page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  assert.equal(await emptyOpened.page.inputValue('#business_name'), '');
  await closeOpened(emptyOpened);

  const opened = await openSetup(fixture({
    setup: { data: { business_name: 'Saved Plumbing', owner_email: 'saved@example.com' }, completed: false }
  }));
  await opened.page.evaluate(() => sessionStorage.setItem('tt_business', 'Fallback Plumbing'));
  await opened.page.reload({ waitUntil: 'domcontentloaded' });
  await opened.page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  assert.equal(await opened.page.inputValue('#business_name'), 'Saved Plumbing');
  assert.equal(await opened.page.inputValue('#owner_email'), 'saved@example.com');
  await closeOpened(opened);
});

test('customer edits made before account data finishes loading are never overwritten', async () => {
  const opened = await openSetup(fixture({
    setup: { data: { business_name: 'Saved Plumbing', owner_email: 'saved@example.com', city: 'Monroe' }, completed: false }
  }), { delay: 400, skipLoadWait: true });
  const { page, posts } = opened;
  await page.fill('#business_name', 'Customer Typed LLC');
  await setField(page, '#owner_email', 'typed@example.com');
  await page.selectOption('#industry', 'hvac');
  await page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  assert.equal(await page.inputValue('#business_name'), 'Customer Typed LLC');
  assert.equal(await page.inputValue('#owner_email'), 'typed@example.com');
  assert.equal(await page.inputValue('#industry'), 'hvac');
  for (let attempt = 0; attempt < 20 && !posts.some(post => post.action === 'save_setup'); attempt++) {
    await page.waitForTimeout(100);
  }
  const save = posts.find(post => post.action === 'save_setup');
  assert.ok(save, 'edited setup was not autosaved after account data loaded');
  assert.equal(save.data.business_name, 'Customer Typed LLC');
  assert.equal(save.data.owner_email, 'typed@example.com');
  assert.equal(save.data.industry, 'hvac');
  assert.equal(save.data.city, 'Monroe');
  await closeOpened(opened);
});

test('service details fields exist for website fill and the trade selector offers every marketed trade', async () => {
  const opened = await openSetup(fixture());
  const { page } = opened;
  for (const id of ['services', 'service_area', 'business_hours', 'faqs', 'website', 'booking_link']) {
    assert.equal(await page.locator(`#${id}`).count(), 1, `#${id} should exist`);
  }
  const industries = await page.locator('#industry option').evaluateAll(options =>
    options.map(option => option.value).filter(Boolean));
  assert.deepEqual(industries, require('../netlify/lib/setup').INDUSTRIES);
  await closeOpened(opened);
});

test('emergency guidance keeps the approved safety copy', async () => {
  const opened = await openSetup(fixture());
  const text = await opened.page.locator('#setup-form').evaluate(el => el.textContent);
  assert.match(text, /Enter a different number that someone can answer for urgent calls\. Do not use the same number being forwarded\./);
  assert.equal(await opened.page.locator('#transfer_number').evaluate(input => input.required), true);
  await closeOpened(opened);
});

test('autosave preserves partial setup across reload using the existing payload contract', async () => {
  let saved = {};
  const opened = await openSetup(() => fixture({
    setup: { data: saved, completed: false, missing: [] }
  }), {
    post(body) {
      if (body.action === 'save_setup') saved = { ...saved, ...body.data };
      return { body: { ok: true, missing: [] } };
    }
  });
  const { page, posts } = opened;
  await page.fill('#business_name', 'Partial Plumbing');
  await page.fill('#owner_first_name', 'Pat');
  await page.locator('#owner_first_name').press('Tab');
  await page.waitForTimeout(800);
  assert.equal(await page.locator('#save').count(), 0);
  assert.match(await page.locator('#save-status').innerText(), /✓ Saved/);
  await page.fill('#city', 'Monroe');
  await page.locator('#city').press('Tab');
  for (let attempt = 0; attempt < 30 && posts.length < 1; attempt++) await page.waitForTimeout(100);
  assert.equal(posts[0].action, 'save_setup');
  for (const name of ['business_name', 'industry', 'city', 'owner_first_name', 'owner_email', 'owner_phone', 'business_phone', 'area_code', 'transfer_number', 'timezone', 'emergency_instructions']) {
    assert.ok(Object.hasOwn(posts[0].data, name), `${name} missing from payload`);
  }
  assert.equal(saved.business_name, 'Partial Plumbing');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  assert.equal(await page.inputValue('#business_name'), 'Partial Plumbing');
  assert.equal(await page.inputValue('#owner_first_name'), 'Pat');
  await closeOpened(opened);
});

test('existing optional setup values load into the form and survive autosaves', async () => {
  const setupData = {
    business_name: 'Saved Plumbing', industry: 'plumbing', city: 'Monroe',
    owner_first_name: 'Sam', owner_email: 'owner@example.com', owner_phone: '+13185550101',
    business_phone: '+13185550102', area_code: '318', transfer_number: '+13185550103',
    services: 'Drain cleaning and leak repair', service_area: 'Ouachita Parish',
    business_hours: 'Mon-Fri 8-5', timezone: 'America/Chicago',
    emergency_instructions: 'Transfer urgent no-heat and flooding calls.',
    faqs: 'Do you offer maintenance?'
  };
  const opened = await openSetup(fixture({
    setup: { data: setupData, completed: false, missing: [] }
  }));
  const { page, posts } = opened;
  assert.equal(await page.inputValue('#business_name'), setupData.business_name);
  assert.equal(await page.inputValue('#city'), setupData.city);
  await page.fill('#city', 'West Monroe');
  await page.locator('#city').press('Tab');
  for (let attempt = 0; attempt < 30 && !posts.some(post => post.action === 'save_setup'); attempt++) {
    await page.waitForTimeout(100);
  }
  const save = posts.find(post => post.action === 'save_setup');
  assert.ok(save, 'existing customer city edit was not autosaved');
  assert.equal(save.data.city, 'West Monroe');
  for (const name of ['services', 'service_area', 'business_hours', 'faqs']) {
    assert.equal(save.data[name], setupData[name], `${name} should be preserved by the form`);
  }
  await closeOpened(opened);
});

test('delayed autosave responses cannot overwrite newer customer edits', async () => {
  let saved = {
    business_name: 'Original Plumbing', owner_email: 'owner@example.com', city: 'Monroe'
  };
  let releaseFirstSave;
  const opened = await openSetup(() => fixture({
    setup: { data: saved, completed: false, missing: [] }
  }), {
    async post(body, count) {
      if (body.action !== 'save_setup') return { body: { ok: true, missing: [] } };
      if (count === 1) await new Promise(resolve => { releaseFirstSave = resolve; });
      saved = { ...saved, ...body.data };
      return { body: { ok: true, missing: [] } };
    }
  });
  const { page, posts } = opened;
  await page.fill('#business_name', 'First Typed Plumbing');
  await page.locator('#business_name').press('Tab');
  for (let attempt = 0; attempt < 20 && posts.length < 1; attempt++) await page.waitForTimeout(100);
  assert.equal(posts.length, 1, 'first autosave did not start');

  await page.fill('#business_name', 'Newest Typed Plumbing');
  await page.locator('#business_name').press('Tab');
  await page.waitForTimeout(800);
  assert.equal(posts.length, 1, 'newer autosave overlapped the delayed save');
  releaseFirstSave();
  for (let attempt = 0; attempt < 20 && posts.length < 2; attempt++) await page.waitForTimeout(100);
  assert.equal(posts.length, 2, 'queued newer autosave did not start after the delayed save finished');
  for (let attempt = 0; attempt < 20 && saved.business_name !== 'Newest Typed Plumbing'; attempt++) await page.waitForTimeout(100);
  assert.equal(saved.business_name, 'Newest Typed Plumbing', 'newer save did not persist last');
  await page.waitForTimeout(100);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => document.querySelector('#owner_email').value !== '');
  assert.equal(await page.inputValue('#business_name'), 'Newest Typed Plumbing');
  await closeOpened(opened);
});

test('complete setup submission succeeds through the existing lead-board path', async () => {
  const setupData = {
    business_name: 'Bayou Plumbing', industry: 'plumbing', city: 'Monroe', owner_first_name: 'Sam',
    owner_email: 'owner@example.com', owner_phone: '+13185550101', business_phone: '+13185550102',
    area_code: '318', transfer_number: '+13185550103', services: 'Drain cleaning and leak repair',
    service_area: 'Monroe and West Monroe', business_hours: 'Mon-Fri 8-5; after hours urgent calls transfer',
    timezone: 'America/Chicago', emergency_instructions: 'Transfer urgent no-heat and flooding calls.',
    faqs: ''
  };
  const opened = await openSetup(fixture({
    setup: { data: setupData, completed: false, missing: [] }
  }));
  const { page, posts } = opened;
  await page.locator('#wizard-next').click();
  await page.locator('#wizard-next').click();
  await page.locator('#complete').click();
  await page.waitForURL('**/account.html?setup=complete');
  assert.deepEqual(posts.map(post => post.action), ['submit_setup']);
  assert.equal(posts[0].data.transfer_number, '(318) 555-0103'); // display format; server normalizes to +1
  await closeOpened(opened);
});

test('background autosave errors are shown without moving customer focus', async () => {
  const opened = await openSetup(fixture(), {
    post(body) {
      if (body.action === 'save_setup') {
        return { status: 400, body: { error: 'invalid', fields: { owner_email: 'Please check this field.' } } };
      }
      return { body: { ok: true, missing: [] } };
    }
  });
  const { page } = opened;
  await page.fill('#business_name', 'Focus Preserve Plumbing');
  await page.locator('#business_name').press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'industry');
  await page.waitForFunction(() => document.getElementById('setup-error').classList.contains('show'));
  assert.equal(await page.locator('#setup-error').textContent(), 'Check: Email for lead alerts.');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'industry');
  assert.equal(await page.inputValue('#business_name'), 'Focus Preserve Plumbing');
  await closeOpened(opened);
});

test('autosave errors are shown without moving focus', async () => {
  const opened = await openSetup(fixture(), {
    post(body) {
      if (body.action === 'save_setup') {
        return { status: 400, body: { error: 'invalid', fields: { owner_email: 'Please check this field.' } } };
      }
      return { body: { ok: true, missing: [] } };
    }
  });
  const { page } = opened;
  await page.fill('#business_name', 'Error Plumbing');
  await page.locator('#business_name').press('Tab');
  await page.waitForFunction(() => document.getElementById('setup-error').classList.contains('show'));
  assert.equal(await page.locator('#setup-error').textContent(), 'Check: Email for lead alerts.');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'industry');
  await closeOpened(opened);
});

test('missing and invalid field errors use customer-readable labels and focus the first field', async () => {
  const missingOpened = await openSetup(fixture(), {
    post() {
      return { status: 400, body: { error: 'missing', missing: ['owner_first_name', 'transfer_number'] } };
    }
  });
  await missingOpened.page.evaluate(() => document.getElementById('complete').click());
  await missingOpened.page.waitForFunction(() => document.getElementById('setup-error').classList.contains('show'));
  assert.equal(await missingOpened.page.locator('#setup-error').textContent(), 'Complete: Your first name, Emergency transfer number.');
  assert.equal(await missingOpened.page.evaluate(() => document.activeElement.id), 'owner_first_name');
  await closeOpened(missingOpened);

  const invalidOpened = await openSetup(fixture(), {
    post() {
      return { status: 400, body: { error: 'invalid', fields: { owner_email: 'Please check this field.' } } };
    }
  });
  await invalidOpened.page.fill('#business_name', 'Still Saved Plumbing');
  await invalidOpened.page.evaluate(() => document.getElementById('complete').click());
  await invalidOpened.page.waitForFunction(() => document.getElementById('setup-error').classList.contains('show'));
  assert.equal(await invalidOpened.page.locator('#setup-error').textContent(), 'Check: Email for lead alerts.');
  assert.equal(await invalidOpened.page.evaluate(() => document.activeElement.id), 'owner_email');
  assert.equal(await invalidOpened.page.inputValue('#business_name'), 'Still Saved Plumbing');
  await closeOpened(invalidOpened);
});

test('required fields, autocomplete attributes, and notification editability remain intact', async () => {
  const opened = await openSetup(fixture());
  const { page } = opened;
  const required = await page.evaluate(() => [...document.querySelectorAll('#setup-form [required]')].map(field => field.name || field.value));
  for (const name of ['business_name', 'industry', 'city', 'owner_first_name', 'owner_email', 'owner_phone', 'business_phone', 'area_code', 'transfer_number', 'timezone', 'emergency_instructions']) {
    assert.ok(required.includes(name), `${name} no longer required`);
  }
  assert.equal(await page.locator('#business_name').getAttribute('autocomplete'), 'organization');
  assert.equal(await page.locator('#city').getAttribute('autocomplete'), 'address-level2');
  assert.equal(await page.locator('#owner_first_name').getAttribute('autocomplete'), 'given-name');
  assert.equal(await page.locator('#owner_email').getAttribute('autocomplete'), 'email');
  assert.equal(await page.locator('#owner_email').evaluate(input => input.readOnly || input.disabled), false);
  await closeOpened(opened);
});

test('text inputs use the existing full-size control styling at mobile width', async () => {
  const opened = await openSetup(fixture(), { viewport: { width: 320, height: 844 } });
  const heights = await opened.page.evaluate(() => Object.fromEntries(['business_name', 'city', 'owner_first_name', 'website'].map(id => [id, document.getElementById(id).getBoundingClientRect().height])));
  for (const [id, height] of Object.entries(heights)) assert.ok(height >= 48, `${id} height ${height}`);
  await closeOpened(opened);
});

test('setup page passes automated accessibility checks', async () => {
  const opened = await openSetup(fixture());
  const results = await new AxeBuilder({ page: opened.page }).analyze();
  assert.deepEqual(results.violations.map(violation => violation.id), []);
  await closeOpened(opened);
});

test('setup form remains usable without horizontal overflow at required viewport widths', async () => {
  for (const width of [320, 360, 375, 390, 768, 1440]) {
    const opened = await openSetup(fixture(), { viewport: { width, height: 844 } });
    const metrics = await opened.page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      saveVisible: !document.getElementById('save') && !!document.getElementById('save-status'),
      completeVisible: !!document.getElementById('wizard-next').offsetParent,
      firstInputVisible: !!document.getElementById('business_name').offsetParent,
      heights: Object.fromEntries(['business_name', 'city', 'owner_first_name', 'website'].map(id => [id, document.getElementById(id).getBoundingClientRect().height]))
    }));
    assert.ok(metrics.scrollWidth <= metrics.clientWidth + 1, `${width}px overflowed: ${JSON.stringify(metrics)}`);
    assert.equal(metrics.saveVisible, true, `${width}px saved status missing`);
    assert.equal(metrics.completeVisible, true, `${width}px continue hidden`);
    assert.equal(metrics.firstInputVisible, true, `${width}px first input hidden`);
    for (const [id, height] of Object.entries(metrics.heights)) assert.ok(height >= 48, `${width}px ${id} height ${height}`);
    await closeOpened(opened);
  }
});

test('static setup HTML does not invent hours, territory, services, or emergency policy', () => {
  const html = fs.readFileSync(path.join(root, 'site/setup.html'), 'utf8');
  assert.doesNotMatch(html, /24\/7/);
  // Knowledge fields exist but start empty: no invented shop facts.
  assert.equal((html.match(/<textarea id="services"[^>]*><\/textarea>/) || []).length, 1);
  assert.equal((html.match(/<input id="service_area"[^>]*>/) || []).length, 1);
  assert.equal((html.match(/<input id="business_hours"[^>]*>/) || []).length, 1);
  assert.equal((html.match(/<textarea id="emergency_instructions"[^>]*><\/textarea>/) || []).length, 1);
  assert.match(html, /\}, 650\);/);
});

if (process.env.SETUP_SCREENSHOT_DIR) {
  test('captures full-page existing-customer setup screenshots at the requested mobile widths', async () => {
    const setupData = {
      business_name: 'Bayou Plumbing Co.', industry: 'plumbing', city: 'Monroe',
      owner_first_name: 'Sam', owner_email: 'sam@example.test', owner_phone: '+13185550101',
      business_phone: '+13185550102', area_code: '318', transfer_number: '+13185550103',
      services: 'Drain cleaning and leak repair', service_area: 'Ouachita Parish',
      business_hours: 'Mon-Fri 8-5', timezone: 'America/Chicago',
      emergency_instructions: 'Transfer urgent calls to the owner.',
      faqs: 'Do you offer maintenance?'
    };
    for (const [width, name] of [[390, 'setup-390.png'], [320, 'setup-320.png']]) {
      const opened = await openSetup(fixture({
        setup: { data: setupData, completed: false, missing: [] }
      }), { viewport: { width, height: 844 } });
      await opened.page.screenshot({
        path: path.join(process.env.SETUP_SCREENSHOT_DIR, name),
        fullPage: true
      });
      await closeOpened(opened);
    }
  });
}

test('one primary launch path, other fill methods collapsed, prefilled phones formatted', async () => {
  const opened = await openSetup(fixture({
    setup: { data: {
      business_name: 'Bayou Plumbing', industry: 'plumbing', city: 'Monroe', owner_first_name: 'Sam',
      owner_email: 'alerts@example.com', owner_phone: '+13185550100', business_phone: '+13185550102',
      transfer_number: '+13185550103'
    }, completed: false }
  }));
  const { page } = opened;
  assert.equal(await page.locator('#quick-start-wrap').isVisible(), true);
  assert.equal(await page.locator('#other-fill-methods').evaluate(el => el.open), false);
  assert.equal(await page.locator('#places-lookup-wrap').isVisible(), false);
  assert.equal(await page.locator('#scrape-wrap').isVisible(), false);
  assert.equal(await page.inputValue('#quick-phone'), '(318) 555-0100');
  assert.equal(await page.inputValue('#owner_phone'), '(318) 555-0100');
  // Expanding the collapsed group still exposes both fill methods (no feature loss).
  await page.locator('#other-fill-methods > summary').click();
  assert.equal(await page.locator('#scrape-wrap').isVisible(), true);
  await closeOpened(opened);
});
