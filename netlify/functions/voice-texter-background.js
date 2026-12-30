// Background worker for the consented voice-call confirmation text.
const { sendSms, withOptOut, missedCallSmsEnabled } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { sendOwnerAlert, missedCallTextBack, confirmationText, needsYouSms } = require('../lib/alerts');
const { boardShortUrl } = require('../lib/links');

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
  const convo = await getConvo(client.id, caller);
  if (!convo || !convo.sms_consent || !convo.sms_consent.call_sid ||
      convo.sms_consent.call_sid !== callSid) {
    return { statusCode: 200, body: 'no consent' };
  }
  if (!missedCallSmsEnabled(client)) return { statusCode: 200, body: 'missed-call sms disabled' };

  const now = new Date().toISOString();
  if (convo.status === 'closed') return { statusCode: 200, body: 'closed thread — no text' };

  const lastOut = [...convo.messages].reverse().find(m => m.direction === 'out' && !m.failed);
  const quietMs = lastOut ? Date.now() - Date.parse(lastOut.at) : Infinity;
  if (convo.messages.length && quietMs <= 5 * 60e3) return { statusCode: 200, body: 'active conversation — no opener needed' };

  const pendingAge = convo.opener_pending_at ? Date.now() - Date.parse(convo.opener_pending_at) : Infinity;
  const sameCall = !!(callSid && convo.opener_call_sid && convo.opener_call_sid === callSid);
  if (pendingAge < 90e3 && !sameCall) return { statusCode: 200, body: 'opener already in flight' };
  convo.opener_pending_at = now;
  convo.opener_call_sid = callSid || convo.opener_call_sid || null;
  await saveConvo(client.id, caller, convo);

  const rawJob = String(convo.service || '').trim().replace(/[.!?,;:\s]+$/g, '');
  // This text only goes out on recorded consent (checked above), so the
  // shop's booking link can ride along when they have set one. It is an
  // invitation to pick a time, never a claim that anything is booked.
  const bookingLink = client.booking_enabled === true && /^https:\/\/[^\s"'<>]+$/i.test(String(client.booking_link || ''))
    ? String(client.booking_link).trim().slice(0, 300) : '';
  const baseText = convo.sms_consent.method === 'verbal-ai'
    ? confirmationText(client.business_name, rawJob)
    : missedCallTextBack(client.business_name);
  const firstText = withOptOut(convo,
    bookingLink ? `${baseText}\nWant to pick a time? Book here: ${bookingLink}` : baseText, client);
  // If the text-back itself fails to send, the customer is heading toward silence —
  // the one unforgivable outcome. Escalate straight to the owner so a HUMAN fills the gap.
  let sent = { ok: false };
  try { sent = await sendSms(toNumber, caller, firstText); } catch (e) { console.error('voice text-back threw', e); }
  if (!sent || sent.ok === false) {
    console.error('TEXT-BACK FAILED for caller', caller);
    try { require('../lib/metrics').incr({ degraded_events: 1 }); } catch (e) {}
    if (client.owner_phone) {
      try { await sendOwnerAlert(Object.assign({}, client, { twilio_number: toNumber }), needsYouSms({ heading: 'URGENT', who: caller, detail: 'Text-back FAILED - call them now', phone: caller, board: boardShortUrl(client) }), { kind: 'text-back-failed', customer_phone: caller }); } catch (e) { console.error('owner escalation also failed', e); }
    }
  }
  convo.messages.push({ direction: 'out', body: firstText, at: now, auto: true, ...(callSid ? { call_sid: callSid } : {}), ...(!sent || sent.ok === false ? { failed: true } : {}) });
  delete convo.opener_pending_at;
  delete convo.opener_call_sid;
  await saveConvo(client.id, caller, convo);

  return { statusCode: 200, body: 'ok' };
};
