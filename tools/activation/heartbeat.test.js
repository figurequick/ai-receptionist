// Per-cron heartbeat keys: a frequent writer (sms-recovery, every 5 min)
// must not clobber an hourly writer (review-requests). The old shared
// read-modify-write blob lost hourly keys under eventually-consistent reads.
const test = require('node:test');
const assert = require('node:assert');
const { writeHeartbeat, readHeartbeats, keyFor, LEGACY_KEY } = require('../../netlify/lib/heartbeat');

function fakeStore() {
  const data = new Map();
  return {
    data,
    getJson: async (key, fallback) => (data.has(key) ? structuredClone(data.get(key)) : fallback),
    putJson: async (key, value) => { data.set(key, structuredClone(value)); },
  };
}

test('frequent writer cannot clobber hourly heartbeat', async () => {
  const store = fakeStore();
  const t0 = Date.parse('2026-12-30T12:00:00.000Z');
  await writeHeartbeat('review-requests', t0, store);
  // sms-recovery writes 12 times over the next hour
  for (let i = 1; i <= 12; i++) await writeHeartbeat('sms-recovery', t0 + i * 5 * 60e3, store);
  await writeHeartbeat('followup-sequence', t0 + 30 * 60e3, store);

  const beats = await readHeartbeats(['sms-recovery', 'followup-sequence', 'review-requests'], store);
  assert.strictEqual(beats['review-requests'], new Date(t0).toISOString());
  assert.strictEqual(beats['followup-sequence'], new Date(t0 + 30 * 60e3).toISOString());
  assert.strictEqual(beats['sms-recovery'], new Date(t0 + 60 * 60e3).toISOString());
  // each cron owns exactly one key; legacy shared record never written
  assert.ok(store.data.has(keyFor('review-requests')));
  assert.ok(!store.data.has(LEGACY_KEY));
});

test('watchdog falls back to legacy shared record, newest wins', async () => {
  const store = fakeStore();
  const t0 = Date.parse('2026-12-30T12:00:00.000Z');
  await store.putJson(LEGACY_KEY, {
    'review-requests': new Date(t0).toISOString(),
    'sms-recovery': new Date(t0).toISOString(),
  });
  await writeHeartbeat('sms-recovery', t0 + 5 * 60e3, store);
  const beats = await readHeartbeats(['sms-recovery', 'review-requests', 'weekly-report'], store);
  assert.strictEqual(beats['review-requests'], new Date(t0).toISOString()); // legacy fallback
  assert.strictEqual(beats['sms-recovery'], new Date(t0 + 5 * 60e3).toISOString()); // own key newer
  assert.strictEqual(beats['weekly-report'], undefined); // absent stays absent -> stale alert
});
