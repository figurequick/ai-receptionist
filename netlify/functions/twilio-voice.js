// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting, then triggers the text-back conversation.
const { twiml, xmlEscape, sendSms, validSignature } = require('../lib/twilio');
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

  // Greet: tell them we'll text right back, so the call doesn't feel dead.
  const greeting = client.voice_greeting ||
    `Hi, thanks for calling ${client.business_name}! We're on a job right now — hang tight and we'll text you back in just a few seconds.`;

  // Trigger the first text asynchronously; voice calls can't wait long.
  // think() failure must never dead-end the caller — fall back to a static opener.
  if (!convo.messages.length) {
    let firstText;
    try {
      const brain = await think(client, convo, '(customer just called and we could not answer — open the conversation)');
      firstText = brain.reply || `Hi, this is ${client.business_name} — sorry we missed your call! What can we help you with?`;
    } catch (e) {
      console.error('voice think() failed, using fallback opener', e);
      firstText = `Hi, this is ${client.business_name} — sorry we missed your call! What can we help you with?`;
    }
    // If the text-back itself fails to send, the customer is heading toward silence —
    // the one unforgivable outcome. Escalate straight to the owner so a HUMAN fills the gap.
    let sent = { ok: false };
    try { sent = await sendSms(toNumber, caller, firstText); } catch (e) { console.error('voice text-back threw', e); }
    if (!sent || sent.ok === false) {
      console.error('TEXT-BACK FAILED for caller', caller);
      try { require('../lib/metrics').incr({ degraded_events: 1 }); } catch (e) {}
      if (client.owner_phone) {
        try { await sendSms(toNumber, client.owner_phone, `URGENT: the automatic text-back to ${caller} FAILED to send. They just called and got nothing — call them back yourself RIGHT NOW.`) ; } catch (e) { console.error('owner escalation also failed', e); }
      }
    }
    convo.messages.push({ direction: 'out', body: firstText, at: now, auto: true });
    await saveConvo(client.id, caller, convo);

    // Alert the owner that a call was missed and the system engaged.
    if (mailEnabled() && client.owner_email) {
      await send({
        to: client.owner_email,
        subject: `Missed call answered — ${caller}`,
        text: `A customer called ${client.business_name} at ${now} and nobody picked up.\n\nThe system texted them within seconds and is qualifying the job now. You'll get another alert the moment they're qualified or need you.\n\nCustomer: ${caller}`
      });
    }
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
    `<Say voice="Google.en-US-Neural2-F">No problem — check your phone, we're texting you right now.</Say><Hangup/>`
  );
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
