// Every 5 minutes: any owner alert still undelivered 5 minutes after sending gets
// escalated — ops email always; a VOICE CALL to the owner only when the tier
// earns it (emergency always; business/urgent unless paused or reminders
// are off; routine, morning summary and test alerts never ring the owner).
// Rationale: carrier-filtered owner alerts are invisible in aggregate metrics when a
// single customer is affected; one filtered alert on a hot lead reads as product failure.
const { getJson, putJson, deleteKey, getConvo } = require('../lib/store');
const { formatPhone } = require('../lib/phone');
const ladder = require('../lib/alert-ladder');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { fetchWithTimeout } = require('../lib/http');
const { writeHeartbeat } = require('../lib/heartbeat');
const { logError } = require('../lib/errors');

const MAX_AGE_MS = 5 * 60e3;
const EXPIRE_MS = 24 * 3600e3; // pending records older than a day are carrier-lost; stop watching them
const OWNER_EMAIL = process.env.OWNER_ALERT_EMAIL || '';

// Should an undelivered alert ring the owner? Plain rules, calm by default.
function voiceDecision(rec = {}, client = null, now = new Date()) {
  const emergency = rec.tier === 'emergency' ||
    String(rec.urgency).toLowerCase() === 'emergency';
  if (emergency) return { voice: true, emergency: true, reason: 'emergency' };
  const quietKinds = ['morning-digest', 'test-alert', 'trial-reminder'];
  if (quietKinds.includes(rec.kind) || rec.tier === 'routine_after_hours') {
    return { voice: false, emergency: false, reason: 'routine' };
  }
  if (client && ladder.isPaused(client, now)) {
    return { voice: false, emergency: false, reason: 'paused' };
  }
  if (client && !ladder.settings(client).escalation_enabled) {
    return { voice: false, emergency: false, reason: 'reminders_off' };
  }
  return { voice: true, emergency: false, reason: rec.tier || 'undelivered' };
}

async function placeEscalationCall(fromNumber, toNumber, businessName, accountSid, emergency = true) {
  const sid = accountSid || process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) return { ok: false };
  const auth = Buffer.from(sid + ':' + token).toString('base64');
  const say = emergency
    ? `This is Trade Toolsmith with an emergency lead alert for ${businessName || 'your business'}. A customer is waiting right now. Check your lead board and call them back immediately.`
    : `This is Trade Toolsmith. A lead alert text for ${businessName || 'your business'} did not get through. A customer may be waiting. Check your lead board when you can.`;
  const twimlBody = `<Response><Say voice="alice">${say.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</Say></Response>`;
  const r = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + auth, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: fromNumber, To: toNumber, Twiml: twimlBody }).toString()
  }, 8000);
  return { ok: r.ok };
}

async function run() {
  try { await writeHeartbeat('alert-escalation'); } catch (e) {}
  try {
    const { getStore } = require('@netlify/blobs');
    let store;
    try { store = getStore('lead-response'); } catch (e) {
      store = getStore({ name: 'lead-response', siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_API_TOKEN });
    }
    const listed = await store.list({ prefix: 'alert-pending/' });
    const keys = (listed.blobs || []).map(b => b.key);
    let escalated = 0, expired = 0;
    for (const key of keys) {
      const rec = await getJson(key, null);
      if (!rec || !rec.at) { await deleteKey(key); continue; }
      const age = Date.now() - Date.parse(rec.at);
      if (age > EXPIRE_MS) { await deleteKey(key); expired++; continue; }
      if (age < MAX_AGE_MS || rec.escalated_at) continue;
      // Emergency delivered but unseen 5 min: voice-escalate unless
      // passive ack (board open / callback) already stood it down.
      if (rec.tier === 'emergency' && rec.delivered_at && rec.client_id && rec.customer_phone) {
        const convo = await getConvo(rec.client_id, rec.customer_phone);
        const ack = convo && ladder.passiveAck({ ...convo, alert_delivered_at: null });
        if (ack) { await deleteKey(key); continue; }
      }

      // Escalate: email configured ops address + voice call to the owner using tenant subaccount when set.
      let emailOk = false;
      let callOk = false;
      const client = rec.client_id ? await getJson(`clients/${rec.client_id}`, null) : null;
      if (mailEnabled() && OWNER_EMAIL) {
        try {
          await send({
            to: OWNER_EMAIL,
            subject: `ALERT UNDELIVERED — ${rec.business_name || rec.client_id} owner alert never arrived`,
            text: `An owner alert text sent ${Math.round(age / 60e3)} minutes ago was never confirmed delivered by the carrier.\n\nClient: ${rec.business_name || rec.client_id}\nOwner phone: ${formatPhone(rec.owner_phone)}\nCustomer waiting: ${formatPhone(rec.customer_phone) || 'unknown'}\nKind: ${rec.kind}\n\nIf this repeats, the owner's carrier is filtering the system number — consider whitelisting instructions or a number change.`
          });
          emailOk = true;
        } catch (e) { console.error('escalation email failed', e); }
      }
      const decision = voiceDecision(rec, client);
      if (decision.voice && rec.owner_phone && rec.twilio_number) {
        try {
          const callRes = await placeEscalationCall(rec.twilio_number, rec.owner_phone, rec.business_name, client && client.twilio_subaccount_sid, decision.emergency);
          callOk = !!(callRes && callRes.ok);
        } catch (e) { console.error('escalation call failed', e); }
        const oncall = client && ladder.settings(client).oncall_phone;
        if (oncall && oncall !== ladder.normalizePhone(rec.owner_phone)) {
          try {
            const r2 = await placeEscalationCall(rec.twilio_number, oncall, rec.business_name, client.twilio_subaccount_sid, decision.emergency);
            callOk = callOk || !!(r2 && r2.ok);
          } catch (e) { console.error('oncall escalation call failed', e); }
        }
      }
      // Voice deliberately skipped counts as handled — do not retry a
      // routine alert every 5 minutes hoping to ring someone.
      if (emailOk || callOk || !decision.voice) {
        rec.voice_decision = decision.reason;
        rec.escalated_at = new Date().toISOString();
        await putJson(key, rec);
        escalated++;
      } else {
        console.error('escalation failed on all channels; will retry', key);
      }
    }
    return new Response(`escalated ${escalated}, expired ${expired}`);
  } catch (e) {
    logError('alert-escalation error', e);
    return new Response('error', { status: 500 });
  }
}

exports.handler = run;
exports.config = { schedule: '*/5 * * * *' };
exports.voiceDecision = voiceDecision;
