// Inbound calls to the outreach line forward straight to Jacob's cell.
// Cold-called owners often hit redial — they must reach a human, not a dead end.
const { twiml, verifyTwilioRequest } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');

const OWNER_PHONE = process.env.OWNER_PHONE || '+13373290173';

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/xml' }, body: twiml('<Hangup/>') };
  }
  try {
    const params = new URLSearchParams(event.body || '');
    const from = params.get('From') || '';
    const callSid = params.get('CallSid');
    const toNumber = params.get('To') || process.env.OUTREACH_NUMBER || '';
    const callerDigits = from.replace(/\D/g, '').slice(-10);
    const ownerDigits = OWNER_PHONE.replace(/\D/g, '').slice(-10);
    if (from && callerDigits !== ownerDigits) {
      const client = await getClientByNumber(toNumber);
      if (client) {
        const now = new Date().toISOString();
        const convo = await getConvo(client.id, from) ||
          { client_id: client.id, customer_phone: from, channel: 'voice', status: 'active', messages: [], created_at: now };
        if (!Array.isArray(convo.messages)) convo.messages = [];
        if (!convo.messages.some(message => message.call_sid === callSid)) {
          convo.messages.push({
            direction: 'in', body: '[call — forwarded to your cell]', at: now,
            call_sid: callSid, voice_only: true
          });
        }
        if (!convo.service) convo.service = 'Outreach reply';
        await saveConvo(client.id, from, convo);
      }
    }
  } catch (e) { console.error('outreach call record failed', e); }

  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/xml' },
    // No callerId override: Twilio passes the original caller's number through,
    // so Jacob sees who's actually calling, not the outreach line itself.
    body: twiml(`<Dial><Number>${OWNER_PHONE}</Number></Dial>`)
  };
};
