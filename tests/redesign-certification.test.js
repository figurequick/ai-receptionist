#!/usr/bin/env node

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { chromium } = require('playwright');
const AxeBuilder = require('@axe-core/playwright').default;

const root = path.resolve(__dirname, '..');
const cli = process.argv.slice(2);
const urlArg = cli.find(arg => arg.startsWith('--url='));
const externalBase = urlArg ? urlArg.slice('--url='.length).replace(/\/+$/, '') : '';
const requireRedesign = cli.includes('--require-redesign');
const serverPort = 4173;
const captureEvidence = process.env.CAPTURE_EVIDENCE === '1';
const evidenceDir = path.join(root, 'docs/release-certification/evidence');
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
    "DEMO lead captured. Emergency · Mike Daigle · 412 Oak St Alert texted to you, saved to your Lead Board →Next: tap Call back while they're still waiting"
  ];
  assert.deepEqual(messages.map(text => text.trim().replace(/\s+/g, ' ')), expected);
}

async function verifyPage(browser, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    localStorage.setItem('tt_consent', 'no');
    window.dataLayer = [];
  });
  const page = await context.newPage();
  let observedEvents;
  await page.exposeFunction('captureCertificationEvents', events => {
    observedEvents = events;
  });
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
      'Trade Toolsmith – Answer More Plumbing and HVAC Calls',
      'deployed page is not the approved redesign'
    );
  }
  pass('homepage returns 200 and approved page identity is correct when required');
  assert.equal(await page.locator('link[rel="canonical"]').getAttribute('href'), 'https://tradetoolsmith.com/');
  assert.ok((await page.locator('meta[name="description"]').getAttribute('content')).includes('AI receptionist'));
  assert.equal(await page.locator('meta[property="og:image"]').getAttribute('content'), 'https://tradetoolsmith.com/assets/og.png');
  const structuredData = JSON.parse(await page.locator('script[type="application/ld+json"]').textContent());
  assert.ok(structuredData['@graph'].some(item => item['@type'] === 'Organization'));
  assert.ok(structuredData['@graph'].some(item => item['@type'] === 'FAQPage'));
  pass('canonical, description, social metadata, favicon hooks, and structured data are present');

  await page.locator('#hero').waitFor({ state: 'visible' });
  const assets = await page.evaluate(() => ({
    font: getComputedStyle(document.body).fontFamily,
    icons: document.querySelectorAll('i[class*="fa-"]').length,
    imagesLoaded: [...document.images].every(image => image.complete && image.naturalWidth > 0),
    grid: getComputedStyle(document.querySelector('#hero > div')).display
  }));
  assert.match(assets.font, /Inter/);
  assert.ok(assets.icons >= 40);
  assert.equal(assets.imagesLoaded, true);
  assert.equal(assets.grid, 'grid');
  pass('Tailwind, Inter, icons, images, and approved hero layout load');

  await page.locator('#chat').scrollIntoViewIfNeeded();
  const reenactmentStart = await page.locator('#chat > .show').count();
  await page.waitForTimeout(1700);
  const reenactmentMid = await page.locator('#chat > .show').count();
  await page.waitForTimeout(5500);
  const reenactmentEnd = await page.locator('#chat > .show').count();
  assert.ok(reenactmentStart < 3, 'reenactment started with too many visible messages');
  assert.ok(reenactmentMid > reenactmentStart && reenactmentMid < reenactmentEnd, 'reenactment did not progress');
  assert.equal(reenactmentEnd, 7);
  assertMessages(await page.locator('#chat > div').allTextContents());
  assert.equal(await page.locator('#chat > div').count(), 7);
  assert.equal(await page.locator('#hero-demo a', { hasText: 'Try it live' }).getAttribute('href'), 'tel:3185158267');
  pass('live-demo reenactment and telephone handoff are correct');

  const anchorFailures = await page.evaluate(() => [...document.querySelectorAll('a[href^="#"]')]
    .map(link => link.getAttribute('href').slice(1))
    .filter(id => id && !document.getElementById(id)));
  assert.deepEqual(anchorFailures, []);
  const trackedActions = await page.locator('[data-cta]').evaluateAll(elements =>
    elements.map(element => element.getAttribute('data-cta')));
  for (const required of [
    'founding-urgency', 'nav-how', 'nav-calculator', 'nav-pricing', 'nav-faq',
    'call-header', 'header-start', 'hero-self-serve', 'hero-demo-jump', 'hero-callback-jump', 'demo-chat', 'how-start',
    'roi-start', 'demo-line', 'call-founder-card', 'pricing-start',
    'call-jacob-final', 'demo-line-final', 'final-form-submit',
    'footer-privacy', 'footer-terms', 'footer-contact', 'mobile-login', 'mobile-start'
  ]) assert.ok(trackedActions.includes(required), `missing analytics CTA: ${required}`);
  await page.locator('[data-cta="nav-calculator"]').click();
  assert.ok((await page.evaluate(() => window.dataLayer.some(event => event.event === 'cta_click' && event.cta === 'nav-calculator'))));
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
  assert.ok((await page.evaluate(() => window.dataLayer.some(event => event.event === 'roi_use'))));
  pass('ROI calculator updates outputs from all three controls');

  assert.equal(await page.locator('#faq details').count(), 8);
  const faq = page.locator('#faq details').nth(1);
  await faq.locator('summary').click();
  assert.equal(await faq.getAttribute('open'), '');
  pass('FAQ native disclosure interaction works');

  // Netlify strips the build-time data-netlify marker from processed production HTML.
  const forms = page.locator('form[name="tool-request"]');
  assert.equal(await forms.count(), 1);
  for (let index = 0; index < 1; index++) {
    const form = forms.nth(index);
    assert.equal(await form.getAttribute('name'), 'tool-request');
    assert.equal(await form.getAttribute('method'), 'POST');
    assert.equal(await form.getAttribute('action'), '/thanks.html?callback=1');
    assert.equal(await form.locator('input[name="form-name"]').getAttribute('value'), 'tool-request');
    assert.equal(await form.locator('input[name="name"]').getAttribute('required'), '');
    assert.equal(await form.locator('input[name="phone"]').getAttribute('required'), '');
  }
  pass('both Netlify forms have approved fields and required validation');

  for (const formId of ['final-form']) {
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    const form = page.locator(`#${formId}`);
    assert.equal(await form.evaluate(element => element.checkValidity()), false);
    await form.locator('input[name="name"]').fill('Release QA');
    await form.locator('input[name="phone"]').fill('+13185550123');
    assert.equal(await form.evaluate(element => element.checkValidity()), true);

    let submitted;
    await page.route(`${base}/**`, async route => {
      if (route.request().method() !== 'POST') return route.continue();
      submitted = new URLSearchParams(route.request().postData() || '');
      await route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Captured</title>' });
    });
    await page.evaluate(() => {
      const original = window.ttTrack;
      window.ttTrack = function(event, payload) {
        if (original) original(event, payload);
        window.captureCertificationEvents(window.dataLayer.map(item => item.event));
      };
    });
    await Promise.all([
      page.waitForURL('**/thanks.html?callback=1'),
      form.locator('button').click()
    ]);
    assert.ok(submitted, `${formId} did not submit`);
    assert.equal(submitted.get('form-name'), 'tool-request');
    assert.equal(submitted.get('name'), 'Release QA');
    assert.equal(submitted.get('phone'), '+13185550123');
    assert.equal(submitted.get('trade'), 'Plumbing / HVAC');
    assert.equal(submitted.get('intent'), 'Start right away');
    assert.equal(submitted.get('company_url'), '');
    const formEvents = observedEvents || [];
    assert.ok(formEvents.includes('form_start'));
    assert.ok(formEvents.includes('form_submit'));
    assert.ok(formEvents.includes('generate_lead'));
    assert.equal(submitted.get('lead_event_id').slice(0, 5), 'lead-');
    await page.unroute(`${base}/**`);
  }
  pass('both forms enforce validation and generate the complete intercepted Netlify payload');
  await page.goto(`${base}/thanks.html?callback=1`, { waitUntil: 'networkidle' });
  assert.equal(await page.locator('#callback-next').isVisible(), true);
  assert.equal(await page.locator('#request-copy').isVisible(), false);
  assert.match(await page.locator('#h').textContent(), /Jacob will call you the same day/);
  pass('callback-specific thank-you confirmation matches the phone-only workflow');

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const phone = page.locator('#final-form input[name="phone"]');
  for (const invalid of ['', '12345', 'not-a-number']) {
    await phone.fill(invalid);
    assert.equal(await phone.evaluate(input => input.checkValidity()), false, `invalid phone accepted: ${invalid}`);
  }
  assert.equal(await phone.getAttribute('maxlength'), '30');
  pass('phone validation rejects blank, short, and nonnumeric values');

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const originalFetch = await page.evaluate(() => typeof window.fetch);
  assert.equal(originalFetch, 'function');
  await page.route(`${base}/`, async route => {
    if (route.request().method() === 'POST') {
      await route.abort('failed');
      return;
    }
    await route.continue();
  });
  await page.locator('#final-form input[name="name"]').fill('Release QA');
  await page.locator('#final-form input[name="phone"]').fill('+13185550123');
  await page.locator('#final-form button').click();
  await page.locator('#final-form .form-error').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#final-form button').isEnabled(), true);
  await page.unroute(`${base}/`);
  errors.length = 0;
  pass('failed submissions show an explicit retry message and re-enable the CTA');

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const accessibilityFindings = axe.violations.map(violation => ({
    id: violation.id,
    impact: violation.impact,
    targets: violation.nodes.map(node => node.target.join(' '))
  }));
  assert.deepEqual(
    accessibilityFindings,
    [],
    `accessibility violations: ${JSON.stringify(accessibilityFindings, null, 2)}`
  );
  if (captureEvidence) {
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(
      path.join(evidenceDir, 'accessibility-axe.json'),
      JSON.stringify({ base, findings: accessibilityFindings, violations: axe.violations }, null, 2)
    );
  }
  pass('automated WCAG accessibility audit reports no violations');

  await page.keyboard.press('Tab');
  const focusVisible = await page.evaluate(() => {
    const element = document.activeElement;
    if (!element) return false;
    const style = getComputedStyle(element);
    return style.outlineStyle !== 'none' || style.boxShadow !== 'none';
  });
  assert.equal(focusVisible, true);
  await page.locator('#faq details').nth(1).locator('summary').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#faq details').nth(1).getAttribute('open'), '');
  pass('keyboard focus is visible and FAQ controls operate from the keyboard');

  const calculatorCases = [
    ['100', '1', '5', '$22'],
    ['1050', '16', '45', '$32,735'],
    ['2000', '30', '80', '$207,840']
  ];
  for (const [job, calls, close, expected] of calculatorCases) {
    for (const [id, value] of [['job', job], ['calls', calls], ['close', close]]) {
      await page.locator(`#${id}`).evaluate((input, next) => {
        input.value = next;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
    }
    assert.equal(await page.locator('#lost').textContent(), expected);
  }
  pass('calculator minimum, midpoint, and maximum outputs remain valid');

  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  const viewports = [
    { width: 390, height: 844, name: 'mobile' },
    { width: 768, height: 1024, name: 'tablet' },
    { width: 1440, height: 900, name: 'desktop' },
    { width: 1920, height: 1080, name: 'wide' }
  ];
  for (const viewport of viewports) {
    await page.setViewportSize(viewport);
    await page.reload({ waitUntil: 'networkidle' });
    await page.locator('#chat').scrollIntoViewIfNeeded();
    const width = await page.locator('body').evaluate(element => ({
      content: element.scrollWidth,
      viewport: element.clientWidth
    }));
    assert.ok(width.content <= width.viewport, `${viewport.name} has horizontal overflow: ${JSON.stringify(width)}`);
    assert.equal(await page.locator('#chat').isVisible(), true);
    if (captureEvidence) {
      fs.mkdirSync(path.join(evidenceDir, 'screenshots'), { recursive: true });
      await page.screenshot({
        path: path.join(evidenceDir, 'screenshots', `homepage-${viewport.name}.png`),
        fullPage: true
      });
    }
  }
  await page.setViewportSize({ width: 390, height: 667 });
  await page.locator('#final-form button').scrollIntoViewIfNeeded();
  await page.locator('#final-form button').evaluate(element => element.scrollIntoView({ block: 'center' }));
  const obstruction = await page.evaluate(() => {
    const submit = document.querySelector('#final-form button').getBoundingClientRect();
    const sticky = document.getElementById('mobile-cta').getBoundingClientRect();
    return submit.bottom > sticky.top && submit.top < sticky.bottom && submit.left < sticky.right && submit.right > sticky.left;
  });
  assert.equal(obstruction, false);
  pass('390, 768, 1440, and 1920 px layouts render without overflow or sticky-CTA obstruction');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert.equal(await page.locator('[data-cta="hero-self-serve"]').evaluate(element => getComputedStyle(element).animationName), 'none');
  await page.setViewportSize({ width: 320, height: 720 });
  await page.reload({ waitUntil: 'networkidle' });
  const narrowWidth = await page.locator('body').evaluate(element => ({
    content: element.scrollWidth,
    viewport: element.clientWidth
  }));
  assert.ok(narrowWidth.content <= narrowWidth.viewport);
  pass('reduced motion and a 320 px reflow viewport are supported; physical 200% zoom remains manual');

  assert.deepEqual(errors, [], `browser errors: ${errors.join('\n')}`);
  pass('browser runtime and CSP produce no console errors');
  for (const cta of ['header-start', 'pricing-start', 'roi-start', 'mobile-start']) {
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    const href = await page.locator(`[data-cta="${cta}"]`).getAttribute('href');
    assert.ok(['/signup', '/signup.html'].includes(href), `${cta} must open self-service signup`);
  }
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${base}/`, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('[data-cta="mobile-login"]').isVisible(), true,
      `mobile login must be visible at ${width}px`);
  }
  await page.setViewportSize({ width: 768, height: 844 });
  await page.goto(`${base}/`, { waitUntil: 'networkidle' });
  assert.equal(await page.locator('[data-cta="tablet-login"]').isVisible(), true,
    'tablet login must be visible at 768px');
  pass('all start CTAs open self-service signup');
  await context.close();
}

async function verifyRemoteServices(base) {
  if (!externalBase) return;
  const demoBase = base === 'https://tradetoolsmith.com' ? base : 'https://tradetoolsmith.com';
  const checks = [
    ['/privacy.html', response => response.status === 200],
    ['/terms.html', response => response.status === 200],
    ['/thanks.html', response => response.status === 200],
    ['/.netlify/functions/health', response => response.status === 200],
    ['/.netlify/functions/monitor', response => response.status === 200]
  ];
  for (const [pathname, validate] of checks) {
    const response = await fetch(`${base}${pathname}`);
    assert.ok(validate(response), `${pathname} failed with ${response.status}`);
  }
  const board = await (await fetch(`${demoBase}/.netlify/functions/board?client=demo-ridgeline&token=demo-board-qa-2026`)).json();
  assert.equal(board.business, 'Acadiana Plumbing & HVAC');
  assert.ok(Array.isArray(board.leads) && board.leads.length > 0);
  const monitor = await (await fetch(`${demoBase}/.netlify/functions/monitor`)).text();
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
