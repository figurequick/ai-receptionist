const { twiml, xmlEscape, verifyTwilioRequest, accountMatchesClient } = require('../lib/twilio');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { sendMissedCallAlert } = require('../lib/missed-call-alert');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');

function queryParams(event) {
  let query = '';
  try { query = event.rawUrl ? new URL(event.rawUrl).search : ''; } catch (e) {}
  if (!query && typeof event.rawQuery === 'string') query = event.rawQuery;
  const params = new URLSearchParams(String(query).replace(/^\?/, ''));
  for (const [key, value] of Object.entries(event.queryStringParameters || {})) {
    if (params.has(key)) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item != null) params.append(key, String(item));
    }
  }
  return params;
}

function xmlResponse(body) {
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
}

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) return { statusCode: 403, body: 'forbidden' };
  const query = queryParams(event);
  const step = query.get('step') || '';
  const toNumber = query.get('to') || '';

  if (step === 'transfer-done') {
    const form = new URLSearchParams(event.body || '');
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    return xmlResponse(twiml(
      `<Say voice="Polly.Joanna-Generative"><s>We couldn't reach the owner.</s><break time="400ms"/><s>Your emergency has been marked, and the owner has been alerted.</s><break time="400ms"/><s>If anyone is in danger, hang up and call nine-one-one.</s></Say><Hangup/>`
    ));
  }

  const client = await getClientByNumber(toNumber);
  if (!client) {
    return xmlResponse(twiml('<Say voice="Polly.Joanna-Generative"><s>Thanks for calling.</s><break time="400ms"/><s>Please try again in a moment.</s></Say><Hangup/>'));
  }
  const accountSid = new URLSearchParams(event.body || '').get('AccountSid');
  if (!accountMatchesClient(client, accountSid)) return { statusCode: 403, body: 'forbidden' };

  if (step === 'owner-ring-done') {
    const form = new URLSearchParams(event.body || '');
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    const caller = form.get('From') || '';
    const callSid = form.get('CallSid') || '';
    const now = new Date().toISOString();
    let convo = await getConvo(client.id, caller);
    if (!convo) {
      convo = { client_id: client.id, customer_phone: caller, channel: 'sms', status: 'active', messages: [], created_at: now };
    }
    convo.messages.push({ direction: 'in', body: '[missed call]', at: now, call_sid: callSid, voice_only: true });
    await saveConvo(client.id, caller, convo);
    try { await sendMissedCallAlert(client, toNumber, caller); }
    catch (e) { console.error('missed call owner alert failed', e); }
    return xmlResponse(pressTwoTwiml(client));
  }

  if (step === 'refer') {
    if (!client.owner_phone) {
      return xmlResponse(twiml('<Say voice="Polly.Joanna-Generative"><s>Sorry, nobody could pick up.</s><break time="400ms"/><s>The team will call you back.</s></Say><Hangup/>'));
    }
    const transferDoneUrl = `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step: 'transfer-done', to: toNumber }).toString()}`;
    return xmlResponse(twiml(
      `<Dial callerId="${xmlEscape(toNumber)}" timeout="25" action="${xmlEscape(transferDoneUrl)}" method="POST">${xmlEscape(client.transfer_number || client.owner_phone)}</Dial>`
    ));
  }

  if (step === 'done') {
    const form = new URLSearchParams(event.body || '');
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    try { await sendMissedCallAlert(client, toNumber, form.get('From') || ''); }
    catch (e) { console.error('missed call owner alert failed', e); }
    return xmlResponse(pressTwoTwiml(client));
  }

  return xmlResponse(twiml('<Hangup/>'));
};
