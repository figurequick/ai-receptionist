// Handles the <Gather> result from twilio-voice: either an emergency keypad press
// (connect straight to the owner) or a spoken sentence we transcribe into the SMS conversation.
const { twiml, xmlEscape, sendSms, validSignature, withOptOut, missedCallSmsEnabled } = require('../lib/twilio');
const { sendOwnerAlert } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');

exports.handler = async (event) => {
  if (!validSignature(event)) { console.warn('twilio signature rejected'); return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const caller = params.get('From') || '';
  const toNumber = params.get('To') || params.get('Called') || '';
  const digits = params.get('Digits') || '';
  const speech = (params.get('SpeechResult') || '').trim();
  const client = await getClientByNumber(toNumber);
  if (!client) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Say voice="Google.en-US-Neural2-F">Thanks for calling.</Say><Hangup/>') };
  }

  // Emergency: connect caller straight to the owner's cell.
  // Demo clients never forward — the "owner" is not a real business and the phone belongs to us.
  if (digits === '1' && client.owner_phone && !client.demo) {
    const afterDial = missedCallSmsEnabled(client)
      ? "Sorry, nobody could pick up — but we've got you. Check your phone for our text."
      : "Sorry, nobody could pick up — we've let the team know you called.";
    return {
      statusCode: 200, headers: { 'Content-Type': 'text/xml' },
      body: twiml(`<Say voice="Google.en-US-Neural2-F">Connecting you now.</Say><Dial callerId="${xmlEscape(toNumber)}" timeout="25">${xmlEscape(client.owner_phone)}</Dial><Say voice="Google.en-US-Neural2-F">${afterDial}</Say><Hangup/>`)
    };
  }

  // Spoken sentence: fold it into the conversation as their own words and answer with context.
  if (speech) {
    const now = new Date().toISOString();
    let convo = await getConvo(client.id, caller) ||
      { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    const missedCallSms = missedCallSmsEnabled(client);
    convo.messages.push({
      direction: 'in', body: speech + ' [left by voice]', at: now,
      ...(!missedCallSms ? { voice_only: true } : {})
    });
    if (!missedCallSms) {
      await saveConvo(client.id, caller, convo);
      const alertBody = `Missed call from ${caller} to ${client.business_name}. Automatic text-back is OFF — caller said "${speech.slice(0, 120)}". Please call them back.`;
      if (client.owner_phone) {
        try {
          await sendOwnerAlert(
            Object.assign({}, client, { twilio_number: toNumber }),
            alertBody,
            { kind: 'missed-call', customer_phone: caller }
          );
        } catch (e) { console.error('missed voice owner alert failed', e); }
      }
      if (mailEnabled() && client.owner_email) {
        try {
          await send({
            to: client.owner_email,
            subject: `Missed voice message — ${caller}`,
            text: `${alertBody}\n\nCustomer: ${caller}\nMessage: ${speech.slice(0, 120)}`
          });
        } catch (e) { console.error('missed voice email failed', e); }
      }
      return {
        statusCode: 200, headers: { 'Content-Type': 'text/xml' },
        body: twiml(`<Say voice="Google.en-US-Neural2-F">Got it — we've passed your message to the team.</Say><Hangup/>`)
      };
    }
    if (convo.status === 'closed') {
      await saveConvo(client.id, caller, convo);
      if (mailEnabled() && client.owner_email) {
        await send({
          to: client.owner_email,
          subject: `Voice message from opted-out/closed contact — ${caller}`,
          text: `A customer left a voice message, but their conversation thread is closed (they opted out or the conversation ended). The system did NOT text them. Please call them back personally if appropriate.\n\nCustomer: ${caller}\nMessage: ${speech}`
        });
      }
      return {
        statusCode: 200, headers: { 'Content-Type': 'text/xml' },
        body: twiml(`<Say voice="Google.en-US-Neural2-F">Got it — we've passed your message to the team.</Say><Hangup/>`)
      };
    }
    let brain;
    try {
      brain = await think(client, convo, speech);
    } catch (e) {
      console.error('voice-action think() failed', e);
      brain = null;
    }
    if (!brain) {
      const fallbackReply = withOptOut(convo, `Thanks — got it. The team at ${client.business_name} has your message and will take care of you. What else can we help with?`, client);
      try { await sendSms(toNumber, caller, fallbackReply); } catch (e2) { console.error(e2); }
      convo.messages.push({ direction: 'out', body: fallbackReply, at: new Date().toISOString(), auto: true, fallback: true });
      if (client.owner_phone) {
        try { await sendSms(toNumber, client.owner_phone, `HEADS UP — AI error replying to ${caller}'s voicemail. Jump in personally: ${caller}`); } catch (e3) { console.error(e3); }
      }
      await saveConvo(client.id, caller, convo);
      return {
        statusCode: 200, headers: { 'Content-Type': 'text/xml' },
        body: twiml(`<Say voice="Google.en-US-Neural2-F">Got it — I just texted you. Reply there and we'll take care of you.</Say><Hangup/>`)
      };
    }
    if (brain.service) convo.service = brain.service;
    if (brain.urgency) convo.urgency = brain.urgency;
    if (brain.summary) convo.summary = brain.summary;
    if (brain.reply) {
      const reply = withOptOut(convo, brain.reply, client);
      await sendSms(toNumber, caller, reply);
      convo.messages.push({ direction: 'out', body: reply, at: new Date().toISOString(), auto: true });
    }
    await saveConvo(client.id, caller, convo);
    return {
      statusCode: 200, headers: { 'Content-Type': 'text/xml' },
      body: twiml(`<Say voice="Google.en-US-Neural2-F">Got it — I just sent you a text about exactly that. Reply there and we'll take care of you.</Say><Hangup/>`)
    };
  }

  const closing = digits === '1'
    ? missedCallSmsEnabled(client)
      ? 'The owner is tied up on a job right this minute — but I just texted you, reply there and he will jump in personally.'
      : "The owner is tied up on a job right this minute — we've let him know you called."
    : missedCallSmsEnabled(client)
      ? 'Check your phone — we just texted you.'
      : "Thanks for calling — we'll make sure the team knows you called.";
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(`<Say voice="Google.en-US-Neural2-F">${closing}</Say><Hangup/>`) };
};
