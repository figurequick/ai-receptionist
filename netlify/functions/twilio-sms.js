// Twilio inbound SMS webhook: the core conversation loop.
// Receives a customer text, thinks, replies, qualifies, alerts the owner.
const { sendSms, validSignature } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo, saveLead } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');

exports.handler = async (event) => {
  if (!validSignature(event)) { console.warn('twilio signature rejected'); return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const from = params.get('From') || '';
  const toNumber = params.get('To') || '';
  const body = (params.get('Body') || '').trim();
  const numMedia = parseInt(params.get('NumMedia') || '0', 10);
  const hasPhotos = numMedia > 0;

  const client = await getClientByNumber(toNumber);
  if (!client) { console.error('sms to unknown number', toNumber); return { statusCode: 200, body: 'ok' }; }

  const now = new Date().toISOString();
  let convo = await getConvo(client.id, from);
  if (!convo) {
    convo = { client_id: client.id, customer_phone: from, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  // Record inbound
  convo.messages.push({ direction: 'in', body: hasPhotos ? body + ' [sent photo(s)]' : body, at: now, media: numMedia });

  // STOP handling is automatic at Twilio level, but respect explicit opt-outs in state too.
  if (/^(stop|unsubscribe|leave me alone)\b/i.test(body)) {
    convo.status = 'closed';
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'ok' };
  }

  // Think
  const brain = await think(client, convo, hasPhotos ? body + '\n(customer attached ' + numMedia + ' photo(s))' : body);

  // Update convo state
  if (brain.name) convo.name = brain.name;
  if (brain.service) convo.service = brain.service;
  if (brain.urgency) convo.urgency = brain.urgency;
  if (brain.address) convo.address = brain.address;
  if (brain.summary) convo.summary = brain.summary;
  if (brain.status && brain.status !== 'active') convo.status = brain.status;

  // Reply
  if (brain.reply) {
    await sendSms(toNumber, from, brain.reply);
    convo.messages.push({ direction: 'out', body: brain.reply, at: new Date().toISOString(), auto: true });
  }
  await saveConvo(client.id, from, convo);

  // Qualified or handoff → alert owner immediately, by text first (owners are on jobs, not in email)
  const newlyQualified = brain.qualified && !convo.owner_alerted;
  if ((newlyQualified || brain.handoff) && client.owner_phone) {
    try {
      const urg = convo.urgency === 'emergency' || brain.handoff ? 'URGENT lead' : 'New qualified lead';
      const line1 = `${urg} — ${convo.name || from}`;
      const line2 = `${convo.service || 'new job'}${convo.address ? ' · ' + convo.address : ''}`;
      const line3 = (convo.summary || '').slice(0, 120);
      await sendSms(toNumber, client.owner_phone, `${line1}\n${line2}\n${line3}\nCustomer number: ${from}`);
    } catch (e) { console.error('owner sms alert failed', e); }
  }
  if ((newlyQualified || brain.handoff) && mailEnabled() && client.owner_email) {
    const transcript = convo.messages.slice(-12).map(m => (m.direction === 'in' ? 'Customer: ' : 'You: ') + m.body).join('\n');
    await send({
      to: client.owner_email,
      subject: `${brain.handoff ? 'NEEDS YOU NOW' : 'Qualified lead'} — ${convo.name || from} — ${convo.service || 'new job'}`,
      text: `${convo.summary || ''}\n\nCustomer: ${convo.name || ''} ${from}\nNeed: ${convo.service || 'unknown'}\nUrgency: ${convo.urgency || 'unknown'}\nArea: ${convo.address || 'not given yet'}\n\nRecent conversation:\n${transcript}\n\nReply by texting the customer back, or let the system keep going.`,
      replyTo: undefined
    });
    convo.owner_alerted = true;
    await saveConvo(client.id, from, convo);
  }

  // Persist as a lead once qualified
  if (brain.qualified) {
    await saveLead(client.id, from, {
      client_id: client.id, customer_phone: from, name: convo.name || null,
      service: convo.service || null, urgency: convo.urgency || null, address: convo.address || null,
      status: convo.status, summary: convo.summary || null, created_at: convo.created_at
    });
  }

  return { statusCode: 200, body: 'ok' };
};
