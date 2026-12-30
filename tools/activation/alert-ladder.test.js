const test = require('node:test');
const assert = require('node:assert');
const ladder = require('../../netlify/lib/alert-ladder');
const { nudgeAlertSms } = require('../../netlify/lib/alerts');

const client = { timezone: 'America/Chicago' };
// 2026-12-30 Wed. 14:00Z = 8am CST business; 08:00Z = 2am CST after hours.
const biz = new Date('2026-12-30T15:00:00Z');
const night = new Date('2026-12-30T08:00:00Z');

test('tiers: emergency always, urgent night 1 text, routine night digest', () => {
  assert.strictEqual(ladder.initialPlan(client, 'emergency', night).sms, true);
  assert.strictEqual(ladder.initialPlan(client, 'emergency', night).voice_escalation_min, 5);
  const urgent = ladder.initialPlan(client, 'urgent', night);
  assert.deepStrictEqual([urgent.tier, urgent.sms, urgent.nudge_at_min], ['urgent_after_hours', true, []]);
  const routine = ladder.initialPlan(client, 'routine', night);
  assert.deepStrictEqual([routine.tier, routine.sms, routine.digest, routine.email], ['routine_after_hours', false, true, true]);
  assert.deepStrictEqual(ladder.initialPlan(client, 'routine', biz).nudge_at_min, [5, 15, 30]);
});

test('business ladder 5/15/30, pauses overnight, passive ack stops', () => {
  const base = { owner_alerted: true, qualified_at: biz.toISOString(), alert_tier: 'business', urgency: 'routine' };
  assert.strictEqual(ladder.nudgeDue(client, base, new Date(biz.getTime() + 4 * 60e3)), null);
  assert.strictEqual(ladder.nudgeDue(client, base, new Date(biz.getTime() + 5 * 60e3)).stage, 0);
  assert.strictEqual(ladder.nudgeDue(client, { ...base, nudge_count: 1 }, new Date(biz.getTime() + 15 * 60e3)).stage, 1);
  assert.strictEqual(ladder.nudgeDue(client, { ...base, nudge_count: 2 }, new Date(biz.getTime() + 30 * 60e3)).action, 'nudge_email');
  assert.strictEqual(ladder.nudgeDue(client, { ...base, nudge_count: 3 }, new Date(biz.getTime() + 60 * 60e3)), null);
  const opened = { ...base, board_opened_at: new Date(biz.getTime() + 60e3).toISOString() };
  assert.strictEqual(ladder.nudgeDue(client, opened, new Date(biz.getTime() + 30 * 60e3)), null);
  const called = { ...base, callback_detected_at: new Date(biz.getTime() + 60e3).toISOString() };
  assert.strictEqual(ladder.nudgeDue(client, called, new Date(biz.getTime() + 30 * 60e3)), null);
});

test('urgent after-hours: silent till morning, one nudge; routine digest 7am', () => {
  const urgent = { owner_alerted: true, qualified_at: night.toISOString(), alert_tier: 'urgent_after_hours' };
  assert.strictEqual(ladder.nudgeDue(client, urgent, new Date('2026-12-30T10:00:00Z')), null);
  assert.strictEqual(ladder.nudgeDue(client, urgent, biz).action, 'morning_nudge');
  const routine = { owner_alerted: true, qualified_at: night.toISOString(), alert_tier: 'routine_after_hours', digest_pending: true };
  assert.strictEqual(ladder.digestDue(client, [routine], new Date('2026-12-30T12:00:00Z')), null); // 6am CST
  assert.strictEqual(ladder.digestDue(client, [routine], new Date('2026-12-30T13:00:00Z')).length, 1); // 7am CST
  assert.match(ladder.digestSms(3, 'https://tradetoolsmith.com/b/x'), /Handled overnight: 3 leads saved/);
});

test('delivery does not stand down emergency; per-shop settings honored', () => {
  const em = { qualified_at: night.toISOString(), alert_tier: 'emergency', alert_delivered_at: night.toISOString() };
  assert.strictEqual(ladder.passiveAck(em), null);
  const custom = { timezone: 'America/Chicago', alert_settings: { business_start_hour: 6, digest_hour: 6, escalation_enabled: false } };
  assert.strictEqual(ladder.isBusinessHours(custom, new Date('2026-12-30T13:00:00Z')), true); // 7am CST
  assert.strictEqual(ladder.initialPlan(custom, 'emergency', night).voice_escalation_min, null);
});

test('nudge SMS: no ack link, board only, one segment', () => {
  const sms = nudgeAlertSms({ who: 'Maria Gonzalez', job: 'Burst pipe', mins: 15, phone: '+13185550142', board: 'tradetoolsmith.com/b/abc' });
  assert.ok(!/ack|On it/i.test(sms));
  assert.ok(sms.length <= 160, sms);
});

test('advanced: pause holds non-emergency, emergency locked on', () => {
  const paused = { timezone: 'America/Chicago', alert_settings: { pause_until: '2026-12-31T00:00:00Z', oncall_phone: '3185550142' } };
  assert.strictEqual(ladder.isPaused(paused, night), true);
  assert.strictEqual(ladder.initialPlan(paused, 'urgent', biz).sms, false);
  assert.strictEqual(ladder.initialPlan(paused, 'emergency', night).sms, true);
  assert.strictEqual(ladder.settings(paused).oncall_phone, '+13185550142');
  const convo = { owner_alerted: true, qualified_at: biz.toISOString(), alert_tier: 'business' };
  assert.strictEqual(ladder.nudgeDue(paused, convo, new Date(biz.getTime() + 30 * 60e3)), null);
  assert.strictEqual(ladder.digestDue(paused, [{ digest_pending: true }], biz), null);
});

test('advanced: missed-call tier gating + history summary', () => {
  assert.strictEqual(ladder.missedCallPlan(client, night).sms, false);
  assert.strictEqual(ladder.missedCallPlan(client, biz).sms, true);
  const off = { timezone: 'America/Chicago', alert_settings: { missed_call_tier_gating: false } };
  assert.strictEqual(ladder.missedCallPlan(off, night).sms, true);
  const h = ladder.historySummary([
    { owner_alerted: true, qualified_at: biz.toISOString(), board_opened_at: new Date(biz.getTime() + 4 * 60e3).toISOString() },
    { owner_alerted: true, qualified_at: biz.toISOString() }
  ]);
  assert.deepStrictEqual(h, { alerted: 2, seen: 1, median_ack_min: 4 });
});

test('team fan-out recipients: deduped, owner and backup excluded', () => {
  const c = { owner_phone: '3185550144', owner_email: 'sam@bayou.example',
    notification_phone: '(318) 555-0143', notification_email: 'office@bayou.example',
    alert_settings: { oncall_phone: '3185550142' },
    team_members: [
      { name: 'Jo', notify: true, phone: '3185550142', email: 'jo@bayou.example' },
      { name: 'Pat', notify: true, phone: '3185550141' },
      { name: 'Sam', notify: true, phone: '3185550144', email: 'sam@bayou.example' },
      { name: 'No', notify: false, phone: '3185550140' }
    ] };
  const r = ladder.extraRecipients(c);
  assert.deepStrictEqual(r.phones, ['+13185550143', '+13185550141']);
  assert.deepStrictEqual(r.emails, ['office@bayou.example', 'jo@bayou.example']);
});

test('robocall levels: alerting only, emergency never quieted by strict', () => {
  assert.deepStrictEqual(ladder.spamDecision({}, { isSpam: true }).saveLead, false);
  const light = ladder.spamDecision({ spam_level: 'low' }, { isSpam: true });
  assert.deepStrictEqual([light.saveLead, light.sms, light.email, light.digest], [true, false, true, true]);
  const strict = ladder.spamDecision({ spam_level: 'strict' }, { urgency: 'routine', durationSec: 9 });
  assert.deepStrictEqual([strict.saveLead, strict.sms, strict.email], [true, false, true]);
  assert.strictEqual(ladder.spamDecision({ spam_level: 'strict' }, { urgency: 'emergency', durationSec: 9 }).sms, true);
  assert.strictEqual(ladder.spamDecision({ spam_level: 'strict' }, { urgency: 'routine', job: 'Leak', durationSec: 9 }).sms, true);
  assert.strictEqual(ladder.settings({ alert_settings: { business_end_hour: 24 } }).business_end_hour, 24);
  assert.strictEqual(ladder.isBusinessHours({ timezone: 'America/Chicago', alert_settings: { business_days: [0,1,2,3,4,5,6], business_start_hour: 0, business_end_hour: 24 } }, night), true);
});

test('settings UI: presets, search, meter, plain Spanish note', () => {
  const html = require('fs').readFileSync(require('path').join(__dirname, '../../site/account.html'), 'utf8');
  for (const needle of ['data-preset="solo"', 'data-preset="team"', 'data-preset="always"', 'id="settings-search"', 'id="setup-meter-fill"', '#alert-pause{', 'Spanish answers are being turned on shop by shop']) {
    assert.ok(html.includes(needle), needle);
  }
});

test('reminders off gates nudges, emergency exempt; morning summary wording', () => {
  const off = { timezone: 'America/Chicago', alert_settings: { escalation_enabled: false } };
  const business = { owner_alerted: true, qualified_at: biz.toISOString(), alert_tier: 'business', urgency: 'routine' };
  assert.strictEqual(ladder.nudgeDue(off, business, new Date(biz.getTime() + 30 * 60e3)), null);
  const urgent = { owner_alerted: true, qualified_at: night.toISOString(), alert_tier: 'urgent_after_hours', urgency: 'urgent' };
  assert.strictEqual(ladder.nudgeDue(off, urgent, biz), null);
  const emergency = { owner_alerted: true, qualified_at: night.toISOString(), alert_tier: 'emergency', urgency: 'emergency' };
  assert.strictEqual(ladder.nudgeDue(off, emergency, new Date(night.getTime() + 5 * 60e3)).stage, 0);
  assert.match(ladder.digestSms(1, ''), /^Handled overnight: 1 lead saved$/);
});
