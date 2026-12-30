// Tiered passive-ack alert ladder. Contractor never replies, never taps an
// ack link: opening the board, calling back, or carrier delivery stands the
// ladder down. After hours only emergencies break through repeatedly.
const DEFAULTS = {
  business_start_hour: 8, business_end_hour: 17,
  business_days: [1, 2, 3, 4, 5], // Mon-Fri, JS weekday
  digest_hour: 7, escalation_enabled: true,
  oncall_phone: '', pause_until: null, missed_call_tier_gating: true
};
function normalizePhone(v) {
  const d = String(v || '').replace(/\D/g, '');
  if (d.length === 10) return '+1' + d;
  if (d.length === 11 && d[0] === '1') return '+' + d;
  return '';
}
function settings(client = {}) {
  const s = client.alert_settings || {};
  const tz = s.timezone || client.timezone ||
    (client.voice_profile && client.voice_profile.timezone) || 'America/Chicago';
  const hour = (v, d) => Number.isInteger(v) && v >= 0 && v <= 23 ? v : d;
  return {
    business_start_hour: hour(s.business_start_hour, DEFAULTS.business_start_hour),
    business_end_hour: Number.isInteger(s.business_end_hour) && s.business_end_hour >= 1 && s.business_end_hour <= 24 ? s.business_end_hour : DEFAULTS.business_end_hour,
    business_days: Array.isArray(s.business_days) && s.business_days.length
      ? s.business_days.filter(d => Number.isInteger(d) && d >= 0 && d <= 6)
      : DEFAULTS.business_days,
    digest_hour: hour(s.digest_hour, DEFAULTS.digest_hour),
    escalation_enabled: s.escalation_enabled !== false,
    oncall_phone: normalizePhone(s.oncall_phone),
    pause_until: s.pause_until && !Number.isNaN(Date.parse(s.pause_until))
      ? new Date(s.pause_until).toISOString() : null,
    missed_call_tier_gating: s.missed_call_tier_gating !== false,
    timezone: tz
  };
}
function localParts(date, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone, weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23'
    }).formatToParts(date);
    const get = t => parts.find(p => p.type === t).value;
    const days = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
    return { day: days[get('weekday')], hour: Number(get('hour')) % 24, minute: Number(get('minute')) };
  } catch (e) {
    return { day: date.getUTCDay(), hour: date.getUTCHours(), minute: date.getUTCMinutes() };
  }
}
function isBusinessHours(client, date = new Date()) {
  const s = settings(client), p = localParts(date, s.timezone);
  return s.business_days.includes(p.day) &&
    p.hour >= s.business_start_hour && p.hour < s.business_end_hour;
}
function isPaused(client, date = new Date()) {
  const until = settings(client).pause_until;
  return !!until && Date.parse(until) > date.getTime();
}
function tierFor(client, urgency, date = new Date()) {
  if (String(urgency).toLowerCase() === 'emergency') return 'emergency';
  if (isBusinessHours(client, date)) return 'business';
  return String(urgency).toLowerCase() === 'urgent' ? 'urgent_after_hours' : 'routine_after_hours';
}
// Initial alert decision. Email + board always (paper trail); SMS by tier.
function initialPlan(client, urgency, date = new Date()) {
  const tier = tierFor(client, urgency, date);
  const paused = isPaused(client, date) && tier !== 'emergency';
  return {
    tier, email: true, board: true, paused,
    sms: !paused && tier !== 'routine_after_hours',
    digest: paused || tier === 'routine_after_hours',
    voice_escalation_min: tier === 'emergency' && settings(client).escalation_enabled ? 5 : null,
    nudge_at_min: tier === 'business' ? [5, 15, 30] : tier === 'emergency' ? [5, 15, 30] : []
  };
}
// Passive ack: any of these after the alert stands nudges down. Delivery
// alone does NOT stand down an emergency (delivered != seen); it does end
// delivery-escalation, handled in alert-escalation/sms-status.
function passiveAck(convo = {}) {
  const since = Date.parse(convo.qualified_at || 0) || 0;
  const fresh = v => v && Date.parse(v) >= since;
  if (fresh(convo.owner_ack_at)) return 'ack';
  if (fresh(convo.callback_detected_at)) return 'callback';
  if (fresh(convo.board_opened_at)) return 'board_open';
  if (fresh(convo.alert_delivered_at) && convo.alert_tier !== 'emergency' &&
      convo.alert_tier !== 'business') return 'delivered';
  return null;
}
// Next nudge action due, or null. Stage = nudge_count already sent.
function nudgeDue(client, convo = {}, now = new Date()) {
  if (!convo.owner_alerted || passiveAck(convo) || convo.outcome || convo.status === 'closed') return null;
  // Reminders off means reminders off — except a real emergency, which
  // always breaks through (same rule as pause).
  const isEmergency = convo.alert_tier === 'emergency' ||
    String(convo.urgency).toLowerCase() === 'emergency';
  if (!settings(client).escalation_enabled && !isEmergency) return null;
  if (isPaused(client, now) && convo.alert_tier !== 'emergency' &&
      String(convo.urgency).toLowerCase() !== 'emergency') return null;
  const qualifiedAt = Date.parse(convo.qualified_at || 0);
  if (!qualifiedAt) return null;
  const ageMin = (now - qualifiedAt) / 60e3;
  if (ageMin > 24 * 60) return null;
  const tier = convo.alert_tier || tierFor(client, convo.urgency, new Date(qualifiedAt));
  const stage = convo.nudge_count || 0;
  if (tier === 'emergency' || tier === 'business') {
    const at = [5, 15, 30][stage];
    if (at == null || ageMin < at) return null;
    // Business ladder pauses overnight; emergency never pauses.
    if (tier === 'business' && !isBusinessHours(client, now)) return null;
    return { action: stage === 2 ? 'nudge_email' : 'nudge', stage, tier, ageMin: Math.round(ageMin) };
  }
  if (tier === 'urgent_after_hours') {
    // One text already sent; silence until business opens, then one nudge.
    if (stage >= 1 || !isBusinessHours(client, now)) return null;
    return { action: 'morning_nudge', stage, tier, ageMin: Math.round(ageMin) };
  }
  return null; // routine_after_hours -> digest, never nudged
}
function digestDue(client, convos, now = new Date()) {
  const s = settings(client), p = localParts(now, s.timezone);
  if (isPaused(client, now)) return null;
  const pending = (convos || []).filter(c => c.digest_pending && !c.digest_sent_at && !passiveAck(c));
  if (!pending.length) return null;
  const due = s.business_days.includes(p.day) && p.hour >= s.digest_hour;
  return due ? pending : null;
}
// Morning summary names the lead to start with (urgent first, then longest
// waiting) so the owner knows the first call without opening the board.
// One GSM segment: the start-lead line is trimmed before the board link.
function digestSms(count, board, leads) {
  const lines = [`Handled overnight: ${count} lead${count === 1 ? '' : 's'} saved`];
  const pool = Array.isArray(leads) ? leads.filter(Boolean) : [];
  if (pool.length) {
    const rank = (c) => c.urgency === 'emergency' ? 0 : c.urgency === 'urgent' ? 1 : 2;
    const first = [...pool].sort((a, b) => rank(a) - rank(b) ||
      (Date.parse(a.created_at || a.qualified_at || '') || 0) - (Date.parse(b.created_at || b.qualified_at || '') || 0))[0];
    const { formatPhone } = require('./phone');
    const who = first.name && first.name !== first.customer_phone ? first.name : formatPhone(first.customer_phone || first.name || '');
    const job = first.service ? ` - ${first.service}` : '';
    if (who) lines.push(`Start with ${who}${job}`);
  }
  if (board) lines.push(`Board: ${String(board).replace(/^https:\/\//, '')}`);
  let text = lines.join('\n');
  while (text.length > 160 && lines.length > 1) {
    const i = lines.findIndex(l => l.startsWith('Start with'));
    if (i < 0 || lines[i].length <= 16) break;
    lines[i] = lines[i].slice(0, Math.max(13, lines[i].length - 8)) + '...';
    text = lines.join('\n');
  }
  return text.slice(0, 160);
}
// Missed call, unknown urgency: tier-gate like routine after hours when
// enabled (email+board+digest, no 2am text); pause holds it too.
// Emergencies are never gated — a missed call is not known-emergency, so
// voicemail/urgent paths keep their own immediate alert.
function missedCallPlan(client, date = new Date()) {
  const s = settings(client);
  if (isPaused(client, date)) return { sms: false, email: true, board: true, digest: true, reason: 'paused' };
  if (s.missed_call_tier_gating && !isBusinessHours(client, date)) {
    return { sms: false, email: true, board: true, digest: true, reason: 'after_hours' };
  }
  return { sms: true, email: true, board: true, digest: false, reason: 'business' };
}
// Alert history summary for account UI: counts + median ack minutes.
function historySummary(entries = []) {
  const ackMins = [];
  let alerted = 0;
  for (const e of entries) {
    const start = Date.parse(e.qualified_at || e.created_at || 0);
    if (!start || !e.owner_alerted) continue;
    alerted++;
    const acks = [e.owner_ack_at, e.board_opened_at, e.callback_detected_at]
      .map(v => Date.parse(v || 0)).filter(v => v >= start);
    if (acks.length) ackMins.push((Math.min(...acks) - start) / 60e3);
  }
  ackMins.sort((a, b) => a - b);
  const median = ackMins.length ? ackMins[Math.floor(ackMins.length / 2)] : null;
  return { alerted, seen: ackMins.length,
    median_ack_min: median == null ? null : Math.round(median * 10) / 10 };
}
// Extra people who also get lead alerts: second phone/email plus team
// members ticked "Text them leads". Owner excluded (already alerted first),
// backup person excluded (they get the 15-minute copy, not a double ping).
function extraRecipients(client = {}) {
  const ownerPhone = normalizePhone(client.owner_phone);
  const oncall = settings(client).oncall_phone;
  const phones = [];
  const addPhone = v => { const n = normalizePhone(v); if (n && n !== ownerPhone && n !== oncall && !phones.includes(n)) phones.push(n); };
  addPhone(client.notification_phone);
  for (const m of Array.isArray(client.team_members) ? client.team_members : []) {
    if (m && m.notify === true) addPhone(m.phone);
  }
  const ownerEmail = String(client.owner_email || '').trim().toLowerCase();
  const emails = [];
  const addEmail = v => { const e = String(v || '').trim().toLowerCase(); if (/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(e) && e !== ownerEmail && !emails.includes(e)) emails.push(e); };
  addEmail(client.notification_email);
  addEmail(client.lead_email);
  for (const m of Array.isArray(client.team_members) ? client.team_members : []) {
    if (m && m.notify === true) addEmail(m.email);
  }
  return { phones: phones.slice(0, 10), emails: emails.slice(0, 10) };
}
// Robocall level changes alerting only, never whether a real lead is kept.
// Emergency urgency is never quieted by the strict heuristic; only an
// explicit spam flag suppresses it, exactly as before this setting existed.
function spamDecision(client = {}, { isSpam = false, urgency = 'routine', job = '', name = '', durationSec = null } = {}) {
  const level = ['low', 'standard', 'strict'].includes(client.spam_level) ? client.spam_level : 'standard';
  if (isSpam) {
    // Light: keep it and email it (morning summary too), but never text.
    return level === 'low'
      ? { level, suspected: true, saveLead: true, sms: false, email: true, digest: true }
      : { level, suspected: true, saveLead: false, sms: false, email: false, digest: false };
  }
  const suspected = level === 'strict' && urgency !== 'emergency' &&
    !String(job || '').trim() && !String(name || '').trim() &&
    durationSec != null && durationSec < 20;
  // Strict + looks like a robocall: saved, emailed, morning summary, no text.
  return suspected
    ? { level, suspected: true, saveLead: true, sms: false, email: true, digest: true }
    : { level, suspected: false, saveLead: true, sms: true, email: true, digest: false };
}
module.exports = { DEFAULTS, settings, normalizePhone, localParts, isBusinessHours, isPaused, tierFor, initialPlan, passiveAck, nudgeDue, digestDue, digestSms, missedCallPlan, historySummary, extraRecipients, spamDecision };
