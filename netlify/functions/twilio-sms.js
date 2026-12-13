// Twilio inbound SMS webhook: the core conversation loop.
// Receives a customer text, thinks, replies, qualifies, alerts the owner.
const { sendSms, validSignature } = require('../lib/twilio');
const { getClientByNumber, getConvo, saveConvo, saveLead } = require('../lib/store');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { think } = require('../lib/brain');
const { ackUrl, outcomeUrl } = require('../lib/links');

exports.handler = async (event) => {
  if (!validSignature(event)) { console.warn('twilio signature rejected'); try { require('../lib/metrics').webhookRejected(); } catch (e) {} return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  const from = params.get('From') || '';
  const toNumber = params.get('To') || '';
  const body = (params.get('Body') || '').trim();
  const numMedia = parseInt(params.get('NumMedia') || '0', 10);
  const hasPhotos = numMedia > 0;
  const messageSid = params.get('MessageSid') || '';

  // Twilio retries webhooks that error or time out, re-delivering the same MessageSid.
  // Without dedup a retry means the customer gets every reply twice.
  if (messageSid) {
    const seenKey = 'sms-seen/' + messageSid;
    const { getJson, putJson } = require('../lib/store');
    if (await getJson(seenKey, null)) {
      console.log('duplicate delivery suppressed', messageSid);
      return { statusCode: 200, body: 'duplicate' };
    }
    await putJson(seenKey, { at: new Date().toISOString() });
  }

  try { require('../lib/metrics').smsInbound(); } catch (e) {}
  const client = await getClientByNumber(toNumber);
  if (!client) { console.error('sms to unknown number', toNumber); return { statusCode: 200, body: 'ok' }; }

  const now = new Date().toISOString();
  // Owner command channel: if the OWNER texts the business number, it's never a customer
  // conversation — it's a control message. Single-letter outcome marking: the alert text
  // they're replying to carries the context. Zero-board-required by design.
  if (client.owner_phone && from.replace(/\D/g,'').slice(-10) === client.owner_phone.replace(/\D/g,'').slice(-10)) {
    const cmd = body.trim().toUpperCase();
    if (cmd === 'B' || cmd === 'L' || cmd.startsWith('B ') || cmd.startsWith('L ')) {
      const { listConvos, getConvo: gc, saveConvo: sc, getJson: gj, putJson: pj } = require('../lib/store');
      const outcome = cmd[0] === 'B' ? 'booked' : 'lost';
      const phoneArg = cmd.length > 2 ? cmd.slice(2).replace(/\D/g,'') : null;
      const convos = await listConvos(client.id);
      let target2 = null;
      if (phoneArg && phoneArg.length >= 7) {
        target2 = convos.find(c => c.customer_phone && c.customer_phone.replace(/\D/g,'').endsWith(phoneArg.slice(-7)));
      } else {
        target2 = convos.find(c => c.owner_alerted && !c.outcome && !c.owner_ack_at) || convos.find(c => c.owner_alerted && !c.outcome);
      }
      if (target2) {
        target2.outcome = outcome;
        target2.outcome_at = new Date().toISOString();
        if (outcome === 'booked') target2.status = 'closed';
        await sc(client.id, target2.customer_phone, target2);
        const leadKey = 'leads/' + client.id + '/' + encodeURIComponent(target2.customer_phone);
        const lead = await gj(leadKey, null);
        if (lead) { lead.outcome = outcome; lead.outcome_at = new Date().toISOString(); await pj(leadKey, lead); }
        // payment trigger runs through the same path as board marking — reuse it
        try {
          const out = require('./lead-outcome.js');
          if (out.triggerPaymentCheck) await out.triggerPaymentCheck(client, target2);
        } catch (e) { console.error('payment trigger err', e); }
        await sendSms(toNumber, from, `Marked ${outcome === 'booked' ? 'BOOKED — nice work' : 'as lost'}: ${target2.name || target2.customer_phone}${target2.service ? ' (' + target2.service + ')' : ''}. Board updated.`);
      } else {
        await sendSms(toNumber, from, `No open lead found to mark. If you're trying to mark a specific customer, reply with B or L plus their number, like: B 3185551234`);
      }
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: '<Response></Response>' };
    }
    if (cmd === 'HELP' || cmd === '?' || cmd === 'COMMANDS') {
      await sendSms(toNumber, from, `Owner commands: B = mark latest lead booked · L = mark lost · B/L + number = mark a specific customer. Everything else: open your board.`);
      return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: '<Response></Response>' };
    }
    // any other owner text: treat as non-customer, silently acknowledge nothing
    return { statusCode: 200, headers: { 'Content-Type': 'text/xml' }, body: '<Response></Response>' };
  }

  let convo = await getConvo(client.id, from);
  if (!convo) {
    convo = { client_id: client.id, customer_phone: from, channel: 'sms', status: 'active', messages: [], created_at: now };
  }

  // Record inbound
  convo.messages.push({ direction: 'in', body: hasPhotos ? body + ' [sent photo(s)]' : body, at: now, media: numMedia });

  // STOP handling is automatic at Twilio level, but respect explicit opt-outs in state too.
  if (/^(stop|unsubscribe|leave me alone)\b/i.test(body)) {
    try { require('../lib/metrics').incr({ outcomes_stop: 1 }); } catch (e) {}
    convo.status = 'closed';
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'ok' };
  }

  // Strict consent posture: once a conversation is closed (STOP or natural end), the assistant
  // stays silent even if the customer texts again — a closed door stays closed until the owner
  // re-opens it manually. We still record the inbound so the owner sees it on the board.
  if (convo.status === 'closed') {
    if (!convo.closed_alerted && client.owner_phone) {
      try { await sendSms(toNumber, client.owner_phone, `Opted-out customer texted again: ${from} — "${body.slice(0, 120)}". System is staying silent per compliance. Reply manually only if appropriate.`); } catch (e) { console.error(e); }
      convo.closed_alerted = true;
    }
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'closed-silent' };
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
    await sendSms(toNumber, from, "Thanks — I'm getting the owner to jump in personally here. He'll text you back himself very shortly.");
    convo.messages.push({ direction: 'out', body: '[cap handoff message sent]', at: new Date().toISOString(), auto: true });
    if (client.owner_phone) {
      try { await sendSms(toNumber, client.owner_phone, `NEEDS YOU NOW — ${convo.name || from} has a long/rapid conversation the assistant stepped out of. Jump in personally: ${from}`); } catch (e) { console.error('cap owner alert failed', e); }
    }
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'capped' };
  }
  if (aiReplies >= AI_CAP || runaway) {
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'capped-silent' };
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
    try { await sendSms(toNumber, from, fallback); } catch (e) { console.error('fallback sms failed', e); }
    convo.messages.push({ direction: 'out', body: fallback, at: new Date().toISOString(), auto: true, fallback: true });
    convo.ai_degraded = true;
    try { require('../lib/metrics').incr({ degraded_events: 1 }); } catch (e) {}
    if (client.owner_phone && !convo.degrade_alerted) {
      convo.degrade_alerted = true;
      try { await sendSms(toNumber, client.owner_phone, `HEADS UP — the AI assistant hit an error texting ${from}, so it sent a basic reply instead. Worth jumping in personally: ${from}`); } catch (e) { console.error(e); }
    }
    await saveConvo(client.id, from, convo);
    return { statusCode: 200, body: 'degraded' };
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
    await sendSms(toNumber, from, brain.reply);
    convo.messages.push({ direction: 'out', body: brain.reply, at: new Date().toISOString(), auto: true });
  }
  await saveConvo(client.id, from, convo);

  // Qualified or handoff → alert owner immediately, by text first (owners are on jobs, not in email).
  // Each alert type fires ONCE per conversation — an emergency convo must not spam the owner every turn.
  const newlyQualified = brain.qualified && !convo.owner_alerted;
  const newlyHandoff = brain.handoff && !convo.handoff_alerted;
  if (newlyQualified) { try { require('../lib/metrics').incr({ outcomes_qualified: 1 }); } catch (e) {} }
  if (newlyHandoff) { try { require('../lib/metrics').incr({ outcomes_handoff: 1 }); } catch (e) {} }
  if ((newlyQualified || newlyHandoff) && client.owner_phone) {
    try {
      const urg = convo.urgency === 'emergency' || brain.handoff ? 'URGENT lead' : 'New qualified lead';
      const line1 = `${urg} — ${convo.name || from}`;
      const line2 = `${convo.service || 'new job'}${convo.address ? ' · ' + convo.address : ''}`;
      const line3 = (convo.summary || '').slice(0, 120);
      await sendSms(toNumber, client.owner_phone, `${line1}\n${line2}\n${line3}\nCustomer number: ${from}\nOn it? Tap: ${ackUrl(client, from)}\nMark result: ${outcomeUrl(client, from, '')}`);
    } catch (e) { console.error('owner sms alert failed', e); }
  }
  if ((newlyQualified || newlyHandoff) && mailEnabled() && client.owner_email) {
    const transcript = convo.messages.slice(-12).map(m => (m.direction === 'in' ? 'Customer: ' : 'You: ') + m.body).join('\n');
    await send({
      to: client.owner_email,
      subject: `${brain.handoff ? 'NEEDS YOU NOW' : 'Qualified lead'} — ${convo.name || from} — ${convo.service || 'new job'}`,
      text: `${convo.summary || ''}\n\nCustomer: ${convo.name || ''} ${from}\nNeed: ${convo.service || 'unknown'}\nUrgency: ${convo.urgency || 'unknown'}\nArea: ${convo.address || 'not given yet'}\n\nRecent conversation:\n${transcript}\n\nCall or text them back within 10 minutes — that's what turns these into jobs.\nWhen you're on it, tap this link so the system stops reminding you:\n${ackUrl(client, from)}`,
      replyTo: undefined
    });
    await saveConvo(client.id, from, convo);
  }
  // Mark alerts as sent regardless of channel success — better a missed duplicate than owner spam.
  if (newlyQualified && !convo.owner_alerted) { convo.owner_alerted = true; convo.qualified_at = new Date().toISOString(); await saveConvo(client.id, from, convo); }
  if (newlyHandoff && !convo.handoff_alerted) { convo.handoff_alerted = true; await saveConvo(client.id, from, convo); }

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
