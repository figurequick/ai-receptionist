const { twiml, xmlEscape, validSignature } = require('../lib/twilio');
const { pressTwoTwiml } = require('../lib/voice-fallback');
const { getClientByNumber } = require('../lib/store');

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
  if (!validSignature(event)) return { statusCode: 403, body: 'forbidden' };
  const query = queryParams(event);
  const step = query.get('step') || '';
  const toNumber = query.get('to') || '';

  if (step === 'transfer-done') {
    const form = new URLSearchParams(event.body || '');
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    return xmlResponse(twiml(
      `<Say voice="Google.en-US-Neural2-F">We couldn't reach the owner. Your emergency has been marked and the owner has been alerted. If anyone is in danger, hang up and call 911.</Say><Hangup/>`
    ));
  }

  const client = await getClientByNumber(toNumber);
  if (!client) {
    return xmlResponse(twiml('<Say voice="Google.en-US-Neural2-F">Thanks for calling. Please try again in a moment.</Say><Hangup/>'));
  }

  if (step === 'refer') {
    if (!client.owner_phone) {
      return xmlResponse(twiml('<Say voice="Google.en-US-Neural2-F">Sorry, nobody could pick up. The team will call you back.</Say><Hangup/>'));
    }
    const transferDoneUrl = `/.netlify/functions/voice-ai-bridge?${new URLSearchParams({ step: 'transfer-done', to: toNumber }).toString()}`;
    return xmlResponse(twiml(
      `<Dial callerId="${xmlEscape(toNumber)}" timeout="25" action="${xmlEscape(transferDoneUrl)}" method="POST">${xmlEscape(client.owner_phone)}</Dial>`
    ));
  }

  if (step === 'done') {
    const form = new URLSearchParams(event.body || '');
    if (form.get('DialCallStatus') === 'completed') return xmlResponse(twiml('<Hangup/>'));
    return xmlResponse(pressTwoTwiml(client));
  }

  return xmlResponse(twiml('<Hangup/>'));
};
