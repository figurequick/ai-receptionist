// Inbound texts to the outreach line are warm leads replying to a cold call.
// The line can't text, so record replies on the board and forward them by email only.
const { verifyTwilioRequest, twiml } = require('../lib/twilio');
const { formatPhone } = require('../lib/phone');
const mail = require('../lib/mail');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) {
    console.warn('outreach-sms signature rejected');
    return { statusCode: 403, body: 'forbidden' };
  }
  const params = new URLSearchParams(event.body || '');
  const accountSid = params.get('AccountSid');
  if (accountSid && accountSid !== process.env.TWILIO_ACCOUNT_SID) return { statusCode: 403, body: 'forbidden' };
  const from = params.get('From') || 'unknown';
  const body = (params.get('Body') || '').slice(0, 1500);
  const messageSid = params.get('MessageSid');
  const outreachNumber = params.get('To') || process.env.OUTREACH_NUMBER || '';
  console.log('outreach inbound from', from, body.slice(0, 80));

  const summary = `REPLY on outreach line ${formatPhone(outreachNumber)}\nFrom: ${formatPhone(from)}\n\n${body}\n\n-- call or text them back from the outreach line, not your personal cell.`;
  try {
    const client = await getClientByNumber(outreachNumber);
    if (client) {
      const now = new Date().toISOString();
      const convo = await getConvo(client.id, from) ||
        { client_id: client.id, customer_phone: from, channel: 'sms', status: 'active', messages: [], created_at: now };
      if (!Array.isArray(convo.messages)) convo.messages = [];
      if (!convo.messages.some(message => message.sid === messageSid)) {
        convo.messages.push({ direction: 'in', body, at: now, sid: messageSid });
      }
      if (!convo.service) convo.service = 'Outreach reply';
      await saveConvo(client.id, from, convo);
    }
  } catch (e) { console.error('outreach conversation record failed', e); }

  try {
    await mail.send({
      to: process.env.OWNER_EMAIL,
      subject: `Outreach reply from ${formatPhone(from)}`,
      text: summary
    });
  } catch (e) { console.error('outreach email forward failed', e); }

  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('') };
};
