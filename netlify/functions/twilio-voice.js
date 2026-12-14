// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting and offers explicit keypad consent for a text.
const { twiml, xmlEscape, validSignature, missedCallSmsEnabled } = require('../lib/twilio');
const { sendOwnerAlert } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');

exports.handler = async (event) => {
  if (!validSignature(event)) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const caller = params.get('From') || '';
  const toNumber = params.get('To') || params.get('Called') || '';
  const callSid = params.get('CallSid') || '';

  // Dedup retried voice webhooks — a retry must not re-send the opening text or owner alerts.
  if (callSid) {
    const { getJson, putJson } = require('../lib/store');
    const seenKey = 'voice-seen/' + callSid;
    if (await getJson(seenKey, null)) {
      console.log('duplicate voice delivery suppressed', callSid);
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Hangup/>') };
    }
    await putJson(seenKey, { at: new Date().toISOString() });
  }

  try { require('../lib/metrics').voiceEvent(); } catch (e) {}
  const client = await getClientByNumber(toNumber);

  if (!client) {
    console.error('no client for number', toNumber);
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(`<Say voice="Google.en-US-Neural2-F">Thanks for calling. Please try again in a moment.</Say><Hangup/>`) };
  }

  const now = new Date().toISOString();
  let convo = await getConvo(client.id, caller);
  if (!convo) {
    convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  const missedCallSms = missedCallSmsEnabled(client);
  const alertBody = missedCallSms
    ? `Missed call from ${caller} to ${client.business_name}. Please call them back.`
    : `Missed call from ${caller} to ${client.business_name}. Automatic text-back is OFF — please call them back.`;
  convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: callSid, voice_only: true });
  await saveConvo(client.id, caller, convo);
  if (client.owner_phone) {
    try {
      await sendOwnerAlert(
        Object.assign({}, client, { twilio_number: toNumber }),
        alertBody,
        { kind: 'missed-call', customer_phone: caller }
      );
    } catch (e) { console.error('missed call owner alert failed', e); }
  }
  if (mailEnabled() && client.owner_email) {
    try {
      await send({
        to: client.owner_email,
        subject: `Missed call — ${caller}`,
        text: missedCallSms
          ? alertBody
          : `A customer called ${client.business_name} and nobody picked up. Automatic text-back is OFF — please call them back.\n\nCustomer: ${caller}`
      });
    } catch (e) { console.error('missed call email failed', e); }
  }

  const greeting = `Hi, thanks for calling ${client.business_name}! We're on a job right now and can't pick up.`;

  const action = `/.netlify/functions/twilio-voice-action`;
  const prompt = missedCallSms
    ? `To get a text from ${client.business_name} about this call, press 2. We'll only text about your request. Message frequency varies, and message and data rates may apply. Reply HELP for help or STOP to opt out. Terms and privacy are at tradetoolsmith dot com slash S M S. Or, in one sentence, tell me what's going on and I'll pass it to the team. If this is an emergency, press 1.`
    : `In one sentence, tell me what's going on and I'll make sure the right person sees it right now. If this is an emergency, press 1 and I'll try to connect you immediately.`;
  const body = twiml(
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(greeting)}</Say>` +
    `<Gather input="speech dtmf" numDigits="1" action="${action}" method="POST" speechTimeout="3" timeout="6" speechModel="phone_call">` +
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(prompt)}</Say>` +
    `</Gather>` +
    `<Say voice="Google.en-US-Neural2-F">No problem — we'll make sure the team knows you called.</Say><Hangup/>`
  );
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
