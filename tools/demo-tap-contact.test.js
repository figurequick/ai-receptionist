const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../site/assets/app.js'), 'utf8');
const fbqCalls = [];
const gtagCalls = [];
const context = {
  document: {
    getElementById: () => null,
    querySelectorAll: () => [],
    createElement: () => ({}),
    head: { appendChild: () => {} }
  },
  localStorage: {
    getItem: key => key === 'tt_consent' ? 'yes' : null
  },
  fbq: (...args) => fbqCalls.push(args),
  gtag: (...args) => gtagCalls.push(args)
};
context.window = context;

vm.runInNewContext(source, context, { filename: 'site/assets/app.js' });
fbqCalls.length = 0;
gtagCalls.length = 0;
context.gtag = (...args) => gtagCalls.push(args);

context.ttTrack('cta_click', { cta: 'demo-line' });
assert.equal(fbqCalls[0][0], 'track');
assert.equal(fbqCalls[0][1], 'Contact');
assert.equal(fbqCalls[0][2].cta, 'demo-line');
assert.match(fbqCalls[0][3].eventID, /^cta_click-/);

context.ttTrack('cta_click', { cta: 'call-founder' });
assert.equal(fbqCalls[1][0], 'track');
assert.equal(fbqCalls[1][1], 'Contact');
assert.equal(fbqCalls[1][2].cta, 'call-founder');
assert.match(fbqCalls[1][3].eventID, /^cta_click-/);
context.ttTrack('cta_click', { cta: 'book-call' });
assert.equal(fbqCalls[2][0], 'track');
assert.equal(fbqCalls[2][1], 'Schedule');
assert.equal(fbqCalls[2][2].cta, 'book-call');
assert.match(fbqCalls[2][3].eventID, /^cta_click-/);

context.ttTrack('cta_click', { cta: 'call-header' });
assert.equal(fbqCalls.length, 3);

context.ttTrack('generate_lead', { source: 'test' });
assert.equal(fbqCalls[3][0], 'track');
assert.equal(fbqCalls[3][1], 'Lead');
assert.match(fbqCalls[3][3].eventID, /^generate_lead-/);

assert.deepEqual(gtagCalls.map(call => call[1]), ['cta_click', 'cta_click', 'cta_click', 'cta_click', 'generate_lead']);
console.log('demo, founder Contact, booking Schedule, and GA4 tracking passed');
