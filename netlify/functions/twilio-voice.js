// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting, then triggers the text-back conversation.
const { twiml, xmlEscape, sendSms, validSignature, missedCallSmsEnabled } = require('../lib/twilio');
const { sendOwnerAlert } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');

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
  const isNew = !convo;
  if (!convo) {
    convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  const missedCallSms = missedCallSmsEnabled(client);
  if (!missedCallSms) {
    convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: callSid, voice_only: true });
    await saveConvo(client.id, caller, convo);
    if (client.owner_phone) {
      try {
        await sendOwnerAlert(
          Object.assign({}, client, { twilio_number: toNumber }),
          `Missed call from ${caller} to ${client.business_name}. Automatic text-back is OFF — please call them back.`,
          { kind: 'missed-call', customer_phone: caller }
        );
      } catch (e) { console.error('missed call owner alert failed', e); }
    }
    if (mailEnabled() && client.owner_email) {
      try {
        await send({
          to: client.owner_email,
          subject: `Missed call — ${caller}`,
          text: `A customer called ${client.business_name} and nobody picked up. Automatic text-back is OFF — please call them back.\n\nCustomer: ${caller}`
        });
      } catch (e) { console.error('missed call email failed', e); }
    }
  }

  // Greet: tell them we'll text right back, so the call doesn't feel dead.
  const greeting = missedCallSms
    ? client.voice_greeting ||
      `Hi, thanks for calling ${client.business_name}! We're on a job right now — hang tight and we'll text you back in just a few seconds.`
    : `Hi, thanks for calling ${client.business_name}! We're on a job right now and can't pick up.`;

  // Fire the text-back into the background worker and answer the caller IMMEDIATELY.
  // The old flow awaited think() + SMS + email before returning TwiML — the caller sat in
  // dead silence for 3-4 seconds, which reads as a broken call and hangs up. Now the
  // greeting starts in <300ms; the text-back arrives seconds later overlapped with the call.
  // Fire on first contact — but ALSO on repeat calls when the thread has gone quiet.
  // A prospect demoing twice, or a returning customer who calls instead of texting,
  // must still get the text-back; otherwise the call dead-ends and the lead is lost.
  // The 5-minute quiet threshold plus the worker's 90s rapid-redial lock together
  // prevent re-opener spam during an active back-and-forth.
  const lastOut = [...convo.messages].reverse().find(m => m.direction === 'out' && !m.failed);
  const quietMs = lastOut ? Date.now() - Date.parse(lastOut.at) : Infinity;
  if (missedCallSms && (!convo.messages.length || quietMs > 5 * 60e3)) {
    const secret = process.env.INTERNAL_WEBHOOK_SECRET || '';
    const workerUrl = 'https://tradetoolsmith.com/.netlify/functions/voice-texter-background';
    try {
      await fetch(workerUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ secret, caller, toNumber, clientId: client.id, callSid }).toString()
      });
    } catch (e) { console.error('background worker invoke failed', e); }
  }

  // Instead of a dead hangup: let them say what's wrong in one sentence (we transcribe and reply by text
  // with real context), or press 1 in an emergency to be connected straight through.
  const action = `/.netlify/functions/twilio-voice-action`;
  const prompt = `In one sentence, tell me what's going on and I'll make sure the right person sees it right now. If this is an emergency, press 1 and I'll try to connect you immediately.`;
  const body = twiml(
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(greeting)}</Say>` +
    `<Gather input="speech dtmf" numDigits="1" action="${action}" method="POST" speechTimeout="3" timeout="6" speechModel="phone_call">` +
    `<Say voice="Google.en-US-Neural2-F">${xmlEscape(prompt)}</Say>` +
    `</Gather>` +
    `<Say voice="Google.en-US-Neural2-F">${missedCallSms ? "No problem — check your phone, we're texting you right now." : "No problem — we'll make sure the team knows you called."}</Say><Hangup/>`
  );
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
