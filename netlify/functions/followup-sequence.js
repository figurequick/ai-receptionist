// Multi-touch follow-up engine. Runs every 30 minutes.
// When a customer conversation stalls without a booking, the system re-engages
// with natural, escalating check-ins at +2h, +24h and +72h after their last message.
//
// Guardrails (all hard requirements, none optional):
//  - Never follow up a closed, booked, or outcome-marked conversation
//  - Never follow up someone who has not replied at least once (no cold pestering)
//  - Never more than 3 follow-ups per conversation, ever
//  - Timing adapts to urgency: emergencies compress to +30min/+6h/+24h, flexible jobs relax
//  - Quiet hours 9pm-8am America/Chicago: due follow-ups wait for morning
//  - Every touch is one short human-sounding text, personalized with what they needed
//  - If the customer replies, the clock resets but the sequence position is kept
//  - Once the owner acknowledges the lead, the engine stands down permanently
//  - Anything ambiguous or handed off stays silent — the owner owns those
const store = require('../lib/store.js');
const twilio = require('../lib/twilio.js');

const { listClients, listConvos, saveConvo } = store;
const { sendSms } = twilio;

const HOUR = 3600e3;
// Timing adapts to urgency: an emergency gone quiet compresses (someone in trouble
// gets a fast check-in), routine quote conversations breathe a little longer.
const TOUCHES_BY_URGENCY = {
  emergency: [0.5 * HOUR, 6 * HOUR, 24 * HOUR],
  soon:      [2 * HOUR,   24 * HOUR, 72 * HOUR],
  flexible:  [4 * HOUR,   48 * HOUR, 96 * HOUR],
};
const DEFAULT_TOUCHES = TOUCHES_BY_URGENCY.soon;
const MAX_TOUCHES = 3;

// Respect each shop's configured timezone (fallback: America/Chicago).
function localHour(timeZone) {
  const tz = timeZone || 'America/Chicago';
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false });
    return parseInt(fmt.format(new Date()), 10);
  } catch {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hour12: false });
    return parseInt(fmt.format(new Date()), 10);
  }
}
function quietHours(timeZone) {
  const h = localHour(timeZone);
  return h >= 21 || h < 8;
}

function lastInboundAt(convo) {
  const ins = (convo.messages || []).filter(m => m.direction === 'in' && !m.voice_only);
  if (!ins.length) return 0;
  return Date.parse(ins[ins.length - 1].at || 0) || 0;
}
function lastFollowupAt(convo) {
  return Date.parse(convo.last_followup_at || 0) || 0;
}

function followupText(convo, client, n) {
  const name = convo.name ? ` ${convo.name}` : '';
  const svc = (convo.service || '').toLowerCase();
  const biz = client.business_name || 'us';
  if (n === 1) {
    return svc
      ? `Hi${name} — ${biz} again. Still happy to help with the ${svc}. Want the owner to give you a quick call?`
      : `Hi${name} — ${biz} again. Still happy to help — want the owner to give you a quick call?`;
  }
  if (n === 2) {
    const lead = client.business_name ? `${client.business_name} here — ` : '';
    return svc
      ? `Hi${name}, ${lead}just checking back about the ${svc}. If you still need it handled, reply here and we'll get you on the schedule.`
      : `Hi${name}, ${lead}just checking back. If you still need a hand with anything, reply here and we'll get you taken care of.`;
  }
  return `Hi${name} — last note from ${biz}. If the timing wasn't right, no worries at all. If you still need help, just reply and we'll jump on it.`;
}

async function run() {
  // heartbeat before anything else — proof of scheduler execution even in quiet hours
  try {
    const { getJson, putJson } = store;
    const beats = (await getJson('system/cron-heartbeats', {})) || {};
    beats['followup-sequence'] = new Date().toISOString();
    await putJson('system/cron-heartbeats', beats);
  } catch (e) { /* heartbeat must never block the engine */ }
  const clients = await listClients();
  let sent = 0, held = 0, skipped = 0;
  const report = [];
  for (const client of clients) {
    if (!client.twilio_number) continue;
    if (quietHours(client.voice_profile && client.voice_profile.timezone)) { held++; continue; }
    const convos = await listConvos(client.id);
    for (const convo of convos) {
      // hard exclusion rules
      if (convo.status !== 'active') { skipped++; continue; }
      if (convo.outcome) { skipped++; continue; }
      if (convo.handoff_alerted) { skipped++; continue; } // handed to the owner personally — never double-text
      if (convo.owner_ack_at) { skipped++; continue; } // owner tapped "I'm on it" — they own the conversation now
      if (!convo.written_consent_at) { skipped++; continue; }
      const inboundCount = (convo.messages || []).filter(m => m.direction === 'in' && !m.voice_only).length;
      if (!inboundCount) { skipped++; continue; } // never replied — no pestering

      const n = convo.followup_count || 0;
      if (n >= MAX_TOUCHES) { skipped++; continue; }
      const TOUCHES = TOUCHES_BY_URGENCY[convo.urgency] || DEFAULT_TOUCHES;

      // timing: due when last activity is older than the nth touch threshold,
      // measured from the customer's last inbound OR the previous follow-up, whichever is newer
      const base = Math.max(lastInboundAt(convo), lastFollowupAt(convo));
      if (!base) { skipped++; continue; }
      const elapsed = Date.now() - base;
      if (elapsed < TOUCHES[n]) { held++; continue; }

      // if the customer already booked or the convo naturally closed since, brain would have set status — double-check
      const body = followupText(convo, client, n + 1);
      try {
        const result = await sendSms(client.twilio_number, convo.customer_phone, body);
        if (!result || result.ok !== true) {
          throw new Error(`follow-up SMS not accepted${result && result.status ? ` (${result.status})` : ''}`);
        }
        convo.messages.push({ direction: 'out', body, at: new Date().toISOString(), auto: true, followup: n + 1 });
        convo.followup_count = n + 1;
        convo.last_followup_at = new Date().toISOString();
        await saveConvo(client.id, convo.customer_phone, convo);
        sent++;
        report.push(`${client.id}:${convo.customer_phone} touch${n + 1}`);
      } catch (e) {
        console.error('followup send failed', client.id, convo.customer_phone, e);
      }
    }
  }
  return new Response(JSON.stringify({ sent, held, skipped, report }));
};

// v1 classic format — required because Netlify cannot execute streaming-mode
// (v2) functions on a schedule; v1 handlers run in buffered mode.
exports.handler = run;
exports.config = { schedule: '*/30 * * * *' };
exports.followupText = followupText;
