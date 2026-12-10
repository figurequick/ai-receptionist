// Twilio voice webhook: fires when a missed call is forwarded to the system's number.
// Plays a brief natural greeting, then triggers the text-back conversation.
const { twiml, xmlEscape, sendSms } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');

exports.handler = async (event) => {
  const params = new URLSearchParams(event.body || '');
  const caller = params.get('From') || '';
  const toNumber = params.get('To') || params.get('Called') || '';
  const client = await getClientByNumber(toNumber);

  if (!client) {
    console.error('no client for number', toNumber);
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: twiml(`<Say voice="alice">Thanks for calling. Please try again in a moment.</Say><Hangup/>`) };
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
  if (!convo.messages.length) {
    const brain = await think(client, convo, '(customer just called and we could not answer — open the conversation)');
    const firstText = brain.reply || `Hi, this is ${client.business_name} — sorry we missed your call! What can we help you with?`;
    await sendSms(toNumber, caller, firstText);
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

  const body = twiml(`<Say voice="alice">${xmlEscape(greeting)}</Say><Hangup/>`);
  return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body };
};
