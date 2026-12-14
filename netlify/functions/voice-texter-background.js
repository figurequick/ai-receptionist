// Background worker for the voice text-back. Netlify background functions run up to 15
// minutes detached — the voice webhook (twilio-voice.js) invokes this and returns TwiML
// immediately, so the caller hears the greeting instantly instead of waiting through
// AI think time in silence. Silence on a answered call reads as "broken" and costs leads.
const { sendSms, withOptOut, missedCallSmsEnabled } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');

exports.handler = async (event) => {
  // internal-only: shared secret, since Twilio signature validation can't apply here
  const secret = process.env.INTERNAL_WEBHOOK_SECRET;
  const params = new URLSearchParams(event.body || '');
  if (!secret || params.get('secret') !== secret) {
    return { statusCode: 403, body: 'forbidden' };
  }
  const caller = params.get('caller') || '';
  const toNumber = params.get('toNumber') || '';
  const clientId = params.get('clientId') || '';
  const callSid = params.get('callSid') || '';
  if (!caller || !toNumber || !clientId) return { statusCode: 400, body: 'missing params' };

  const client = await getClientByNumber(toNumber);
  if (!client || client.id !== clientId) return { statusCode: 404, body: 'no client' };
  if (!missedCallSmsEnabled(client)) return { statusCode: 200, body: 'missed-call sms disabled' };

  const now = new Date().toISOString();
  let convo = await getConvo(client.id, caller);
  if (convo && convo.status === 'closed') {
    if (mailEnabled() && client.owner_email) {
      await send({
        to: client.owner_email,
        subject: `Missed call from opted-out/closed contact — ${caller}`,
        text: `A customer called ${client.business_name}, but their conversation thread is closed (they opted out or the conversation ended). The system did NOT text them. Please call them back personally if appropriate.\n\nCustomer: ${caller}`
      });
    }
    return { statusCode: 200, body: 'closed thread — owner notified, no text' };
  }
  if (!convo) {
    convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
  }
  // Repeat callers whose thread has been quiet >5min still get a fresh opener —
  // the caller-facing gate in twilio-voice.js applies the same threshold.
  const lastOut = [...convo.messages].reverse().find(m => m.direction === 'out' && !m.failed);
  const quietMs = lastOut ? Date.now() - Date.parse(lastOut.at) : Infinity;
  if (convo.messages.length && quietMs <= 5 * 60e3) return { statusCode: 200, body: 'active conversation — no opener needed' };
  // Double-fire guard: a customer who hangs up and calls right back (or a carrier retry)
  // spawns a second invocation while the first is still inside think() — both used to pass
  // the empty-conversation check and the customer got two identical openers. Claim the
  // opener synchronously BEFORE the seconds-long think; the lock expires in 90s so a
  // crashed worker never permanently suppresses the text-back.
  // The lock blocks only OTHER calls: a retry of THIS invocation carries the same CallSid
  // and must be let through — otherwise a worker crash after claiming converts Netlify's
  // automatic retry into silent suppression of the text-back (the opposite of the intent).
  const pendingAge = convo.opener_pending_at ? Date.now() - Date.parse(convo.opener_pending_at) : Infinity;
  const sameCall = !!(callSid && convo.opener_call_sid && convo.opener_call_sid === callSid);
  if (pendingAge < 90e3 && !sameCall) return { statusCode: 200, body: 'opener already in flight' };
  convo.opener_pending_at = now;
  convo.opener_call_sid = callSid || convo.opener_call_sid || null;
  await saveConvo(client.id, caller, convo);

  let firstText;
  try {
    const brain = await think(client, convo, '(customer just called and we could not answer — open the conversation)');
    firstText = brain.reply || `Hi, this is ${client.business_name} — sorry we missed your call! What can we help you with?`;
  } catch (e) {
    console.error('voice think() failed, using fallback opener', e);
    firstText = `Hi, this is ${client.business_name} — sorry we missed your call! What can we help you with?`;
  }

  firstText = withOptOut(convo, firstText, client);
  // If the text-back itself fails to send, the customer is heading toward silence —
  // the one unforgivable outcome. Escalate straight to the owner so a HUMAN fills the gap.
  let sent = { ok: false };
  try { sent = await sendSms(toNumber, caller, firstText); } catch (e) { console.error('voice text-back threw', e); }
  if (!sent || sent.ok === false) {
    console.error('TEXT-BACK FAILED for caller', caller);
    try { require('../lib/metrics').incr({ degraded_events: 1 }); } catch (e) {}
    if (client.owner_phone) {
      try { await sendSms(toNumber, client.owner_phone, `URGENT: the automatic text-back to ${caller} FAILED to send. They just called and got nothing — call them back yourself RIGHT NOW.`); } catch (e) { console.error('owner escalation also failed', e); }
    }
  }
  convo.messages.push({ direction: 'out', body: firstText, at: now, auto: true, ...(callSid ? { call_sid: callSid } : {}), ...(!sent || sent.ok === false ? { failed: true } : {}) });
  delete convo.opener_pending_at;
  delete convo.opener_call_sid;
  await saveConvo(client.id, caller, convo);

  // Alert the owner that a call was missed and the system engaged.
  if (mailEnabled() && client.owner_email) {
    await send({
      to: client.owner_email,
      subject: `Missed call answered — ${caller}`,
      text: `A customer called ${client.business_name} at ${now} and nobody picked up.\n\nThe system texted them within seconds and is qualifying the job now. You'll get another alert the moment they're qualified or need you.\n\nCustomer: ${caller}`
    });
  }
  return { statusCode: 200, body: 'ok' };
};
