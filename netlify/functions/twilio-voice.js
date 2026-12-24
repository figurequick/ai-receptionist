// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting and offers explicit keypad consent for a text.
const { twiml, xmlEscape, validSignature, verifyTwilioRequest, accountMatchesClient, isTextableNumber } = require('../lib/twilio');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { registerPhoneCall } = require('../lib/retell');
const { sendMissedCallAlert } = require('../lib/missed-call-alert');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { observeInbound } = require('../lib/provisioning');

exports.handler = async (event) => {
  const params = new URLSearchParams(event.body || '');
  const accountSid = params.get('AccountSid');
  const verified = accountSid && accountSid !== process.env.TWILIO_ACCOUNT_SID
    ? await verifyTwilioRequest(event)
    : validSignature(event);
  if (!verified) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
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
  if (!accountMatchesClient(client, accountSid)) return { statusCode: 403, body: 'forbidden' };

  if (client.self_serve) {
    const destination = client.transfer_number || client.owner_phone;
    if (client.service_suspended) {
      const body = destination && params.get('ForwardedFrom') !== destination
        ? `<Dial timeout="25">${xmlEscape(destination)}</Dial>`
        : '<Say>Sorry, we cannot take your call right now.</Say><Hangup/>';
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(body) };
    }
    try { await observeInbound(client, params); }
    catch (error) { console.error('forwarding observation failed', error.message); }
  }

  const now = new Date().toISOString();
  let convo = await getConvo(client.id, caller);
  if (!convo) {
    convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: callSid, voice_only: true });
  await saveConvo(client.id, caller, convo);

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

  await sendMissedCallAlert(client, toNumber, caller);
  const body = pressTwoTwiml(client);
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
