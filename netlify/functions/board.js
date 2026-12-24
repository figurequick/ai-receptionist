// Tenant-scoped Lead Board API. Token links retain compatibility with existing customer links;
// all mutations use atomic Blob updates and are scoped to the authenticated board client.
const crypto = require('crypto');
const {
  getJson, loadBoardEntries, updateJson, mergeBoardEntry
} = require('../lib/store');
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

async function readBoard(client) {
  let mapped = (await loadBoardEntries(client.id)).map(entry => ({
    ...entry,
    client_id: client.id,
    source: client.board_label || null
  }));
  const mergeIds = Array.isArray(client.board_merge) ? [...new Set(client.board_merge)] : [];
  for (const mergedId of mergeIds) {
    if (mergedId === client.id) continue;
    const mergedClient = await getJson('clients/' + mergedId, null);
    if (!mergedClient) continue;
    mapped.push(...(await loadBoardEntries(mergedId)).map(entry => ({
      ...entry,
      client_id: mergedId,
      source: mergedClient.board_label || mergedClient.business_name
    })));
  }
  mapped = mapped.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''))
    .map(lead => ({ ...lead, lead_status: statusFromLead(lead) }));
  const now = Date.now();
  const weekAgo = now - 7 * 24 * 3600 * 1000;
  const stats = {
    total: mapped.length,
    new: mapped.filter(lead => lead.lead_status === 'NEW').length,
    follow_up: mapped.filter(lead => lead.lead_status === 'FOLLOW_UP').length,
    attention: mapped.filter(lead =>
      lead.urgency === 'emergency' || lead.urgency === 'urgent' ||
      (lead.follow_up_at && Date.parse(lead.follow_up_at) <= now)
    ).length,
    booked: mapped.filter(lead => lead.outcome === 'booked').length +
      mapped.reduce((total, lead) => total + (Array.isArray(lead.outcome_history)
        ? lead.outcome_history.filter(item => item.outcome === 'booked').length
        : 0), 0),
    won: mapped.filter(lead => lead.lead_status === 'WON').length,
    active: mapped.filter(lead => !lead.outcome && lead.status !== 'closed').length,
    week: mapped.filter(lead => lead.updated_at && Date.parse(lead.updated_at) > weekAgo).length
  };
  return { business: client.business_name, stats, leads: mapped };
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
  let followUp = null;
  if (body.follow_up_at) {
    followUp = new Date(body.follow_up_at);
    if (Number.isNaN(followUp.getTime()) || followUp.getTime() < Date.now() ||
        followUp.getTime() > Date.now() + 366 * 24 * 3600e3) {
      return { ok: false, error: 'invalid_follow_up' };
    }
  }

  let found = false;
  await updateJson(convoKey, current => {
    if (!current) return undefined;
    found = true;
    const now = new Date().toISOString();
    const next = { ...current };
    if (note) next.notes = [...(Array.isArray(next.notes) ? next.notes : []), {
      id: crypto.randomUUID(), text: note, at: now
    }].slice(-100);
    if (Object.hasOwn(body, 'follow_up_at')) {
      next.follow_up_at = followUp ? followUp.toISOString() : null;
      next.followup_reminded_at = null;
    }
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
  if (!found) return { ok: false, error: 'lead_not_found' };
  await updateJson(leadKey, current => {
    if (!current) return undefined;
    const next = { ...current };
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
  return { ok: true, status: requestedStatus || null };
}

exports.handler = async event => {
  const query = event.queryStringParameters || {};
  const client = await boardClient(query.client || '', query.token || '');
  if (!client) return json(403, { error: 'forbidden' });
  const method = String(event.httpMethod || 'GET').toUpperCase();
  const requestKey = `${client.id}:${http.clientIp(event)}`;
  if (!await session.rateLimit(`board-${method.toLowerCase()}`, requestKey, method === 'POST' ? 60 : 300, 60e3)) {
    return json(429, { error: 'slow_down' });
  }
  if (method === 'GET') return json(200, await readBoard(client));
  if (method !== 'POST') return json(405, { error: 'method' });
  const body = payload(event);
  if (!body) return json(400, { error: 'bad_request' });
  const target = await targetClient(client, body.client_id);
  if (!target) return json(403, { error: 'forbidden' });
  const result = await updateLead(target, text(body.phone, 40), body);
  return json(result.ok ? 200 : 400, result);
};

exports.statusFromLead = statusFromLead;
exports.updateLead = updateLead;
