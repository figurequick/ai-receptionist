const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');
const { OFFERS } = require('../netlify/lib/offer');
const { buildPricing, priceValues } = require('../tools/build-pricing');

const root = path.resolve(__dirname, '..');

function pricingFiles(directory, include) {
  return fs.readdirSync(directory)
    .filter(include)
    .map(name => path.join(directory, name));
}

function removeGeneratedPriceElements(source) {
  return source
    .replace(/<script\b[^>]*\btype=(["'])application\/ld\+json\1[^>]*>[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<(?:meta|input)\b[^>]*\bdata-price=(["'])[^"']+\1[^>]*>/gi, '')
    .replace(/<([a-z][\w:-]*)\b(?=[^>]*\bdata-price=(["'])[^"']+\2)[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
}

test('pricing generator --check passes for current site and templates', () => {
  const result = spawnSync(process.execPath, [path.join(root, 'tools/build-pricing.js'), '--check'], {
    cwd: root,
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /Pricing output is current/);
});

test('site and template offer prices are generated or marked', () => {
  const files = [
    ...pricingFiles(path.join(root, 'site'), name => name.endsWith('.html')),
    ...pricingFiles(path.join(root, 'templates'), name => name.endsWith('.j2') || name.endsWith('.html'))
  ];
  const knownKeys = new Set(Object.keys(priceValues(OFFERS)));

  for (const file of files) {
    const source = fs.readFileSync(file, 'utf8');
    for (const [, , key] of source.matchAll(/\bdata-price=(["'])([a-z][\w-]*)\1/g)) {
      assert.ok(knownKeys.has(key), `${path.relative(root, file)} uses unknown data-price="${key}"`);
    }
    assert.doesNotMatch(
      removeGeneratedPriceElements(source),
      /\$(?:197|297|499)(?!\d)/,
      `${path.relative(root, file)} has an offer price outside a generated marker or JSON-LD`
    );
  }
});

test('changing OFFERS in a temporary copy changes marked and JSON-LD output', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pricing-single-source-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  for (const directory of ['tools', 'netlify/lib', 'site']) {
    fs.mkdirSync(path.join(tempRoot, directory), { recursive: true });
  }
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(tempRoot, 'node_modules'), 'dir');
  fs.copyFileSync(path.join(root, 'tools/build-pricing.js'), path.join(tempRoot, 'tools/build-pricing.js'));
  fs.copyFileSync(path.join(root, 'netlify/lib/offer.js'), path.join(tempRoot, 'netlify/lib/offer.js'));
  fs.copyFileSync(path.join(root, 'netlify/lib/store.js'), path.join(tempRoot, 'netlify/lib/store.js'));
  const tempPlumbingPath = path.join(tempRoot, 'site/plumbing.html');
  let plumbingSource = fs.readFileSync(path.join(root, 'site/plumbing.html'), 'utf8');
  plumbingSource = plumbingSource.replace(
    '"description":"First 10 founding members:',
    '"description":"Money-back guarantee lasts 30 days. With the first 30 days free. First 10 founding members:'
  );
  plumbingSource = plumbingSource.replace(
    'with no setup fee. Standard:',
    'with no setup fee. The founding offer includes a custom onboarding review and account verification before activation, and its $0 one-time setup fee. Standard:'
  );
  assert.notEqual(plumbingSource, fs.readFileSync(path.join(root, 'site/plumbing.html'), 'utf8'));
  fs.writeFileSync(tempPlumbingPath, plumbingSource);
  fs.copyFileSync(path.join(root, 'site/index.html'), path.join(tempRoot, 'site/index.html'));
  fs.copyFileSync(path.join(root, 'site/guide.html'), path.join(tempRoot, 'site/guide.html'));
  fs.copyFileSync(path.join(root, 'site/terms.html'), path.join(tempRoot, 'site/terms.html'));

  const offerPath = path.join(tempRoot, 'netlify/lib/offer.js');
  let offerSource = fs.readFileSync(offerPath, 'utf8');
  const replacements = [
    [/monthly_cents: 19700/, 'monthly_cents: 21123'],
    [/setup_cents: 0/, 'setup_cents: 5000'],
    [/trial_price_cents: 0/, 'trial_price_cents: 1234'],
    [/trial_days: 30/, 'trial_days: 21'],
    [/monthly_cents: 29700/, 'monthly_cents: 32145'],
    [/setup_cents: 0, trial_days: 0/, 'setup_cents: 45678, trial_days: 0']
  ];
  for (const [pattern, replacement] of replacements) {
    const updated = offerSource.replace(pattern, replacement);
    assert.notEqual(updated, offerSource, `could not update ${pattern}`);
    offerSource = updated;
  }
  fs.writeFileSync(offerPath, offerSource);

  assert.equal(buildPricing(tempRoot), true);
  const output = fs.readFileSync(path.join(tempRoot, 'site/plumbing.html'), 'utf8');
  assert.match(output, /data-price="founding_monthly">\$211\.23<\/bdi>/);
  assert.match(output, /data-price="founding_trial_price">\$12\.34<\/bdi>/);
  assert.match(output, /data-price="founding_trial_days">21<\/bdi>/);
  assert.match(output, /data-price="standard_monthly">\$321\.45<\/bdi>/);
  assert.match(output, /"price":"211\.23"/);
  assert.match(output, /\$12\.34 for 21 days after activation, then \$211\.23\/month/);
  assert.match(output, /The founding offer includes a custom onboarding review and account verification before activation, and its \$50 one-time setup fee\./);
  assert.match(output, /Standard: \$321\.45\/month with no setup fee\./);
  assert.match(output, /Standard pricing is \$321\.45\/month with no setup fee/);
  assert.match(output, /With the first 21 days free/);
  assert.match(output, /Money-back guarantee lasts 30 days\. With the first 21 days free\. First 10 founding members: \$12\.34 for 21 days/);
  assert.doesNotMatch(output, /Money-back guarantee lasts 21 days/);
  assert.match(
    fs.readFileSync(path.join(tempRoot, 'site/index.html'), 'utf8'),
    /\$12\.34 for 21 days after activation/
  );
  assert.match(
    fs.readFileSync(path.join(tempRoot, 'site/index.html'), 'utf8'),
    /Founding shops: \$0 for 21 days after you go live/
  );
  assert.match(
    fs.readFileSync(path.join(tempRoot, 'site/guide.html'), 'utf8'),
    /data-price="founding_trial_days">21<\/bdi> free days/
  );
  const termsOutput = fs.readFileSync(path.join(tempRoot, 'site/terms.html'), 'utf8');
  assert.match(termsOutput, /data-price="founding_trial_price">\$12\.34<\/bdi>/);
  assert.match(termsOutput, /data-price="founding_trial_days">21<\/bdi>/);
  assert.match(termsOutput, /data-price="founding_monthly">\$211\.23<\/bdi>/);
  assert.match(termsOutput, /data-price="standard_monthly">\$321\.45<\/bdi>/);
  // Terms states the approved offer in plain words: no setup fee on either
  // plan and no free trial on standard, so it carries no setup markers.
  assert.match(termsOutput, /with no setup fee\. Standard pricing/);
  assert.match(termsOutput, /with no setup fee and no free trial/);
  assert.doesNotMatch(termsOutput, /data-price="(?:founding|standard)_setup"/);
  assert.equal(buildPricing(tempRoot, { check: true }), true);

  offerSource = fs.readFileSync(offerPath, 'utf8')
    .replace('monthly_cents: 21123', 'monthly_cents: 22222')
    .replace('monthly_cents: 32145', 'monthly_cents: 33333');
  fs.writeFileSync(offerPath, offerSource);
  delete require.cache[require.resolve(offerPath)];
  assert.equal(buildPricing(tempRoot), true);
  const regenerated = fs.readFileSync(path.join(tempRoot, 'site/plumbing.html'), 'utf8');
  assert.match(regenerated, /data-price="founding_monthly">\$222\.22<\/bdi>/);
  assert.match(regenerated, /data-price="standard_monthly">\$333\.33<\/bdi>/);
  assert.match(regenerated, /"price":"222\.22"/);
  assert.match(regenerated, /\$12\.34 for 21 days after activation, then \$222\.22\/month/);
  assert.match(regenerated, /The founding offer includes a custom onboarding review and account verification before activation, and its \$50 one-time setup fee\./);
  assert.match(regenerated, /Standard: \$333\.33\/month with no setup fee\./);
  assert.match(regenerated, /Standard pricing is \$333\.33\/month with no setup fee/);
  assert.match(regenerated, /With the first 21 days free/);
  assert.match(regenerated, /Money-back guarantee lasts 30 days\. With the first 21 days free\. First 10 founding members: \$12\.34 for 21 days/);
  assert.doesNotMatch(regenerated, /Money-back guarantee lasts 21 days/);
  assert.equal(buildPricing(tempRoot, { check: true }), true);
});
