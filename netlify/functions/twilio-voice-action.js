// Handles Gather results: emergency connection, explicit press-2 consent, or a voice-only note.
const { twiml, xmlEscape, verifyTwilioRequest, accountMatchesClient, missedCallSmsEnabled } = require('../lib/twilio');
const { formatPhone } = require('../lib/phone');
const { sendOwnerAlert, missedCallAlertSms, leadAlertEmail } = require('../lib/alerts');
const { boardShortUrl } = require('../lib/links');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { workerBaseUrl } = require('../lib/worker-url');
const { fetchWithTimeout } = require('../lib/http');

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) { console.warn('twilio signature rejected'); return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const caller = params.get('From') || '';
  const toNumber = params.get('To') || params.get('Called') || '';
  const digits = params.get('Digits') || '';
  const speech = (params.get('SpeechResult') || '').trim();
  const callSid = params.get('CallSid') || '';
  const client = await getClientByNumber(toNumber);
  if (!client) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Say voice="Google.en-US-Neural2-F">Thanks for calling.</Say><Hangup/>') };
  }
  if (!accountMatchesClient(client, params.get('AccountSid'))) return { statusCode: 403, body: 'forbidden' };

  const missedCallSms = missedCallSmsEnabled(client);
  if (digits === '2') {
    if (!missedCallSms) {
      return {
        statusCode: 200, headers: { 'Content-Type': 'text/xml' },
        body: twiml(`<Say voice="Google.en-US-Neural2-F">No problem — we'll make sure the team knows you called.</Say><Hangup/>`)
      };
    }
    const now = new Date().toISOString();
    const convo = await getConvo(client.id, caller) ||
      { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    if (convo.status === 'closed') {
      return {
        statusCode: 200, headers: { 'Content-Type': 'text/xml' },
        body: twiml(`<Say voice="Google.en-US-Neural2-F">You've opted out of texts from us. Text START to this number to turn them back on. We'll let the team know you called.</Say><Hangup/>`)
      };
    }
    convo.sms_consent = {
      method: 'ivr-keypress', digits: '2', call_sid: callSid, number: toNumber,
      at: now, script_version: 'ivr-2026-12-14'
    };
    // Pressing 2 after the full spoken disclosure is the consent basis for
    // the text-back and later follow-up/review texts about this request.
    if (!convo.written_consent_at) {
      convo.written_consent_at = now;
      convo.written_consent_source = 'voice-keypress';
      convo.written_consent_call_sid = callSid;
    }
    convo.messages.push({
      direction: 'in', body: '[pressed 2 — asked for a text]', at: now,
      call_sid: callSid, voice_only: true
    });
    await saveConvo(client.id, caller, convo);

    const lastOut = [...convo.messages].reverse().find(message =>
      message.direction === 'out' && !message.failed
    );
    const quietMs = lastOut ? Date.now() - Date.parse(lastOut.at) : Infinity;
    if (quietMs > 5 * 60e3) {
      const secret = process.env.INTERNAL_WEBHOOK_SECRET || '';
      const workerUrl = `${workerBaseUrl(event)}/.netlify/functions/voice-texter-background`;
      try {
        const response = await fetchWithTimeout(workerUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ secret, caller, toNumber, clientId: client.id, callSid }).toString()
        }, 8000);
        if (!response.ok) throw new Error(`voice text worker returned ${response.status}`);
      } catch (e) { console.error('background worker invoke failed', e); }
    }
    return {
      statusCode: 200, headers: { 'Content-Type': 'text/xml' },
      body: twiml(`<Say voice="Google.en-US-Neural2-F">Thanks — we're texting you now from this number. Talk soon.</Say><Hangup/>`)
    };
  }

  // Emergency: connect caller straight to the owner's cell.
  // Demo clients never forward — the "owner" is not a real business and the phone belongs to us.
  if (digits === '1' && client.owner_phone && !client.demo) {
    return {
      statusCode: 200, headers: { 'Content-Type': 'text/xml' },
      body: twiml(`<Say voice="Google.en-US-Neural2-F">Connecting you now.</Say><Dial callerId="${xmlEscape(toNumber)}" timeout="25">${xmlEscape(client.owner_phone)}</Dial><Say voice="Google.en-US-Neural2-F">Sorry, nobody could pick up — we've let the team know you called.</Say><Hangup/>`)
    };
  }

  // Spoken sentences are not consent to text; save and alert the team instead.
  if (speech) {
    const now = new Date().toISOString();
    let convo = await getConvo(client.id, caller) ||
      { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    convo.messages.push({
      direction: 'in', body: speech + ' [left by voice]', at: now, call_sid: callSid,
      voice_only: true
    });
    await saveConvo(client.id, caller, convo);
    const alertBody = missedCallAlertSms({ caller, shop: client.business_name, textBack: missedCallSms, message: speech, board: boardShortUrl(client) });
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
        const rich = leadAlertEmail({ shop: client.business_name, heading: 'Missed voice message', name: caller, phone: caller, urgency: 'urgent', summary: `Caller said: "${speech.slice(0, 300)}" ${missedCallSms ? 'Text-back sent.' : 'Text-back is OFF.'} Please call back.`, board: boardShortUrl(client) });
        await send({
          to: client.owner_email,
          subject: `Missed voice message — ${formatPhone(caller)}`,
          text: rich.text,
          html: rich.html
        });
      } catch (e) { console.error('missed voice email failed', e); }
    }
    return {
      statusCode: 200, headers: { 'Content-Type': 'text/xml' },
      body: twiml(`<Say voice="Google.en-US-Neural2-F">Got it — we've passed your message to the team.</Say><Hangup/>`)
    };
  }

  const closing = digits === '1'
    ? "The owner is tied up on a job right this minute — we've let him know you called."
    : "Thanks for calling — we'll make sure the team knows you called.";
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(`<Say voice="Google.en-US-Neural2-F">${closing}</Say><Hangup/>`) };
};
