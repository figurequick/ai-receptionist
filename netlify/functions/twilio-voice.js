// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting and offers explicit keypad consent for a text.
const { twiml, xmlEscape, validSignature, missedCallSmsEnabled, isTextableNumber } = require('../lib/twilio');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { registerPhoneCall } = require('../lib/retell');
const { sendOwnerAlert } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');

exports.handler = async (event) => {
  if (!validSignature(event)) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const caller = params.get('From') || '';
  const callerTextable = isTextableNumber(caller);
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

  if (client.ai_receptionist === true && process.env.RETELL_API_KEY && process.env.RETELL_AGENT_ID) {
    let retellCallId = null;
    try { retellCallId = await registerPhoneCall({ client, caller, toNumber, callSid, textOk: convo.status !== 'closed' && callerTextable, hasCallerId: callerTextable }); }
    catch (error) { console.error('Retell call registration failed', error && error.message); }
    if (retellCallId) {
      const bridgeUrl = step => `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step, to: toNumber }).toString()}`;
      const sipUri = `sip:${retellCallId}@sip.retellai.com;transport=tcp`;
      const body = twiml(
        `<Dial action="${xmlEscape(bridgeUrl('done'))}" referUrl="${xmlEscape(bridgeUrl('refer'))}" method="POST" referMethod="POST" timeout="10">` +
        `<Sip>${xmlEscape(sipUri)}</Sip></Dial>`
      );
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
    }
  }

  const body = pressTwoTwiml(client);
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
