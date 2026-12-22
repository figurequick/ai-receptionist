#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '..');
const cli = process.argv.slice(2);
const urlArg = cli.find(arg => arg.startsWith('--url='));
const externalBase = urlArg ? urlArg.slice('--url='.length).replace(/\/+$/, '') : '';
const requireRedesign = cli.includes('--require-redesign');
const serverPort = 4173;
let serverProcess;

function pass(name) {
  console.log(`  ✓ ${name}`);
}

async function waitForServer(url, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch (error) {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error(`Local test server did not become ready: ${url}`);
}

async function startLocalServer() {
  serverProcess = spawn('python3', ['-m', 'http.server', String(serverPort), '--directory', 'site'], {
    cwd: root,
    stdio: 'ignore'
  });
  await waitForServer(`http://127.0.0.1:${serverPort}/`);
}

function assertMessages(messages) {
  const expected = [
    'Unanswered call · 2:47 PM',
    'Thanks for calling Acadiana Plumbing & HVAC. How can we help you today?',
    "My AC went out. It's blowing hot air.",
    "Got it. What's your name and the address?",
    'Mike Daigle, 412 Oak Street. Today please.',
    'Flagged as urgent. The team will call you back right away.',
    'Job booked. Emergency · Mike Daigle · 412 Oak St'
  ];
  assert.deepEqual(messages.map(text => text.trim().replace(/\s+/g, ' ')), expected);
}

async function verifyPage(browser, base) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });

  if (!externalBase) {
    const cspMatch = fs.readFileSync(path.join(root, 'site/_headers'), 'utf8')
      .match(/^\s*Content-Security-Policy:\s*(.+)$/m);
    assert.ok(cspMatch, 'site/_headers must define a CSP');
    await page.route(`${base}/`, async route => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'content-security-policy': cspMatch[1]
        }
      });
    });
  }

  const response = await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  assert.equal(response.status(), 200);
  if (requireRedesign) {
    assert.equal(
      await page.title(),
      'Trade Toolsmith – Never Miss Another Plumbing or HVAC Call',
      'deployed page is not the approved redesign'
    );
  }
  pass('homepage returns 200 and approved page identity is correct when required');

  await page.locator('#hero').waitFor({ state: 'visible' });
  const assets = await page.evaluate(() => ({
    tailwind: typeof window.tailwind !== 'undefined',
    font: getComputedStyle(document.body).fontFamily,
    icons: document.querySelectorAll('svg.svg-inline--fa').length,
    imagesLoaded: [...document.images].every(image => image.complete && image.naturalWidth > 0),
    grid: getComputedStyle(document.querySelector('#hero > div')).display
  }));
  assert.equal(assets.tailwind, true);
  assert.match(assets.font, /Inter/);
  assert.ok(assets.icons >= 40);
  assert.equal(assets.imagesLoaded, true);
  assert.equal(assets.grid, 'grid');
  pass('Tailwind, Inter, icons, images, and approved hero layout load');

  assertMessages(await page.locator('#chat > div').allTextContents());
  assert.equal(await page.locator('#chat > div').count(), 7);
  assert.equal(await page.locator('#hero-demo a', { hasText: 'Try it live' }).getAttribute('href'), 'tel:3185158267');
  pass('live-demo reenactment and telephone handoff are correct');

  const anchorFailures = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')]
    .map(link => link.getAttribute('href').slice(1))
    .filter(id => id && !document.getElementById(id)));
  assert.deepEqual(anchorFailures, []);
  const telHrefs = await page.locator('a[href^="tel:"]').evaluateAll(links => links.map(link => link.getAttribute('href')));
  assert.ok(telHrefs.includes('tel:3185158267'));
  assert.ok(telHrefs.includes('tel:8443351865'));
  pass('all in-page anchors and telephone links resolve');

  await page.locator('#job').evaluate(input => {
    input.value = '1000';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#calls').evaluate(input => {
    input.value = '6';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.locator('#close').evaluate(input => {
    input.value = '40';
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.equal(await page.locator('#lost').textContent(), '$10,392');
  assert.equal(await page.locator('#multiple').textContent(), "That's about 53x the cost of the system, every month.");
  pass('ROI calculator updates outputs from all three controls');

  assert.equal(await page.locator('#faq details').count(), 7);
  const faq = page.locator('#faq details').nth(1);
  await faq.locator('summary').click();
  assert.equal(await faq.getAttribute('open'), '');
  pass('FAQ native disclosure interaction works');

  const forms = page.locator('form[data-netlify="true"]');
  assert.equal(await forms.count(), 2);
  for (let index = 0; index < 2; index++) {
    const form = forms.nth(index);
    assert.equal(await form.getAttribute('name'), 'tool-request');
    assert.equal(await form.getAttribute('method'), 'POST');
    assert.equal(await form.getAttribute('action'), '/thanks.html');
    assert.equal(await form.locator('input[name="form-name"]').getAttribute('value'), 'tool-request');
    assert.equal(await form.locator('input[name="name"]').getAttribute('required'), '');
    assert.equal(await form.locator('input[name="phone"]').getAttribute('required'), '');
  }
  pass('both Netlify forms have approved fields and required validation');

  for (const formId of ['hero-form', 'final-form']) {
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    const form = page.locator(`#${formId}`);
    assert.equal(await form.evaluate(element => element.checkValidity()), false);
    await form.locator('input[name="name"]').fill('Release QA');
    await form.locator('input[name="phone"]').fill('+13185550123');
    assert.equal(await form.evaluate(element => element.checkValidity()), true);

    let submitted;
    await page.route('**/thanks.html', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      submitted = new URLSearchParams(route.request().postData() || '');
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Captured</title>' });
    });
    await Promise.all([
      page.waitForURL('**/thanks.html'),
      form.locator('button').click()
    ]);
    assert.ok(submitted, `${formId} did not submit`);
    assert.equal(submitted.get('form-name'), 'tool-request');
    assert.equal(submitted.get('name'), 'Release QA');
    assert.equal(submitted.get('phone'), '+13185550123');
    assert.equal(submitted.get('trade'), 'Plumbing / HVAC');
    assert.equal(submitted.get('intent'), 'Start right away');
    await page.unroute('**/thanks.html');
  }
  pass('both forms enforce validation and generate the complete intercepted Netlify payload');

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const desktopWidth = await page.locator('body').evaluate(element => ({
    content: element.scrollWidth,
    viewport: element.clientWidth
  }));
  assert.ok(desktopWidth.content <= desktopWidth.viewport);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('#chat').scrollIntoViewIfNeeded();
  const mobileWidth = await page.locator('body').evaluate(element => ({
    content: element.scrollWidth,
    viewport: element.clientWidth
  }));
  assert.ok(mobileWidth.content <= mobileWidth.viewport);
  assert.equal(await page.locator('#chat').isVisible(), true);
  assert.equal(await page.locator('#mobile-cta').isVisible(), true);
  pass('desktop and mobile layouts render without horizontal overflow');

  assert.deepEqual(errors, [], `browser errors: ${errors.join('\n')}`);
  pass('browser runtime and CSP produce no console errors');
  await page.close();
}

async function verifyRemoteServices(base) {
  if (!externalBase) return;
  const checks = [
    ['/privacy.html', response => response.status === 200],
    ['/terms.html', response => response.status === 200],
    ['/thanks.html', response => response.status === 200],
    ['/.netlify/functions/health', response => response.status === 200],
    ['/.netlify/functions/monitor', response => response.status === 200],
    ['/.netlify/functions/board?client=demo-ridgeline&token=demo-board-qa-2026', response => response.status === 200]
  ];
  for (const [pathname, validate] of checks) {
    const response = await fetch(`${base}${pathname}`);
    assert.ok(validate(response), `${pathname} failed with ${response.status}`);
  }
  const board = await (await fetch(`${base}/.netlify/functions/board?client=demo-ridgeline&token=demo-board-qa-2026`)).json();
  assert.equal(board.business, 'Acadiana Plumbing & HVAC');
  assert.ok(Array.isArray(board.leads) && board.leads.length > 0);
  const monitor = await (await fetch(`${base}/.netlify/functions/monitor`)).text();
  assert.match(monitor, /ALL SYSTEMS NOMINAL|WARNING — issues detected/);
  pass('deployed routes, health, monitor, and live demo board respond correctly');
}

async function main() {
  if (requireRedesign && !externalBase) {
    throw new Error('PREVIEW_URL is required; export it before running the preview certification');
  }
  if (!externalBase) await startLocalServer();
  const base = externalBase || `http://127.0.0.1:${serverPort}`;
  const browser = await chromium.launch({ headless: true });
  try {
    console.log(`\nHomepage redesign certification: ${base}\n`);
    await verifyPage(browser, base);
    await verifyRemoteServices(base);
    console.log('\nHomepage redesign certification passed.\n');
  } finally {
    await browser.close();
  }
}

main().catch(error => {
  console.error(`\nCertification failed:\n${error.stack || error}\n`);
  process.exitCode = 1;
}).finally(() => {
  if (serverProcess) serverProcess.kill('SIGTERM');
});
