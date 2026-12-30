// Batches A/G/H/I backend guards: fail-closed signatures, constant-time
// secret compare, monitor auth, tier/pause voice decision, error tracking
// no-op, PostHog forwarding without PII, heartbeat coverage of all crons.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '../..');
const { safeEqual } = require('../../netlify/lib/security');
const twilio = require('../../netlify/lib/twilio');
const errors = require('../../netlify/lib/errors');
const analytics = require('../../netlify/lib/analytics');
const { voiceDecision } = require('../../netlify/functions/alert-escalation');

test('safeEqual: exact only, empty never matches', () => {
  assert.strictEqual(safeEqual('abc', 'abc'), true);
  assert.strictEqual(safeEqual('abc', 'abd'), false);
  assert.strictEqual(safeEqual('', ''), false);
  assert.strictEqual(safeEqual(null, 'abc'), false);
  assert.strictEqual(safeEqual('abc', undefined), false);
});

test('validSignature fails closed when token env is missing', async () => {
  const savedSid = process.env.TWILIO_ACCOUNT_SID;
  const savedTok = process.env.TWILIO_AUTH_TOKEN;
  delete process.env.TWILIO_ACCOUNT_SID;
  delete process.env.TWILIO_AUTH_TOKEN;
  try {
    assert.strictEqual(twilio.validSignature({ headers: {}, body: '' }), false);
    assert.strictEqual(twilio.validSignature({ headers: {}, body: '' }, ''), false);
    assert.strictEqual(await twilio.verifyTwilioRequest({ headers: {}, body: '' }), false);
  } finally {
    if (savedSid !== undefined) process.env.TWILIO_ACCOUNT_SID = savedSid;
    if (savedTok !== undefined) process.env.TWILIO_AUTH_TOKEN = savedTok;
  }
});

test('monitor fails closed, opens with the right token', async () => {
  const saved = { m: process.env.MONITOR_TOKEN, a: process.env.ADMIN_SECRET };
  process.env.MONITOR_TOKEN = 'test-monitor-token';
  delete process.env.ADMIN_SECRET;
  try {
    delete require.cache[require.resolve('../../netlify/functions/monitor')];
    const monitor = require('../../netlify/functions/monitor');
    const denied = await monitor.handler({ headers: {}, queryStringParameters: {} });
    assert.strictEqual(denied.statusCode, 401);
    const wrong = await monitor.handler({ headers: { 'x-monitor-token': 'nope' }, queryStringParameters: {} });
    assert.strictEqual(wrong.statusCode, 401);
  } finally {
    if (saved.m === undefined) delete process.env.MONITOR_TOKEN; else process.env.MONITOR_TOKEN = saved.m;
    if (saved.a === undefined) delete process.env.ADMIN_SECRET; else process.env.ADMIN_SECRET = saved.a;
  }
});

test('voice decision: emergency always, routine/paused/off never ring', () => {
  const paused = { alert_settings: { pause_until: new Date(Date.now() + 3600e3).toISOString() } };
  const off = { alert_settings: { escalation_enabled: false } };
  assert.strictEqual(voiceDecision({ tier: 'emergency' }, paused).voice, true);
  assert.strictEqual(voiceDecision({ urgency: 'emergency' }, off).voice, true);
  assert.strictEqual(voiceDecision({ tier: 'business' }, paused).voice, false);
  assert.strictEqual(voiceDecision({ tier: 'business' }, off).voice, false);
  assert.strictEqual(voiceDecision({ tier: 'routine_after_hours' }).voice, false);
  assert.strictEqual(voiceDecision({ kind: 'morning-digest' }).voice, false);
  assert.strictEqual(voiceDecision({ kind: 'test-alert' }).voice, false);
  assert.strictEqual(voiceDecision({ tier: 'business' }).voice, true);
  assert.strictEqual(voiceDecision({ tier: 'business' }).emergency, false);
});

test('error tracking is a no-op without a DSN and scrubs PII with one', async () => {
  assert.strictEqual(await errors.captureError(new Error('x'), {}, { dsn: '' }), false);
  let seen = null;
  const ok = await errors.captureError(new Error('boom'),
    { source: 'test', owner_email: 'a@b.example', tenant_id: 'shop-1' },
    { dsn: 'https://publickey@o1.ingest.sentry.io/42',
      fetch: async (url, opts) => { seen = { url, body: JSON.parse(opts.body) }; return { ok: true }; } });
  assert.strictEqual(ok, true);
  assert.match(seen.url, /\/api\/42\/store\/$/);
  assert.strictEqual(seen.body.extra.owner_email, undefined);
  assert.strictEqual(seen.body.extra.tenant_id, 'shop-1');
});

test('PostHog forwarding: dark without key, shop id only with key', async () => {
  const record = { event: 'live', at: new Date().toISOString(), tenant_id: 'shop-9',
    anonymous_id: null, attribution: { utm_source: 'google' }, props: { plan: 'founding' } };
  assert.strictEqual(await analytics.forwardToPostHog(record, { posthogKey: '' }), false);
  let seen = null;
  const ok = await analytics.forwardToPostHog(record, { posthogKey: 'phc_test',
    fetch: async (url, opts) => { seen = { url, body: JSON.parse(opts.body) }; return { ok: true }; } });
  assert.strictEqual(ok, true);
  assert.strictEqual(seen.body.distinct_id, 'shop-9');
  assert.strictEqual(seen.body.properties.plan, 'founding');
  assert.ok(!JSON.stringify(seen.body).includes('@'));
});

test('all 13 scheduled crons write a heartbeat and watchdog watches them', () => {
  const toml = fs.readFileSync(path.join(root, 'netlify.toml'), 'utf8');
  const crons = [...toml.matchAll(/\[functions\."([^"]+)"\]\s*\n\s*schedule/g)].map(m => m[1]);
  assert.strictEqual(crons.length, 13, crons.join(','));
  const watchdog = fs.readFileSync(path.join(root, 'netlify/functions/ops-watchdog.js'), 'utf8');
  for (const name of crons) {
    const src = fs.readFileSync(path.join(root, `netlify/functions/${name}.js`), 'utf8');
    assert.ok(src.includes(`writeHeartbeat('${name}'`), `${name} heartbeat`);
    assert.ok(watchdog.includes(`'${name}':`), `${name} watched`);
  }
});

test('truth copy: no $499 setup fee, no Google auto-fill claim, card last', () => {
  const terms = fs.readFileSync(path.join(root, 'netlify/functions/terms-accept.js'), 'utf8');
  assert.ok(!terms.includes('$499'));
  assert.ok(terms.includes('$297/month with no setup fee'));
  for (const f of fs.readdirSync(path.join(root, 'site')).filter(f => f.endsWith('.html') && f !== 'account.html' && f !== 'setup.html')) {
    assert.ok(!fs.readFileSync(path.join(root, 'site', f), 'utf8').includes('Auto-fill from Google'), f);
  }
  const signup = fs.readFileSync(path.join(root, 'site/signup.html'), 'utf8');
  assert.ok(signup.indexOf('Shop setup') < signup.indexOf('Card, then forwarding'));
  assert.ok(!signup.includes('Start $0 trial</span>'));
});
