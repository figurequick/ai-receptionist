const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');

test('site build synchronizes rendered offer prices from OFFERS', t => {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'build-pricing-after-build-'));
  t.after(() => fs.rmSync(tempRoot, { recursive: true, force: true }));

  for (const directory of ['tools', 'netlify/lib', 'templates', 'content', 'site']) {
    fs.mkdirSync(path.join(tempRoot, directory), { recursive: true });
  }
  fs.cpSync(path.join(root, 'templates'), path.join(tempRoot, 'templates'), { recursive: true });
  fs.cpSync(path.join(root, 'content'), path.join(tempRoot, 'content'), { recursive: true });
  fs.copyFileSync(path.join(root, 'tools/build.py'), path.join(tempRoot, 'tools/build.py'));
  fs.copyFileSync(path.join(root, 'tools/build-pricing.js'), path.join(tempRoot, 'tools/build-pricing.js'));
  fs.copyFileSync(path.join(root, 'netlify/lib/offer.js'), path.join(tempRoot, 'netlify/lib/offer.js'));
  fs.copyFileSync(path.join(root, 'netlify/lib/store.js'), path.join(tempRoot, 'netlify/lib/store.js'));
  fs.symlinkSync(path.join(root, 'node_modules'), path.join(tempRoot, 'node_modules'), 'dir');

  const offerPath = path.join(tempRoot, 'netlify/lib/offer.js');
  const originalOffer = fs.readFileSync(offerPath, 'utf8');
  const changedOffer = originalOffer.replace('monthly_cents: 19700', 'monthly_cents: 21123');
  assert.notEqual(changedOffer, originalOffer, 'could not change the founding offer in the temporary copy');
  fs.writeFileSync(offerPath, changedOffer);

  const build = spawnSync('python3', ['tools/build.py'], {
    cwd: tempRoot,
    encoding: 'utf8'
  });
  assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`);
  assert.match(build.stdout, /Pricing output updated/);

  const tradePage = fs.readFileSync(path.join(tempRoot, 'site/plumbing.html'), 'utf8');
  const cardStart = tradePage.indexOf('id="pricing-card"');
  const cardEnd = tradePage.indexOf('data-price="founding_trial_price"', cardStart);
  const foundingCardPrice = tradePage.slice(cardStart, cardEnd);
  assert.match(foundingCardPrice, /data-price="founding_monthly">\$211\.23<\/bdi>/);
  assert.doesNotMatch(foundingCardPrice, /standard_monthly|\$197/);

  const check = spawnSync(process.execPath, ['tools/build-pricing.js', '--check'], {
    cwd: tempRoot,
    encoding: 'utf8'
  });
  assert.equal(check.status, 0, `${check.stdout}\n${check.stderr}`);
});
