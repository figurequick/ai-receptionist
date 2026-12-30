// Blob-backed storage for the lead-response system.
// Stores: client configs, conversations, messages, leads.
const { getStore } = require('@netlify/blobs');

// Auto-config inside Netlify functions, with explicit fallback when the runtime context is missing.
const store = (options = {}) => {
  const config = Object.keys(options).length
    ? { name: 'lead-response', ...options }
    : null;
  try {
    return config ? getStore(config) : getStore('lead-response');
  } catch (e) {
    return getStore({
      name: 'lead-response',
      siteID: process.env.NETLIFY_SITE_ID,
      token: process.env.NETLIFY_API_TOKEN,
      ...options
    });
  }
};

async function getJson(key, fallback, options = {}) {
  try {
    const v = await store(options).get(key, { type: 'json', ...options });
    return v == null ? (fallback ?? null) : v;
  } catch (e) {
    return fallback ?? null;
  }
}
async function getJsonOrThrow(key, fallback, options = {}) {
  const v = await store(options).get(key, { type: 'json', ...options });
  return v == null ? (fallback ?? null) : v;
}
async function putJson(key, value) {
  await store().setJSON(key, value);
}
async function putJsonIfNew(key, value) {
  const r = await store().setJSON(key, value, { onlyIfNew: true });
  return !!(r && r.modified);
}
async function deleteKey(key) {
  try { await store().delete(key); } catch (e) { console.error('blob delete failed', key, e); }
}

const casStore = (options = {}) => {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_API_TOKEN;
  const config = {
    name: 'lead-response',
    ...(siteID && token && { siteID, token }),
    ...(options.consistency ? { consistency: options.consistency } : {})
  };
  if (!options.consistency && !(siteID && token)) config.consistency = 'strong';
  return getStore(config);
};

async function readStrict(key, options = {}) {
  const found = await casStore(options).getWithMetadata(key, { type: 'json', ...options });
  return found ? { data: found.data, etag: found.etag } : null;
}

async function updateJson(key, mutate, options = {}) {
  for (let attempt = 0; attempt < 25; attempt++) {
    const current = await readStrict(key, options);
    const next = await mutate(current ? current.data : null);
    if (next === undefined) return current ? current.data : null;
    const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
    if (current && !current.etag) throw new Error(`no etag for ${key}; refusing unsafe write`);
    const result = await casStore(options).setJSON(key, next, condition);
    if (result && result.modified) {
      if (!result.etag) throw new Error(`write failed for ${key}`);
      return next;
    }
    await new Promise(resolve => setTimeout(resolve, Math.random() * Math.min(20 * (attempt + 1), 250)));
  }
  throw new Error(`too much write contention on ${key}`);
}

async function withKeyLock(key, work, maxAgeMs = 15000) {
  const lockKey = `locks/${key}`;
  for (let attempt = 0; attempt < 40; attempt++) {
    const now = Date.now();
    const acquired = await putJsonIfNew(lockKey, { at: now });
    if (acquired) {
      try { return await work(); }
      finally {
        try { await store().delete(lockKey); }
        catch (error) { console.error('blob lock release failed', key, error); }
      }
    }
    const current = await getJsonOrThrow(lockKey, null);
    if (current && now - Number(current.at) > maxAgeMs) {
      await store().delete(lockKey);
      continue;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error(`lock timeout: ${key}`);
}

// ---- clients (keyed by their assigned Twilio number, E.164) ----
const numberKey = number => 'numbers/' + encodeURIComponent(number);

async function getClientByNumber(toNumber) {
  const ref = await getJson(numberKey(toNumber), null);
  if (ref && ref.client_id) {
    const client = await getJsonOrThrow('clients/' + ref.client_id, null);
    if (client && client.twilio_number === toNumber) return client;
  }
  const idx = (await getJsonOrThrow('clients/index', {})) || {};
  const id = idx[toNumber];
  if (!id) return null;
  return getJsonOrThrow('clients/' + id, null);
}
async function saveClient(client) {
  await putJson('clients/' + client.id, client);
  if (client.twilio_number) {
    await putJson(numberKey(client.twilio_number), { client_id: client.id });
    await updateJson('clients/index', idx =>
      idx && idx[client.twilio_number] === client.id
        ? undefined
        : { ...(idx || {}), [client.twilio_number]: client.id });
  }
  await updateJson('clients/ids', ids =>
    (ids || []).includes(client.id) ? undefined : [...(ids || []), client.id]);
}
async function removeClient(id) {
  const client = await getJson('clients/' + id, null);
  await updateJson('clients/index', idx => {
    if (!idx) return undefined;
    const kept = Object.entries(idx).filter(([, owner]) => owner !== id);
    return kept.length === Object.keys(idx).length ? undefined : Object.fromEntries(kept);
  });
  await updateJson('clients/ids', ids =>
    ids && ids.includes(id) ? ids.filter(other => other !== id) : undefined);
  if (client && client.twilio_number) {
    const ref = await getJson(numberKey(client.twilio_number), null);
    if (ref && ref.client_id === id) await deleteKey(numberKey(client.twilio_number));
  }
  await deleteKey('clients/' + id);
}
async function listClients() {
  const ids = (await getJsonOrThrow('clients/ids', [])) || [];
  const out = [];
  for (const id of ids) { const c = await getJsonOrThrow('clients/' + id, null); if (c) out.push(c); }
  return out;
}

// ---- conversations (keyed client:phone) ----
const convoKey = (clientId, phone) => 'convos/' + clientId + '/' + encodeURIComponent(phone);
async function getConvo(clientId, phone) {
  return getJsonOrThrow(convoKey(clientId, phone), null);
}
// Conversation and board writes are serialized with short-lived blob locks. The merge is
// still retained as a recovery guard if a previous invocation crashed with a stale lock.
// Message identity is at+body+direction+call_sid+failed; scalar fields prefer incoming data.
async function saveConvoUnlocked(clientId, phone, convo) {
  convo.updated_at = new Date().toISOString();
  const existing = await getJsonOrThrow(convoKey(clientId, phone), null);
  if (existing && Array.isArray(existing.messages) && Array.isArray(convo.messages)) {
    // A returning caller's archived outcome may be cleared; any other blank outcome is a stale save.
    const outcomeReset = !!existing.outcome && convo.outcome === null &&
      Array.isArray(convo.outcome_history) &&
      convo.outcome_history.some(entry =>
        entry && entry.outcome === existing.outcome && entry.outcome_at === existing.outcome_at
      );
    const seen = new Set();
    const union = [...existing.messages, ...convo.messages].filter(m => {
      const k = (m.at || '') + '|' + (m.direction || '') + '|' + (m.body || '') +
        '|' + (m.call_sid || '') + '|' + (m.failed ? 'failed' : '');
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
    union.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
    convo.messages = union;
    // alert flags must never regress — a lost true means the owner never got told
    for (const f of ['owner_alerted', 'handoff_alerted', 'cap_alerted', 'closed_alerted', 'degrade_alerted']) {
      if (existing[f] && !convo[f]) convo[f] = existing[f];
    }
    // owner-action state must never regress either: an in-flight webhook that read the convo
    // BEFORE the owner tapped ack / marked an outcome must not silently erase that action —
    // a lost ack means nudges keep hammering an owner who already responded, and a lost
    // outcome means the payment-trigger reporting and board go wrong. (2026-12-14 audit)
    for (const f of ['owner_ack_at', 'outcome', 'outcome_at', 'warm_sent_at', 'review_sent_at', 'review_request_at', 'board_opened_at', 'callback_detected_at', 'alert_delivered_at', 'digest_sent_at']) {
      if (outcomeReset && (f === 'outcome' || f === 'outcome_at')) continue;
      if (existing[f] && !convo[f]) convo[f] = existing[f];
    }
    // Lead Board & call media edits are written across separate paths; an older in-flight copy must not drop them.
    for (const f of ['notes', 'follow_up_at', 'followup_reminded_at', 'lead_status', 'status_updated_at', 'callback_time', 'recording_url', 'transcript', 'duration_sec', 'retell_call_id', 'is_spam', 'alert_tier', 'digest_pending', 'qualified_at', 'assigned_to', 'assigned_at', 'written_consent_at', 'sms_consent']) {
      if (convo[f] === undefined && existing[f] !== undefined) convo[f] = existing[f];
    }
    if ((existing.notes || []).length > (convo.notes || []).length) convo.notes = existing.notes;
    // monotonic counters take the max — a lost increment means duplicate warm texts/nudges
    for (const f of ['nudge_count', 'followup_count']) {
      if ((existing[f] || 0) > (convo[f] || 0)) convo[f] = existing[f];
    }
    // closed is a one-way door unless deliberately re-opened: a stale in-flight save must
    // not resurrect a conversation the system or owner already closed
    if (existing.status === 'closed' && convo.status === 'active' && existing.outcome && !outcomeReset) convo.status = 'closed';
    if (!convo.created_at && existing.created_at) convo.created_at = existing.created_at;
  }
  await putJson(convoKey(clientId, phone), convo);
  const idxKey = 'convos-index/' + clientId;
  const idx = (await getJsonOrThrow(idxKey, {})) || {};
  idx[phone] = { updated_at: convo.updated_at, status: convo.status, service: convo.service || '', name: convo.name || '' };
  await putJson(idxKey, idx);
  await mergeBoardEntry(clientId, phone);
}
async function saveConvo(clientId, phone, convo) {
  return withKeyLock(`convo/${clientId}/${encodeURIComponent(phone)}`, () =>
    saveConvoUnlocked(clientId, phone, convo)
  );
}
async function listConvos(clientId) {
  const idx = (await getJsonOrThrow('convos-index/' + clientId, {})) || {};
  const convos = await Promise.all(Object.keys(idx).map(phone => getConvo(clientId, phone)));
  return convos.filter(Boolean).sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

// ---- leads (one per conversation, created when qualified) ----
async function saveLead(clientId, phone, lead) {
  lead.updated_at = new Date().toISOString();
  await putJson('leads/' + clientId + '/' + encodeURIComponent(phone), lead);
  await mergeBoardEntry(clientId, phone);
}
async function listLeads(clientId) {
  const convos = await listConvos(clientId);
  return Promise.all(convos.map(async (c) => {
    const l = await getJson('leads/' + clientId + '/' + encodeURIComponent(c.customer_phone), null);
    return { phone: c.customer_phone, convo: c, lead: l };
  }));
}

// ---- board snapshot: O(1) read model ----
// The board API used to fan out into 2N+2 blob reads per page load (index + every convo +
// every lead) — 0.5-1s for ~20 conversations. Every write now incrementally maintains a
// single aggregated snapshot blob per client, so the board is ONE blob read regardless
// of conversation count. Worst-case write race loses one entry update; the next write to
// that conversation heals it, and board.js rebuilds the whole snapshot if it's ever missing.
function convoToEntry(phone, convo, lead) {
  const explicitOutcome = convo.lead_status === 'WON' ? 'booked'
    : convo.lead_status === 'LOST' ? 'lost'
    : convo.lead_status ? null
    : (lead && lead.outcome) || convo.outcome || null;
  return {
    phone,
    name: convo.name || null,
    service: convo.service || null,
    urgency: convo.urgency || null,
    status: convo.status,
    summary: convo.summary || null,
    address: convo.address || null,
    callback_time: convo.callback_time || (lead && lead.callback_time) || null,
    preferred_service_time: convo.preferred_service_time || (lead && lead.preferred_service_time) || null,
    created_at: convo.created_at || (lead && lead.created_at) || null,
    lead_status: convo.lead_status || null,
    owner_ack_at: convo.owner_ack_at || null,
    follow_up_at: convo.follow_up_at || null,
    followup_reminded_at: convo.followup_reminded_at || null,
    notes: Array.isArray(convo.notes) ? convo.notes.slice(-50) : [],
    updated_at: convo.updated_at,
    qualified: !!lead,
    won_amount: typeof convo.won_amount === 'number' && isFinite(convo.won_amount) ? convo.won_amount : (lead && typeof lead.won_amount === 'number' && isFinite(lead.won_amount) ? lead.won_amount : null),
    warm_sent_at: convo.warm_sent_at || null,
    review_request_at: convo.review_request_at || null,
    review_sent_at: convo.review_sent_at || null,
    has_review_consent: !!convo.written_consent_at,
    assigned_to: convo.assigned_to || null,
    assigned_at: convo.assigned_at || null,
    // Board texting permission, derived here so the board read stays one blob:
    // consent on file or a real inbound text means we may reply in-board;
    // a STOP (with no later START) always wins.
    sms_has_consent: !!(convo.written_consent_at || convo.sms_consent ||
      (convo.messages || []).some(m => m.direction === 'in' && !m.voice_only && !m.call_sid)),
    sms_opted_out: (() => {
      if (convo.sms_opted_out_at) return true;
      let out = false;
      for (const m of convo.messages || []) {
        if (m.direction !== 'in' || m.voice_only) continue;
        const body = String(m.body || '').trim();
        if (/^(stop|unsubscribe|leave me alone)\b/i.test(body)) out = true;
        else if (/^(start|unstop)\b/i.test(body)) out = false;
      }
      return out;
    })(),
    outcome: explicitOutcome,
    outcome_history: Array.isArray(convo.outcome_history) ? convo.outcome_history : [],
    acked: !!convo.owner_ack_at,
    is_spam: !!convo.is_spam,
    recording_url: convo.recording_url || (lead && lead.recording_url) || null,
    transcript: convo.transcript || (lead && lead.transcript) || null,
    duration_sec: convo.duration_sec != null ? convo.duration_sec : (lead && lead.duration_sec != null ? lead.duration_sec : null),
    retell_call_id: convo.retell_call_id || (lead && lead.retell_call_id) || null,
    messages: (convo.messages || []).slice(-30).map(m => ({ direction: m.direction, body: m.body, at: m.at }))
  };
}
async function mergeBoardEntry(clientId, phone) {
  try {
    const [convo, lead] = await Promise.all([
      getConvo(clientId, phone),
      getJson('leads/' + clientId + '/' + encodeURIComponent(phone), null)
    ]);
    if (!convo) return;
    await withKeyLock(`board/${clientId}`, async () => {
      const key = 'board/' + clientId;
      const snap = (await getJsonOrThrow(key, null)) || { v: 1, entries: {} };
      snap.entries[phone] = convoToEntry(phone, convo, lead);
      snap.updated_at = new Date().toISOString();
      await putJson(key, snap);
    });
  } catch (e) { console.error('board snapshot merge failed', clientId, phone, e); }
}
async function readBoardSnapshot(clientId) {
  return getJson('board/' + clientId, null);
}

async function loadBoardEntries(clientId, dependencies = {}) {
  const readSnapshot = dependencies.readBoardSnapshot || readBoardSnapshot;
  const readLeads = dependencies.listLeads || listLeads;
  const writeJson = dependencies.putJson || putJson;
  const snap = await readSnapshot(clientId);
  if (snap && snap.entries && Object.keys(snap.entries).length) {
    return Object.values(snap.entries)
      .sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
  }

  const leads = await readLeads(clientId);
  const mapped = leads.map(l => convoToEntry(l.phone, l.convo, l.lead));
  const entries = {};
  for (const entry of mapped) entries[entry.phone] = entry;
  await writeJson('board/' + clientId, { v: 1, entries, updated_at: new Date().toISOString() });
  return mapped;
}

module.exports = { readStrict, updateJson, removeClient, getClientByNumber, saveClient, listClients, getConvo, saveConvo, listConvos, saveLead, listLeads, getJson, getJsonOrThrow, putJson, putJsonIfNew, deleteKey, mergeBoardEntry, readBoardSnapshot, loadBoardEntries };
