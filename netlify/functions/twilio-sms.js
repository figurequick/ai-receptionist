// Twilio inbound SMS webhook: the core conversation loop.
// Receives a customer text, thinks, replies, qualifies, alerts the owner.
const { sendSms, verifyTwilioRequest, accountMatchesClient, withOptOut } = require('../lib/twilio');
const { sendOwnerAlert, alertInterrupted } = require('../lib/alerts');
const { getClientByNumber, getConvo, saveConvo, saveLead, putJsonIfNew, deleteKey } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');
const { ackUrl, boardShortUrl } = require('../lib/links');

// Twilio converts ANY non-empty non-TwiML webhook response body into an outbound SMS
// to the sender — internal sentinel strings like 'closed-silent' were literally being
// texted to customers (and other numbers), fueling AI-to-AI loops. Always answer empty TwiML.
const EMPTY = () => ({ statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: '<Response/>' });

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const from = params.get('From') || '';
  const toNumber = params.get('To') || '';
  const body = (params.get('Body') || '').trim();
  const numMedia = parseInt(params.get('NumMedia') || '0', 10);
  const hasPhotos = numMedia > 0;
  const messageSid = params.get('MessageSid') || '';
  let client = null;
  let convo = null;
  let customerSmsAttempted = false;
  let customerReplyFailed = false;
  let ownerAlertSent = false;

  // Twilio retries webhooks that error or time out, re-delivering the same MessageSid.
  // Without dedup a retry means the customer gets every reply twice.
  if (messageSid) {
    const seenKey = 'sms-seen/' + messageSid;
    let isNew;
    try { isNew = await putJsonIfNew(seenKey, { at: new Date().toISOString() }); }
    catch (e) {
      console.error('sms dedup store unavailable', e && e.message);
      return { statusCode: 500, body: 'dedup unavailable' };
    }
    if (!isNew) { console.log('duplicate delivery suppressed', messageSid); return EMPTY(); }
  }

  try {
  try { require('../lib/metrics').smsInbound(); } catch (e) {}
  client = await getClientByNumber(toNumber);
  if (!client) { console.error('sms to unknown number', toNumber); return EMPTY(); }
  if (!accountMatchesClient(client, params.get('AccountSid'))) return { statusCode: 403, body: 'forbidden' };

  const now = new Date().toISOString();
  // Owner texts are never customer conversations — silently ignore so they can't
  // accidentally start an AI thread. Outcome marking happens via the tappable
  // chooser link in every alert (single mechanism, zero commands to remember).
  // Demo clients are exempt: the demo exists to be tested, the "owner" is fictional,
  // and the person most likely to text it is the founder demoing from his own phone.
  if (!client.demo && client.owner_phone && from.replace(/\D/g,'').slice(-10) === client.owner_phone.replace(/\D/g,'').slice(-10)) {
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: '<Response></Response>' };
  }

  convo = await getConvo(client.id, from);
  if (!convo) {
    convo = { client_id: client.id, customer_phone: from, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  // Record inbound
  const inbound = { direction: 'in', body: hasPhotos ? body + ' [sent photo(s)]' : body, at: now, media: numMedia };
  if (messageSid) inbound.sid = messageSid;
  convo.messages.push(inbound);
  convo.processing = { sid: messageSid || null, at: now };
  await saveConvo(client.id, from, convo);
  const saveDone = async () => {
    delete convo.processing;
    await saveConvo(client.id, from, convo);
  };

  // STOP handling is automatic at Twilio level, but respect explicit opt-outs in state too.
  if (/^(stop|unsubscribe|leave me alone)\b/i.test(body)) {
    try { require('../lib/metrics').incr({ outcomes_stop: 1 }); } catch (e) {}
    convo.status = 'closed';
    await saveDone();
    return EMPTY();
  }

  if (/^(help|info)$/i.test(body.trim())) {
    await saveDone();
    return EMPTY();
  }

  if (client.sms_disabled === true) {
    if (!convo.service) convo.service = 'Text to ' + (client.board_label || client.business_name) + ' line';
    if (mailEnabled() && client.owner_email) {
      try {
        await send({
          to: client.owner_email,
          subject: `New text to ${client.board_label || client.business_name} line from ${from}`,
          text: `${from} texted ${client.business_name} (${toNumber}):\n\n"${body}"\n\nThis line can't send texts, so call them back.\n\nBoard: ${boardShortUrl(client)}`
        });
      } catch (e) { console.error('sms-disabled owner email failed', e); }
    }
    await saveDone();
    return EMPTY();
  }

  // Strict consent posture: once a conversation is closed (STOP or natural end), the assistant
  // stays silent even if the customer texts again — a closed door stays closed until the owner
  // re-opens it manually. We still record the inbound so the owner sees it on the board.
  if (convo.status === 'closed') {
    if (!convo.closed_alerted && client.owner_phone) {
      try { await sendOwnerAlert(Object.assign({}, client, { twilio_number: toNumber }), `Opted-out customer texted again: ${from} — "${body.slice(0, 120)}". System is staying silent per compliance. Reply manually only if appropriate.`, { kind: 'closed-thread', customer_phone: from }); } catch (e) { console.error(e); }
      convo.closed_alerted = true;
    }
    await saveDone();
    return EMPTY();
  }

  // Runaway/abuse guardrails: cap total AI replies per conversation and per-hour burst.
  // Beyond the cap the AI stops spending money and the owner takes over manually.
  const AI_CAP = 40;
  const aiReplies = convo.messages.filter(m => m.direction === 'out' && m.auto).length;
  const tenMinAgo = Date.now() - 10 * 60 * 1000;
  const recentInbound = convo.messages.filter(m => m.direction === 'in' && new Date(m.at).getTime() > tenMinAgo).length;
  const runaway = recentInbound > 12;
  if ((aiReplies >= AI_CAP || runaway) && !convo.cap_alerted) {
    try { require('../lib/metrics').incr({ outcomes_capped: 1 }); } catch (e) {}
    convo.cap_alerted = true;
    convo.status = convo.status === 'active' ? 'active' : convo.status;
    customerSmsAttempted = true;
    await sendSms(toNumber, from, "Thanks — I'm getting the owner to jump in personally here. He'll text you back himself very shortly.");
    convo.messages.push({ direction: 'out', body: '[cap handoff message sent]', at: new Date().toISOString(), auto: true });
    if (client.owner_phone) {
      try { await sendOwnerAlert(Object.assign({}, client, { twilio_number: toNumber }), `NEEDS YOU NOW — ${convo.name || from} has a long/rapid conversation the assistant stepped out of. Jump in personally: ${from}`, { kind: 'cap-handoff', customer_phone: from }); } catch (e) { console.error('cap owner alert failed', e); }
    }
    await saveDone();
    return EMPTY();
  }
  if (aiReplies >= AI_CAP || runaway) {
    await saveDone();
    return EMPTY();
  }

  // Think — with graceful degradation: if the AI brain fails (Anthropic outage, timeout,
  // bad response), the customer still gets a human-sounding fallback instead of silence,
  // and the owner is alerted so they can jump in. Never let an AI failure become a dead lead.
  const inboundText = hasPhotos ? body + '\n(customer attached ' + numMedia + ' photo(s))' : body;
  let brain;
  try {
    brain = await think(client, convo, inboundText);
  } catch (e) {
    console.error('think() failed, using fallback', e);
    brain = null;
  }
  if (!brain || !brain.reply) {
    const fallback = brain && brain.reply ? brain.reply :
      `Hi, this is ${client.business_name} — thanks for reaching out! What can we help you with today?`;
    const fallbackReply = withOptOut(convo, fallback, client);
    customerSmsAttempted = true;
    const r = await sendSms(toNumber, from, fallbackReply);
    const replyFailed = !r || r.ok === false;
    convo.messages.push({ direction: 'out', body: fallbackReply, at: new Date().toISOString(), auto: true, fallback: true, ...(replyFailed ? { failed: true } : {}) });
    if (replyFailed) {
      customerReplyFailed = true;
      await alertInterrupted(client, toNumber, from, body, messageSid);
      ownerAlertSent = true;
    }
    convo.ai_degraded = true;
    try { require('../lib/metrics').incr({ degraded_events: 1 }); } catch (e) {}
    if (client.owner_phone && !convo.degrade_alerted && !replyFailed) {
      convo.degrade_alerted = true;
      try { await sendOwnerAlert(Object.assign({}, client, { twilio_number: toNumber }), `HEADS UP — the AI assistant hit an error texting ${from}, so it sent a basic reply instead. Worth jumping in personally: ${from}`, { kind: 'ai-degraded', customer_phone: from }); } catch (e) { console.error(e); }
    }
    await saveDone();
    return EMPTY();
  }

  // Update convo state
  if (brain.name) convo.name = brain.name;
  if (brain.service) convo.service = brain.service;
  if (brain.urgency) convo.urgency = brain.urgency;
  if (brain.address) convo.address = brain.address;
  if (brain.summary) convo.summary = brain.summary;
  if (brain.status && brain.status !== 'active') convo.status = brain.status;

  // Reply
  if (brain.reply) {
    const reply = withOptOut(convo, brain.reply, client);
    customerSmsAttempted = true;
    const r = await sendSms(toNumber, from, reply);
    const replyFailed = !r || r.ok === false;
    convo.messages.push({ direction: 'out', body: reply, at: new Date().toISOString(), auto: true, ...(replyFailed ? { failed: true } : {}) });
    if (replyFailed) {
      customerReplyFailed = true;
      await alertInterrupted(client, toNumber, from, body, messageSid);
      ownerAlertSent = true;
    }
  }
  await saveDone();

  // Qualified or handoff → alert owner immediately, by text first (owners are on jobs, not in email).
  // Each alert type fires ONCE per conversation — an emergency convo must not spam the owner every turn.
  const newlyQualified = brain.qualified && !convo.owner_alerted;
  const newlyHandoff = brain.handoff && !convo.handoff_alerted;
  if (newlyQualified) { try { require('../lib/metrics').incr({ outcomes_qualified: 1 }); } catch (e) {} }
  if (newlyHandoff) { try { require('../lib/metrics').incr({ outcomes_handoff: 1 }); } catch (e) {} }
  if ((newlyQualified || newlyHandoff) && client.owner_phone && !customerReplyFailed) {
    try {
      const urg = convo.urgency === 'emergency' || brain.handoff ? 'URGENT lead' : 'New qualified lead';
      const line1 = `${urg} — ${convo.name || from}`;
      const line2 = `${convo.service || 'new job'}${convo.address ? ' · ' + convo.address : ''}`;
      const line3 = (convo.summary || '').slice(0, 120);
      await sendOwnerAlert(Object.assign({}, client, { twilio_number: toNumber }), `${line1}\n${line2}\n${line3}\nCustomer number: ${from}\nOn it? Tap: ${ackUrl(client, from)}\nUpdate your board: ${boardShortUrl(client).replace(/^https:\/\//, '')}`, { kind: brain.handoff ? 'handoff' : 'qualified-lead', customer_phone: from });
      ownerAlertSent = true;
    } catch (e) { console.error('owner sms alert failed', e); }
  }
  if ((newlyQualified || newlyHandoff) && mailEnabled() && client.owner_email && !customerReplyFailed) {
    const transcript = convo.messages.slice(-12).map(m => (m.direction === 'in' ? 'Customer: ' : 'You: ') + m.body).join('\n');
    await send({
      to: client.owner_email,
      subject: `${brain.handoff ? 'NEEDS YOU NOW' : 'Qualified lead'} — ${convo.name || from} — ${convo.service || 'new job'}`,
      text: `${convo.summary || ''}\n\nCustomer: ${convo.name || ''} ${from}\nNeed: ${convo.service || 'unknown'}\nUrgency: ${convo.urgency || 'unknown'}\nArea: ${convo.address || 'not given yet'}\n\nRecent conversation:\n${transcript}\n\nCall or text them back within 10 minutes — that's what turns these into jobs.\nWhen you're on it, tap this link so the system stops reminding you:\n${ackUrl(client, from)}`,
      replyTo: undefined
    });
    ownerAlertSent = true;
    await saveDone();
  }
  // Mark alerts as sent regardless of channel success — better a missed duplicate than owner spam.
  if (newlyQualified && !convo.owner_alerted) { convo.owner_alerted = true; convo.qualified_at = new Date().toISOString(); await saveDone(); }
  if (newlyHandoff && !convo.handoff_alerted) { convo.handoff_alerted = true; await saveDone(); }

  // Persist as a lead once qualified
  if (brain.qualified) {
    await saveLead(client.id, from, {
      client_id: client.id, customer_phone: from, name: convo.name || null,
      service: convo.service || null, urgency: convo.urgency || null, address: convo.address || null,
      status: convo.status, summary: convo.summary || null, created_at: convo.created_at
    });
  }

  return EMPTY();
  } catch (e) {
    console.error('sms processing interrupted', messageSid, e && e.message);
    if (messageSid && !customerSmsAttempted) {
      await deleteKey('sms-seen/' + messageSid);
    }
    const interruptedAt = new Date().toISOString();
    if (!convo && client) {
      try {
        convo = await getConvo(client.id, from);
        if (!convo) {
          convo = { client_id: client.id, customer_phone: from, channel: 'sms', status: 'active', messages: [], created_at: interruptedAt };
        }
        if (!Array.isArray(convo.messages)) convo.messages = [];
        const alreadyRecorded = messageSid && convo.messages.some(m => m.direction === 'in' && m.sid === messageSid);
        if (!alreadyRecorded) {
          const inbound = { direction: 'in', body: hasPhotos ? body + ' [sent photo(s)]' : body, at: interruptedAt, media: numMedia };
          if (messageSid) inbound.sid = messageSid;
          convo.messages.push(inbound);
        }
      } catch (lookupError) { convo = null; }
    }
    if (convo) {
      convo.interrupted = { sid: messageSid || null, at: interruptedAt, reply_sent: customerSmsAttempted };
      delete convo.processing;
      try { await saveConvo(client && client.id, from, convo); } catch (saveError) {}
    }
    const interruptedClient = ownerAlertSent && client
      ? Object.assign({}, client, { owner_phone: null, owner_email: null })
      : client;
    try { await alertInterrupted(interruptedClient, toNumber, from, body, messageSid); } catch (alertError) {}
    return customerSmsAttempted ? EMPTY() : { statusCode: 500, body: 'processing failed' };
  }
};
