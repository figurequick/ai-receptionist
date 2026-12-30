const test = require('node:test');
const assert = require('node:assert');
const analytics = require('../../netlify/lib/analytics');

function fakeStore() {
  const data = new Map();
  return {
    data,
    getJson: async (k, f) => (data.has(k) ? structuredClone(data.get(k)) : f),
    putJson: async (k, v) => { data.set(k, structuredClone(v)); },
    putJsonIfNew: async (k, v) => { if (data.has(k)) return false; data.set(k, structuredClone(v)); return true; },
    updateJson: async (k, fn) => { const next = fn(data.has(k) ? structuredClone(data.get(k)) : null); if (next !== undefined) data.set(k, next); return data.get(k); },
  };
}

test('attribution + props sanitized, PII stripped', () => {
  const attr = analytics.sanitizeAttribution({ utm_source: 'google', gclid: 'abc', email: 'a@b.com', evil: 'x' });
  assert.deepStrictEqual(attr, { utm_source: 'google', gclid: 'abc' });
  const props = analytics.sanitizeProps({ plan: 'founding', owner_phone: '3185550100', transcript: 'hi', duration_sec: 42 });
  assert.deepStrictEqual(props, { plan: 'founding', duration_sec: 42 });
});

test('funnel counts unique tenants per stage, event log written', async () => {
  const store = fakeStore();
  const deps = { ...store, now: Date.parse('2026-12-30T12:00:00Z') };
  await analytics.track('signup', { tenant_id: 'shop-1', attribution: { utm_source: 'google', anonymous_id: 'anon-1' } }, deps);
  await analytics.track('signup', { tenant_id: 'shop-1' }, deps); // repeat: no double count
  await analytics.track('signup', { tenant_id: 'shop-2' }, deps);
  await analytics.track('setup_completed', { tenant_id: 'shop-1' }, deps);
  await analytics.track('call_outcome', { tenant_id: 'shop-1', props: { urgency: 'urgent', caller_name: 'Maria' } }, deps);
  const rows = await analytics.funnelCounts(1, store);
  const byKey = Object.fromEntries(rows.map(r => [r.key, r]));
  assert.strictEqual(byKey.signup.count, 2);
  assert.strictEqual(byKey.setup_completed.count, 1);
  assert.strictEqual(byKey.setup_completed.pct_of_signup, 50);
  const events = [...store.data.entries()].filter(([k]) => k.startsWith('analytics/events/'));
  assert.strictEqual(events.length, 5);
  assert.ok(!JSON.stringify(events).includes('Maria'));
});

test('track never throws on bad input or store failure', async () => {
  assert.strictEqual(await analytics.track('Bad Event!', {}, fakeStore()), false);
  const boom = { putJson: async () => { throw new Error('down'); } };
  assert.strictEqual(await analytics.track('signup', { tenant_id: 'x' }, boom), false);
});

test('funnel html renders plain labels', () => {
  const html = analytics.renderFunnelHtml([
    { key: 'signup', label: 'Signed up', count: 10, pct_of_signup: 100 },
    { key: 'paid', label: 'Paying', count: 3, pct_of_signup: 30 },
  ]);
  assert.ok(html.includes('Signed up') && html.includes('Paying') && html.includes('30%'));
});
