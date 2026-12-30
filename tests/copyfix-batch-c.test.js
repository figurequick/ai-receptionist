const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const guide = read('site/guide.html');
const help = read('site/help.html');
const privacy = read('site/privacy.html');
const terms = read('site/terms.html');
const sms = read('site/sms.html');
const pipeline = read('site/pipeline.html');

test('guide and help state the same alert timing truth', () => {
  for (const page of [guide, help]) {
    assert.match(page, /Every lead is saved to your Lead Board/);
    assert.match(page, /[Ee]mergencies reach you right away/);
    assert.match(page, /urgent leads get one text after hours/i);
    assert.match(page, /routine leads wait for your morning summary/i);
    assert.doesNotMatch(page, /Every lead is texted/);
    assert.doesNotMatch(page, /One alert per lead/);
  }
});

test('contact leads with call or text, email second, no same-day promise', () => {
  for (const page of [guide, help, privacy, terms, sms]) {
    assert.match(page, /[Cc]all or text <a href="tel:\+18443351865">\(844\) 335-1865<\/a>/);
    assert.match(page, /jacob@tradetoolsmith\.com/);
    assert.doesNotMatch(page, /same day/i);
  }
  // One support block per page: guide and help each ask once.
  assert.equal((guide.match(/Need a person\?/g) || []).length, 1);
  assert.equal((help.match(/Need a person\?/g) || []).length, 1);
  assert.doesNotMatch(help, /Still need a person\?/);
});

test('help shows the setup steps once and uses check, not tick', () => {
  assert.equal((help.match(/Tell us about your business/g) || []).length, 1);
  assert.equal((help.match(/Hear your test call/g) || []).length, 1);
  assert.match(help, /Follow the four steps at the top of this page/);
  assert.match(help, /check the box for “Text them leads”/);
  assert.doesNotMatch(help, /\btick\b/i);
});

test('terms: no setup fee either plan, no standard trial, no statistics line', () => {
  assert.match(terms, /data-price="standard_monthly">\$297<\/bdi>\/month, with no setup fee and no free trial/);
  assert.match(terms, /data-price="founding_monthly">\$197<\/bdi>\/month, with no setup fee/);
  assert.doesNotMatch(terms, /plus a .*setup fee/);
  assert.doesNotMatch(terms, /Statistics on this site/);
  assert.match(terms, /Call volume and revenue results vary/);
});

test('legal jargon is plain first, technical name kept after', () => {
  assert.match(privacy, /campaign labels in the link you clicked[\s\S]*utm_source/);
  assert.match(privacy, /small measurement tags from ad companies, often called pixels/);
  assert.match(privacy, /behind-the-scenes programs that run the service[\s\S]*serverless functions/);
  assert.match(privacy, /kept separate from every other business account; the technical term for that separation is tenant isolation/);
  assert.match(terms, /call forwarding that sends only calls you do not answer to us\. The technical name for that forwarding is conditional call forwarding/);
  assert.match(terms, /cannot set up and activate your receptionist line/);
  assert.doesNotMatch(terms, /\bprovision\b/);
});

test('legal footers use one description', () => {
  const description = 'AI receptionist and missed-call capture for trade and home-service businesses.';
  for (const page of [privacy, terms, sms]) assert.ok(page.includes(description));
  assert.doesNotMatch(sms, /Custom tools for trade/);
});

test('pipeline visible labels are plain, data values unchanged', () => {
  assert.match(pipeline, /<h1>Shops to call<\/h1>/);
  assert.match(pipeline, /\['demo', 'Saw demo'\]/);
  assert.match(pipeline, /\['won', 'Signed up'\]/);
  assert.match(pipeline, /Log what happened/);
  assert.match(pipeline, /Notes that stay saved/);
  assert.match(pipeline, /This page needs your private link/);
  assert.doesNotMatch(pipeline, /Outreach Pipeline|Demoed|Log a touch|Missing token|manual entry/);
  // Stored stage values and the fit-score note format stay as they were.
  assert.match(pipeline, /p\.stage !== 'won'/);
  assert.match(pipeline, /\/ICP \[A-D\]\\\//);
});
