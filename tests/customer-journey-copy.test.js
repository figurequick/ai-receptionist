const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const root = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8')
  .replace(/<bdi data-price="[^"]+">([\s\S]*?)<\/bdi>/gi, '$1');
const tradePages = require('../content/trades.json').trades.map(item => `site/${item.slug}.html`);

test('customer-facing copy uses approved pricing and no legacy payment link', () => {
  const files = [
    'site/index.html', 'site/thanks.html', 'templates/home.html.j2', 'templates/thanks.html.j2',
    'templates/page.html.j2', 'templates/_faq.html', 'templates/_mid.html',
    'content/site.json', 'netlify/lib/plangen.js', 'tools/build.py', ...tradePages
  ];
  const publicCopy = files.map(read).join('\n');
  for (const obsolete of [
    'https://buy.stripe.com/',
    '$1,000 setup',
    '$1,500-2,500',
    '$397-497',
    'missed-call text-back',
    'Books into Jobber',
    'books the job',
    'guaranteed to book',
    'setup fee comes back',
    'recover or book',
    'book you at least one job',
    'pay nothing until it books'
  ]) assert.ok(!publicCopy.includes(obsolete), `obsolete copy remains: ${obsolete}`);
  assert.match(read('site/thanks.html'), /\$197\/month with no setup fee/);
  assert.match(read('site/thanks.html'), /\$297\/month plus a \$499 one-time setup fee/);
  for (const file of tradePages) {
    const html = read(file);
    assert.match(html, /\$0 for 30 days after (?:verified )?activation/);
    assert.match(html, /\$197\/month/);
    assert.match(html, /\$297\/month plus a \$499 one-time setup fee/);
  }
});

test('signup, callback and login keep separate customer journeys', () => {
  const home = read('site/index.html');
  for (const cta of ['header-start', 'pricing-start', 'roi-start', 'mobile-start']) {
    assert.match(home, new RegExp(`href="/signup\\.html"[^>]*data-cta="${cta}"`));
  }
  assert.match(home, /href="\/account\.html"[^>]*data-cta="nav-login">Log in/);
  assert.equal((home.match(/<form[^>]*name="tool-request"/g) || []).length, 1);
  assert.equal((home.match(/<form[^>]*action="\/thanks\.html\?callback=1"/g) || []).length, 1);
  assert.equal((home.match(/Request a Callback/g) || []).length, 1);
  assert.match(read('site/signup.html'), /id="resend"/);
  assert.match(read('site/signup.html'), /id="change-email"/);
});

test('setup and checkout recover without trusting browser redirects', () => {
  const setup = read('site/setup.html');
  const account = read('site/account.html');
  const backend = read('netlify/functions/account.js');
  assert.match(setup, /request\('save_setup'/);
  assert.match(setup, /form\.addEventListener\('change'/);
  assert.match(account, /checkout === 'done'/);
  assert.match(backend, /await billing\.confirmCheckout\(tenant\)/);
  assert.match(read('netlify/lib/billing.js'), /session\.mode === 'setup'/);
  assert.match(read('netlify/lib/billing.js'), /intent\.status === 'succeeded'/);
  assert.match(read('netlify/lib/billing.js'), /tenant\.billing\.customer_id === idOf\(session\.customer\)/);
});
