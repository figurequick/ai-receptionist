#!/usr/bin/env node
// Phase 3 first-60-second value preview.
// Static and logic verification only: this environment could not download a
// Playwright browser, so rendered mobile layout is NOT measured here.
// The preview itself is static illustrative content with no network calls.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const index = fs.readFileSync(path.join(root, 'site/index.html'), 'utf8');
const template = fs.readFileSync(path.join(root, 'templates/home.html.j2'), 'utf8');
let passed = 0;
function pass(name) { passed += 1; console.log(`  ✓ ${name}`); }

// Approved page identity is preserved: homepage and template stay identical.
assert.equal(index, template);
pass('site/index.html and templates/home.html.j2 remain byte-identical');

// Accurate demo labeling and one obvious signup action.
assert.match(index, /DEMO preview · Illustrative example/);
assert.match(index, /DEMO lead captured\./);
assert.match(index, /DEMO · Condensed from a real demo call/);
assert.match(index, /href="\/signup\.html" data-cta="demo-preview-signup"[^>]*>Continue to signup/);
pass('DEMO labeling and one signup action to /signup.html are present');

// Three native buttons: keyboard operable by construction, pressed state set.
for (const trade of ['plumbing', 'hvac', 'both']) {
  assert.match(index, new RegExp(`<button type="button" data-demo-trade="${trade}" aria-pressed="(true|false)">`));
}
assert.match(index, /role="group" aria-label="Choose your trade for this demo"/);
assert.match(index, /button:focus-visible[^{]*\{outline:3px solid #ff8a45/);
pass('three native trade buttons with aria-pressed and visible focus style');

// Mobile safeguards present in CSS. Rendered widths are not measured here.
assert.match(index, /\.demo-trades\{display:flex;gap:6px;justify-content:center;flex-wrap:wrap;/);
assert.match(index, /\.demo-trades button\{min-height:36px;/);
pass('trade selector wraps and keeps 36px touch targets (static check)');

// No production side effects in the preview code path.
const previewScript = index.slice(index.indexOf('var scenarios={'), index.indexOf("ttTrack('demo_trade_pick'"));
assert.ok(previewScript.length > 0);
assert.doesNotMatch(previewScript, /fetch\(|XMLHttpRequest|stripe|twilio|retell|anthropic|\/\.netlify\/functions/i);
pass('preview script makes no billing, telephony, AI or function calls');

// Execute the preview logic against a minimal DOM stub and simulate clicks.
function element(id) {
  return {
    id, textContent: '', attrs: {}, listeners: {},
    classList: { added: [], add(name) { this.added.push(name); } },
    getAttribute(name) { return this.attrs[name]; },
    setAttribute(name, value) { this.attrs[name] = value; },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    click() { this.listeners.click(); }
  };
}
const buttons = ['plumbing', 'hvac', 'both'].map(trade => {
  const button = element(trade);
  button.attrs['data-demo-trade'] = trade;
  button.attrs['aria-pressed'] = trade === 'both' ? 'true' : 'false';
  return button;
});
const byId = {};
for (const id of ['demo-business', 'demo-greeting', 'demo-inquiry', 'demo-lead-text']) byId[id] = element(id);
byId.chat = element('chat');
byId.chat.children = [element('m1'), element('m2')];
const tracked = [];
const sandbox = {
  window: { ttTrack: (event, payload) => tracked.push([event, payload]) },
  document: {
    querySelectorAll: selector => (selector === '[data-demo-trade]' ? buttons : []),
    getElementById: id => byId[id] || null
  },
  Array
};
const scriptStart = index.lastIndexOf('(function(){', index.indexOf('var scenarios={'));
const scriptEnd = index.indexOf('})();', index.indexOf("ttTrack('demo_trade_pick'")) + '})();'.length;
vm.runInNewContext(index.slice(scriptStart, scriptEnd), sandbox);

const scenarios = [
  ['plumbing', 'Acadiana Plumbing', /kitchen sink/, /Burst pipe/],
  ['hvac', 'Acadiana HVAC', /AC went out/, /AC out/],
  ['both', 'Acadiana Plumbing & HVAC', /AC went out/, /^Emergency · Mike Daigle · 412 Oak St$/]
];
let firstValueMs = null;
for (const [trade, business, inquiry, lead] of scenarios) {
  const started = Date.now();
  buttons.find(button => button.attrs['data-demo-trade'] === trade).click();
  assert.equal(byId['demo-business'].textContent, business);
  assert.match(byId['demo-greeting'].textContent, new RegExp(business.replace(/&/g, '\\&')));
  assert.match(byId['demo-inquiry'].textContent, inquiry);
  assert.match(byId['demo-lead-text'].textContent, lead);
  for (const button of buttons) {
    assert.equal(button.attrs['aria-pressed'],
      button.attrs['data-demo-trade'] === trade ? 'true' : 'false');
  }
  if (firstValueMs === null) firstValueMs = Date.now() - started;
  pass(`${trade} preview personalizes business, inquiry and DEMO lead in one click`);
}
assert.deepEqual(tracked.map(([event]) => event),
  ['demo_trade_pick', 'demo_trade_pick', 'demo_trade_pick']);
pass('trade picks emit only the existing analytics event');
console.log(`  time to first illustrative result after one click: ${firstValueMs}ms (logic test, not a browser measurement)`);
console.log('  required clicks to preview result: 1, required fields: 0');
console.log(`\nFirst-60-second value preview: ${passed} checks passed.\n`);
