// Tenant-scoped Lead Board API. Token links retain compatibility with existing customer links;
// all mutations use atomic Blob updates and are scoped to the authenticated board client.
const crypto = require('crypto');
const {
  getJson, getConvo, loadBoardEntries, updateJson, mergeBoardEntry, listConvos, saveConvo
} = require('../lib/store');
const twilioLib = require('../lib/twilio');
const http = require('../lib/http');
const session = require('../lib/session');

const STATUSES = new Set(['NEW', 'CONTACTED', 'FOLLOW_UP', 'WON', 'LOST']);
const json = (statusCode, value) => ({
  statusCode,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  body: JSON.stringify(value)
});
const text = (value, max) => String(value == null ? '' : value)
  .replace(/[\u0000-\u0008\u000b-\u001f\u007f<>]/g, ' ').trim().slice(0, max);

async function boardClient(clientId, token) {
  const client = clientId ? await getJson('clients/' + clientId, null) : null;
  if (!client || !client.board_token || token.length !== client.board_token.length ||
      !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(client.board_token))) return null;
  return client;
}

async function targetClient(client, requestedId) {
  if (!requestedId || requestedId === client.id) return client;
  if (!Array.isArray(client.board_merge) || !client.board_merge.includes(requestedId)) return null;
  return getJson('clients/' + requestedId, null);
}

function payload(event) {
  if (!String(event.headers && event.headers['content-type'] || '').toLowerCase().startsWith('application/json')) return null;
  try {
    const raw = event.isBase64Encoded ? Buffer.from(event.body || '', 'base64').toString('utf8') : event.body || '{}';
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch (error) {
    return null;
  }
}

function statusFromLead(lead) {
  if (lead.lead_status === 'WON' || lead.lead_status === 'LOST') return lead.lead_status;
  if (lead.outcome === 'booked') return 'WON';
  if (lead.outcome === 'lost') return 'LOST';
  if (lead.follow_up_at) return 'FOLLOW_UP';
  if (lead.owner_ack_at || lead.lead_status === 'CONTACTED' || lead.lead_status === 'FOLLOW_UP') {
    return lead.lead_status === 'FOLLOW_UP' ? 'FOLLOW_UP' : 'CONTACTED';
  }
  return 'NEW';
}

// Why in-board texting is blocked for a lead, in plain words for the owner.
// Consent first, STOP always wins. Entries from older snapshots may lack the
// flags; treat unknown as no consent rather than guessing permission.
function smsBlockReason(lead, smsDisabled) {
  if (!/^\+1\d{10}$/.test(String(lead.phone || ''))) return 'This lead has no textable number. Call them instead.';
  if (lead.sms_opted_out) return 'This customer replied STOP, so we cannot text them. Call them instead.';
  if (smsDisabled) return 'Texting is turned off for this line. Call them, or text from your own phone.';
  if (!lead.sms_has_consent) return 'We do not have this customer\'s permission to text from your business number yet. Call them, or text from your own phone.';
  return null;
}

function convoSmsFlags(convo) {
  let optedOut = !!convo.sms_opted_out_at;
  for (const m of convo.messages || []) {
    if (m.direction !== 'in' || m.voice_only) continue;
    const body = String(m.body || '').trim();
    if (/^(stop|unsubscribe|leave me alone)\b/i.test(body)) optedOut = true;
    else if (/^(start|unstop)\b/i.test(body)) optedOut = false;
  }
  return {
    sms_opted_out: optedOut,
    sms_has_consent: !!(convo.written_consent_at || convo.sms_consent ||
      (convo.messages || []).some(m => m.direction === 'in' && !m.voice_only && !m.call_sid))
  };
}

async function readBoard(client) {
  let mapped = (await loadBoardEntries(client.id)).filter(entry => !entry.is_spam).map(entry => ({
    ...entry,
    client_id: client.id,
    source: client.board_label || null
  }));
  const mergeIds = Array.isArray(client.board_merge) ? [...new Set(client.board_merge)] : [];
  for (const mergedId of mergeIds) {
    if (mergedId === client.id) continue;
    const mergedClient = await getJson('clients/' + mergedId, null);
    if (!mergedClient) continue;
    mapped.push(...(await loadBoardEntries(mergedId)).filter(entry => !entry.is_spam).map(entry => ({
      ...entry,
      client_id: mergedId,
      source: mergedClient.board_label || mergedClient.business_name
    })));
  }
  const smsDisabledByClient = new Map([[client.id, client.sms_disabled === true]]);
  for (const mergedId of mergeIds) {
    const mergedClient = await getJson('clients/' + mergedId, null);
    if (mergedClient) smsDisabledByClient.set(mergedId, mergedClient.sms_disabled === true);
  }
  mapped = mapped.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .map(lead => {
      const smsBlock = smsBlockReason(lead, smsDisabledByClient.get(lead.client_id));
      return {
        ...lead,
        lead_id: lead.lead_id || crypto.createHash('sha256').update(`${lead.client_id || ''}|${lead.phone || ''}|${lead.created_at || ''}`).digest('hex').slice(0, 16),
        lead_status: statusFromLead(lead),
        assigned_to: lead.assigned_to || null,
        sms_can_send: !smsBlock,
        sms_block_reason: smsBlock
      };
    });
  const now = Date.now();
  const weekAgo = now - 7 * 24 * 3600 * 1000;
  const stats = {
    total: mapped.length,
    new: mapped.filter(lead => lead.lead_status === 'NEW').length,
    follow_up: mapped.filter(lead => lead.lead_status === 'FOLLOW_UP').length,
    // Definitions match the board KPIs exactly (see presetMatch in board.html):
    // Urgent = open emergency/urgent; Needs Callback = open and (new, urgent, or overdue follow-up).
    attention: mapped.filter(lead =>
      lead.lead_status !== 'WON' && lead.lead_status !== 'LOST' &&
      (lead.urgency === 'emergency' || lead.urgency === 'urgent')
    ).length,
    booked: mapped.filter(lead => lead.outcome === 'booked').length +
      mapped.reduce((total, lead) => total + (Array.isArray(lead.outcome_history)
        ? lead.outcome_history.filter(item => item.outcome === 'booked').length
        : 0), 0),
    won: mapped.filter(lead => lead.lead_status === 'WON').length,
    won_revenue: Math.round(mapped.filter(lead => lead.lead_status === 'WON' && typeof lead.won_amount === 'number' && isFinite(lead.won_amount) && lead.won_amount > 0)
      .reduce((sum, lead) => sum + lead.won_amount, 0) * 100) / 100,
    needs_callback: mapped.filter(lead => lead.lead_status !== 'WON' && lead.lead_status !== 'LOST' && (lead.lead_status === 'NEW' || lead.urgency === 'emergency' || lead.urgency === 'urgent' || (lead.follow_up_at && Date.parse(lead.follow_up_at) <= now))).length,
    active: mapped.filter(lead => !lead.outcome && lead.status !== 'closed').length,
    week: mapped.filter(lead => lead.updated_at && Date.parse(lead.updated_at) > weekAgo).length
  };
  // Names and roles only — never team phone numbers or emails on the board.
  const team = (Array.isArray(client.team_members) ? client.team_members : [])
    .filter(m => m && typeof m.name === 'string' && m.name.trim())
    .slice(0, 10)
    .map(m => ({ name: text(m.name, 60), role: text(m.role, 20) || 'tech' }));
  return {
    business: client.business_name, phone: client.twilio_number || null,
    has_review_link: !!client.google_review_link,
    owner_name: text(client.owner_first_name, 60) || null,
    team, stats, leads: mapped
  };
}

async function updateLead(client, phone, body) {
  if (!/^\+1\d{10}$/.test(phone) && !/^hidden-[a-z0-9-]{6,80}$/i.test(phone)) {
    return { ok: false, error: 'phone_required' };
  }
  const convoKey = `convos/${client.id}/${encodeURIComponent(phone)}`;
  const leadKey = `leads/${client.id}/${encodeURIComponent(phone)}`;
  const requestedStatus = body.status && String(body.status);
  if (requestedStatus && !STATUSES.has(requestedStatus)) return { ok: false, error: 'invalid_status' };
  const note = text(body.note, 1000);
  const hasAssignment = Object.hasOwn(body, 'assigned_to');
  const assignedTo = hasAssignment ? (text(body.assigned_to, 60) || null) : undefined;
  let followUp = null;
  if (body.follow_up_at) {
    followUp = new Date(body.follow_up_at);
    if (Number.isNaN(followUp.getTime()) || followUp.getTime() < Date.now() ||
        followUp.getTime() > Date.now() + 366 * 24 * 3600e3) {
      return { ok: false, error: 'invalid_follow_up' };
    }
  }

  const expectedCreatedAt = body.expected_created_at ? String(body.expected_created_at) : '';
  const hasWonAmount = Object.hasOwn(body, 'won_amount');
  let wonAmount = null;
  if (hasWonAmount && body.won_amount !== '' && body.won_amount != null) {
    const parsed = Number(body.won_amount);
    if (!Number.isFinite(parsed) || parsed < 0 || parsed > 1000000) return { ok: false, error: 'invalid_amount' };
    wonAmount = Math.round(parsed * 100) / 100;
  }
  let found = false;
  let mismatch = false;
  await updateJson(convoKey, current => {
    if (!current) return undefined;
    if (expectedCreatedAt && current.created_at && String(current.created_at) !== expectedCreatedAt) {
      mismatch = true;
      return undefined;
    }
    found = true;
    const now = new Date().toISOString();
    const next = { ...current };
    if (note) next.notes = [...(Array.isArray(next.notes) ? next.notes : []), {
      id: crypto.randomUUID(), text: note, at: now
    }].slice(-100);
    if (hasWonAmount) {
      next.won_amount = wonAmount;
    }
    if (hasAssignment) {
      next.assigned_to = assignedTo;
      next.assigned_at = assignedTo ? now : null;
    }
    if (body.request_review === true && client.google_review_link && !next.review_sent_at && next.written_consent_at) {
      next.review_request_at = new Date(Date.now() + 30 * 60e3).toISOString();
    }
    if (Object.hasOwn(body, 'follow_up_at')) {
      next.follow_up_at = followUp ? followUp.toISOString() : null;
      next.followup_reminded_at = null;
    }
    if (body.passive_ack === 'callback') next.callback_detected_at = next.callback_detected_at || now;
    if (requestedStatus) {
      if (next.outcome && requestedStatus !== 'WON' && requestedStatus !== 'LOST') {
        next.outcome_history = [...(Array.isArray(next.outcome_history) ? next.outcome_history : []), {
          outcome: next.outcome, outcome_at: next.outcome_at
        }].slice(-50);
      }
      next.lead_status = requestedStatus;
      next.status_updated_at = now;
      if (requestedStatus === 'WON') {
        next.outcome = 'booked';
        next.outcome_at = now;
        next.status = 'closed';
      } else if (requestedStatus === 'LOST') {
        next.outcome = 'lost';
        next.outcome_at = now;
        next.status = 'closed';
      } else {
        next.outcome = null;
        next.outcome_at = null;
        next.status = 'active';
      }
      if (requestedStatus === 'CONTACTED') next.owner_ack_at = next.owner_ack_at || now;
      if (requestedStatus === 'NEW') {
        next.owner_ack_at = null;
        next.follow_up_at = null;
      }
    }
    next.updated_at = now;
    return next;
  });
  if (mismatch) return { ok: false, error: 'lead_mismatch' };
  if (!found) return { ok: false, error: 'lead_not_found' };
  await updateJson(leadKey, current => {
    if (!current) return undefined;
    const next = { ...current };
    if (hasWonAmount) next.won_amount = wonAmount;
    if (hasAssignment) next.assigned_to = assignedTo;
    if (requestedStatus) {
      next.lead_status = requestedStatus;
      if (requestedStatus === 'WON') {
        next.outcome = 'booked';
        next.outcome_at = new Date().toISOString();
      } else if (requestedStatus === 'LOST') {
        next.outcome = 'lost';
        next.outcome_at = new Date().toISOString();
      } else {
        next.outcome = null;
        next.outcome_at = null;
      }
    }
    next.updated_at = new Date().toISOString();
    return next;
  });
  await mergeBoardEntry(client.id, phone);
  return { ok: true, status: requestedStatus || null, assigned_to: hasAssignment ? assignedTo : undefined };
}

// Send one manual text from the board, from the shop's own number.
// Every guard runs before Twilio is touched: real lead, permission on file,
// no STOP, texting enabled, sane length. The sent text joins the thread.
async function sendBoardSms(client, phone, body, sendSmsImpl) {
  if (!/^\+1\d{10}$/.test(phone)) return { ok: false, error: 'phone_required', message: 'This lead has no textable number. Call them instead.' };
  const messageText = String(body.body == null ? '' : body.body)
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, 480);
  if (!messageText) return { ok: false, error: 'empty_message', message: 'Write a message first.' };
  const convo = await getConvo(client.id, phone);
  if (!convo) return { ok: false, error: 'lead_not_found', message: 'That lead could not be found. Refresh the board.' };
  const expectedCreatedAt = body.expected_created_at ? String(body.expected_created_at) : '';
  if (expectedCreatedAt && convo.created_at && String(convo.created_at) !== expectedCreatedAt) {
    return { ok: false, error: 'lead_mismatch', message: 'A newer call from this number arrived — refreshing board…' };
  }
  const block = smsBlockReason({ phone, ...convoSmsFlags(convo) }, client.sms_disabled === true);
  if (block) return { ok: false, error: 'sms_blocked', message: block };
  const from = client.twilio_number;
  if (!twilioLib.isTextableNumber(from)) {
    return { ok: false, error: 'sms_unavailable', message: 'Your business texting number is not ready yet. Text from your own phone for now.' };
  }
  const finalBody = twilioLib.withOptOut(convo, messageText, client);
  const send = sendSmsImpl || twilioLib.sendSms;
  const sent = await send(from, phone, finalBody);
  const at = new Date().toISOString();
  const record = { direction: 'out', body: finalBody, at, manual: true };
  if (sent && sent.sid) record.sid = sent.sid;
  if (!sent || !sent.ok) record.failed = true;
  const convoKey = `convos/${client.id}/${encodeURIComponent(phone)}`;
  await updateJson(convoKey, current => {
    if (!current) return undefined;
    const next = { ...current };
    next.messages = [...(Array.isArray(next.messages) ? next.messages : []), record].slice(-200);
    if (!record.failed) next.owner_ack_at = next.owner_ack_at || at;
    next.updated_at = at;
    return next;
  });
  await mergeBoardEntry(client.id, phone);
  if (record.failed) {
    return { ok: false, error: 'sms_send_failed', message: 'That text did not go through. Check the number, or call them instead.', message_record: record };
  }
  return { ok: true, message: record };
}


async function countBoardEvent(kind) {
  try {
    const day = new Date().toISOString().slice(0, 10);
    await updateJson(`metrics/board/${day}`, current => {
      const next = current && typeof current === 'object' ? { ...current } : {};
      next[kind] = (Number(next[kind]) || 0) + 1;
      return next;
    });
  } catch (error) { /* metrics never block the board */ }
}

exports.handler = async event => {
  const query = event.queryStringParameters || {};
  const method = String(event.httpMethod || 'GET').toUpperCase();
  const ip = http.clientIp(event);
  // Generous per-IP ceiling before auth slows token guessing without ever
  // touching a real board (it polls twice a minute). Fail open on store
  // errors so a hiccup never locks an owner out of their leads.
  try {
    if (!await session.rateLimit('board-ip', ip, 600, 60e3)) {
      return json(429, { error: 'slow_down' });
    }
  } catch (error) { /* fail open */ }
  const client = await boardClient(query.client || '', query.token || '');
  if (!client) {
    let missAllowed = true;
    try {
      missAllowed = await session.rateLimit('board-auth-miss', `${ip}:${String(query.client || '').slice(0, 80)}`, 30, 10 * 60e3);
    } catch (error) { /* fail open */ }
    return json(missAllowed ? 403 : 429, { error: missAllowed ? 'forbidden' : 'slow_down' });
  }
  const requestKey = `${client.id}:${ip}`;
  if (!await session.rateLimit(`board-${method.toLowerCase()}`, requestKey, method === 'POST' ? 60 : 300, 60e3)) {
    return json(429, { error: 'slow_down' });
  }
  if (method === 'GET') {
    countBoardEvent('board_read');
    try {
      const convos = await listConvos(client.id);
      for (const c of convos) {
        if (c.owner_alerted && !c.owner_ack_at && !c.board_opened_at && !c.outcome) {
          c.board_opened_at = new Date().toISOString();
          await saveConvo(client.id, c.customer_phone, c);
        }
      }
    } catch (e) { /* passive ack never blocks board */ }
    return json(200, await readBoard(client));
  }
  if (method !== 'POST') return json(405, { error: 'method' });
  const body = payload(event);
  if (!body) return json(400, { error: 'bad_request' });
  const target = await targetClient(client, body.client_id);
  if (!target) return json(403, { error: 'forbidden' });
  const phone = text(body.phone, 40);
  let result;
  if (body.action === 'send_sms') {
    // Manual texts get their own tighter limits: per shop and per customer.
    if (!await session.rateLimit('board-sms-shop', target.id, 60, 3600e3) ||
        !await session.rateLimit('board-sms-customer', `${target.id}:${phone}`, 10, 3600e3)) {
      return json(429, { ok: false, error: 'slow_down', message: 'That is a lot of texts in an hour. Wait a bit, or call them instead.' });
    }
    result = await sendBoardSms(target, phone, body);
  } else {
    result = await updateLead(target, phone, body);
  }
  if (result.ok) {
    countBoardEvent(body.action === 'send_sms' ? 'board_sms_sent' : 'lead_update');
    try {
      await updateJson(`audit/board/${target.id}`, current => {
        const entries = Array.isArray(current) ? current : [];
        return [...entries, {
          at: new Date().toISOString(),
          action: body.action === 'send_sms' ? 'send_sms' : 'lead_update',
          status: body.status || null, has_note: Boolean(body.note),
          follow_up: Boolean(body.follow_up_at),
          assigned: Object.hasOwn(body, 'assigned_to') ? Boolean(body.assigned_to) : undefined
        }].slice(-200);
      });
    } catch (error) { /* audit never blocks */ }
  }
  const code = result.ok ? 200
    : result.error === 'lead_mismatch' ? 409
    : result.error === 'sms_send_failed' ? 502
    : result.error === 'lead_not_found' ? 404 : 400;
  return json(code, result);
};

exports.statusFromLead = statusFromLead;
exports.updateLead = updateLead;
exports.sendBoardSms = sendBoardSms;
exports.smsBlockReason = smsBlockReason;
