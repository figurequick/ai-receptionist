// Blob-backed storage for the lead-response system.
// Stores: client configs, conversations, messages, leads.
const { getStore } = require('@netlify/blobs');

// Auto-config inside Netlify functions, with explicit fallback when the runtime context is missing.
const store = () => {
  try {
    return getStore('lead-response');
  } catch (e) {
    return getStore({
      name: 'lead-response',
      siteID: process.env.NETLIFY_SITE_ID,
      token: process.env.NETLIFY_API_TOKEN
    });
  }
};

async function getJson(key, fallback) {
  try {
    const v = await store().get(key, { type: 'json' });
    return v == null ? (fallback ?? null) : v;
  } catch (e) {
    return fallback ?? null;
  }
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

// ---- atomic read-modify-write ----
// getJson() turns a failed read into the fallback, which is fine for display but destroys data
// when the result is written back. Anything that rewrites shared state must use updateJson().
const casStore = () => {
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_API_TOKEN;
  // API access reads from the origin, so compare-and-swap never acts on a stale edge copy.
  if (siteID && token) return getStore({ name: 'lead-response', siteID, token });
  return getStore({ name: 'lead-response', consistency: 'strong' });
};

// Throws when the read fails; null only when the key really does not exist.
async function readStrict(key) {
  const found = await casStore().getWithMetadata(key, { type: 'json' });
  return found ? { data: found.data, etag: found.etag } : null;
}

const CAS_ATTEMPTS = 25;
// mutate(current|null) returns the next value, or undefined to leave the key untouched.
async function updateJson(key, mutate) {
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
    const current = await readStrict(key);
    const next = await mutate(current ? current.data : null);
    if (next === undefined) return current ? current.data : null;
    const condition = current ? { onlyIfMatch: current.etag } : { onlyIfNew: true };
    if (current && !current.etag) throw new Error(`no etag for ${key}; refusing unsafe write`);
    const result = await casStore().setJSON(key, next, condition);
    if (result && result.modified) {
      // The client reports modified:true for any non-412 response, so an empty etag means failure.
      if (!result.etag) throw new Error(`write failed for ${key}`);
      return next;
    }
    await new Promise(resolve => setTimeout(resolve, Math.random() * Math.min(20 * (attempt + 1), 250)));
  }
  throw new Error(`too much write contention on ${key}`);
}

// ---- clients (keyed by their assigned Twilio number, E.164) ----
const numberKey = number => 'numbers/' + encodeURIComponent(number);

async function getClientByNumber(toNumber) {
  const ref = await getJson(numberKey(toNumber), null);
  if (ref && ref.client_id) {
    const client = await getJson('clients/' + ref.client_id, null);
    if (client && client.twilio_number === toNumber) return client;
  }
  // Numbers saved before per-number keys existed (or by a rolled-back deploy).
  const idx = (await getJson('clients/index', {})) || {};
  const id = idx[toNumber];
  if (!id) return null;
  return getJson('clients/' + id, null);
}
// clients/index and clients/ids stay maintained so an older deploy can still route after a rollback.
async function saveClient(client) {
  await putJson('clients/' + client.id, client);
  const number = client.twilio_number;
  if (number) {
    await putJson(numberKey(number), { client_id: client.id });
    await updateJson('clients/index', idx =>
      idx && idx[number] === client.id ? undefined : { ...(idx || {}), [number]: client.id });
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
  const ids = (await getJson('clients/ids', [])) || [];
  const out = [];
  for (const id of ids) { const c = await getJson('clients/' + id, null); if (c) out.push(c); }
  return out;
}

// ---- conversations (keyed client:phone) ----
const convoKey = (clientId, phone) => 'convos/' + clientId + '/' + encodeURIComponent(phone);
async function getConvo(clientId, phone) {
  return getJson(convoKey(clientId, phone), null);
}
// Merge-on-write: concurrent webhook invocations (a customer double-texting, or voice+SMS
// arriving together) each read-modify-write the same conversation. A blind last-write-wins PUT
// loses whichever message the other invocation appended — verified in load testing 2026-12-12.
// Re-reading immediately before write and unioning messages shrinks the race window from the
// full AI-think latency (seconds) to the blob roundtrip (~100ms). Message identity is
// at+body+direction+call_sid+failed; scalar fields prefer the incoming version.
async function saveConvo(clientId, phone, convo) {
  convo.updated_at = new Date().toISOString();
  const existing = await getJson(convoKey(clientId, phone), null);
  if (existing && Array.isArray(existing.messages) && Array.isArray(convo.messages)) {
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
    for (const f of ['owner_ack_at', 'outcome', 'outcome_at', 'warm_sent_at', 'review_sent_at', 'review_request_at']) {
      if (outcomeReset && (f === 'outcome' || f === 'outcome_at')) continue;
      if (existing[f] && !convo[f]) convo[f] = existing[f];
    }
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
  const idx = (await getJson(idxKey, {})) || {};
  idx[phone] = { updated_at: convo.updated_at, status: convo.status, service: convo.service || '', name: convo.name || '' };
  await putJson(idxKey, idx);
  await mergeBoardEntry(clientId, phone);
}
async function listConvos(clientId) {
  const idx = (await getJson('convos-index/' + clientId, {})) || {};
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
  return {
    phone,
    name: convo.name || null,
    service: convo.service || null,
    urgency: convo.urgency || null,
    status: convo.status,
    summary: convo.summary || null,
    address: convo.address || null,
    updated_at: convo.updated_at,
    qualified: !!lead,
    outcome: (lead && lead.outcome) || convo.outcome || null,
    outcome_history: Array.isArray(convo.outcome_history) ? convo.outcome_history : [],
    acked: !!convo.owner_ack_at,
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
    const key = 'board/' + clientId;
    const snap = (await getJson(key, null)) || { v: 1, entries: {} };
    snap.entries[phone] = convoToEntry(phone, convo, lead);
    snap.updated_at = new Date().toISOString();
    await putJson(key, snap);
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

module.exports = { readStrict, updateJson, removeClient, getClientByNumber, saveClient, listClients, getConvo, saveConvo, listConvos, saveLead, listLeads, getJson, putJson, putJsonIfNew, deleteKey, mergeBoardEntry, readBoardSnapshot, loadBoardEntries };
