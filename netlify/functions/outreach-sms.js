// Inbound texts to the outreach line. These are warm leads calling/texting back after a cold call —
// Jacob must see them immediately. Email is the reliable channel; SMS forward is best-effort
// (unregistered 10DLC filtering can eat it), so email always fires too.
const { validSignature, sendSms, twiml } = require('../lib/twilio');
const mail = require('../lib/mail');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');

const OWNER_PHONE = process.env.OWNER_PHONE || '+13373290173';

exports.handler = async (event) => {
  if (!validSignature(event)) {
    console.warn('outreach-sms signature rejected');
    return { statusCode: 403, body: 'forbidden' };
  }
  const params = new URLSearchParams(event.body || '');
  const from = params.get('From') || 'unknown';
  const body = (params.get('Body') || '').slice(0, 1500);
  const messageSid = params.get('MessageSid');
  const outreachNumber = params.get('To') || process.env.OUTREACH_NUMBER || '';
  console.log('outreach inbound from', from, body.slice(0, 80));

  const summary = `REPLY on outreach line ${outreachNumber}\nFrom: ${from}\n\n${body}\n\n-- call or text them back from the outreach line, not your personal cell.`;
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
      subject: `Outreach reply from ${from}`,
      text: summary
    });
  } catch (e) { console.error('outreach email forward failed', e); }
  try {
    await sendSms(outreachNumber, OWNER_PHONE, `Outreach reply\n${from}:\n${body.slice(0, 900)}`);
  } catch (e) { console.error('outreach sms forward failed', e); }

  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml('') };
};
