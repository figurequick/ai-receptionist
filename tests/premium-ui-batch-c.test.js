const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const tradePages = require('../content/trades.json').trades.map(item => `site/${item.slug}.html`);

test('homepage: one-line hero, 3 green checks, 4-step rail, payoff, timeline, spots', () => {
  const home = read('site/index.html');
  assert.equal(home, read('templates/home.html.j2'), 'homepage/template byte-identical');
  assert.match(home, /answers the calls you miss, in your shop's name, and texts you the lead\./);
  for (const row of ['due today', 'Keep your number', 'Go live after forwarding is on']) {
    assert.ok(home.includes(row), row);
  }
  for (const step of ['Sign in', 'Shop setup', 'Hear test call', 'Card, then forwarding']) {
    assert.ok(home.includes(step), step);
  }
  assert.match(home, /Lead captured\./);
  assert.match(home, /Alert texted to you, saved to your Lead Board/);
  assert.match(home, /Next: tap Call back/);
  assert.match(home, /Today:/);
  assert.match(home, /Day 31:/);
  assert.match(home, /Cancel anytime before/);
  assert.match(home, /data-spots-label/);
  assert.match(home, /data-spots-fill/);
  assert.doesNotMatch(home, /No customer testimonials or ratings yet/);
  assert.match(home, /Call the live demo yourself/);
});

test('cookie banner is slim and lifted above sticky CTA', () => {
  const app = read('site/assets/app.js');
  assert.match(app, /mobile-cta/);
  assert.match(app, /innerWidth<768\)\?84:12/);
  assert.match(app, /padding:9px 12px/);
});

test('trade pages: homepage-exact layout, only trade copy differs, no estimate calculator', () => {
  const home = read('site/index.html');
  const sections = html => [...html.matchAll(/<section id="([^"]+)"/g)].map(m => m[1]);
  for (const file of tradePages) {
    const html = read(file);
    assert.deepEqual(sections(html), sections(home), `${file}: same sections as homepage`);
    assert.doesNotMatch(html, /estimate calculator|price demo|Get my free plan|class="guide"|spots-pill/i, file);
    for (const row of ['due today', 'Keep your number', 'Go live after forwarding is on',
                       'Lead captured', 'Alert texted to you', 'Sign in', 'Shop setup',
                       'Hear test call', 'Card, then forwarding', 'data-spots-label']) {
      assert.ok(html.includes(row), `${file}: ${row}`);
    }
    assert.match(html, /rel="canonical" href="https:\/\/tradetoolsmith\.com\/[a-z-]+\.html"/, file);
    assert.match(html, /\$197/, file);
    assert.match(html, /\$297/, file);
    assert.ok(Math.abs(html.length - home.length) < 2000, `${file}: homepage-sized`);
  }
});

test('guide: checklist top, text bubble, checked promises, one next button', () => {
  const guide = read('site/guide.html');
  assert.ok(guide.indexOf('check-card') < guide.indexOf('What it does'), 'checklist first');
  assert.match(guide, /class="text-bubble"/);
  assert.match(guide, /Promises you can count on/);
  assert.equal((guide.match(/class="next-btn"/g) || []).length, 1);
});

test('help: search first, contact second, checklist, counts, solved/next', () => {
  const help = read('site/help.html');
  assert.ok(help.indexOf('id="help-search"') < help.indexOf('Need a person?'), 'search before contact');
  assert.ok(help.indexOf('Need a person?') < help.indexOf('Getting started — four steps'), 'contact second');
  assert.match(help, /help-steps/);
  assert.match(help, /Solved\? You're all set\./);
  // nav counts match actual answers per section
  for (const sec of ['getting-started', 'forwarding', 'billing', 'leads', 'alerts', 'settings', 'problems']) {
    const i = help.indexOf(`id="${sec}"`);
    const n = help.slice(i, help.indexOf('</section>', i)).split('<details class="qa">').length - 1;
    assert.ok(help.includes(`href="#${sec}"`), sec);
    assert.ok(new RegExp(`aria-label="${n} answers"`).test(help), `${sec} count ${n}`);
  }
});
