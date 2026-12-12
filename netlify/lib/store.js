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
async function deleteKey(key) {
  try { await store().delete(key); } catch (e) { console.error('blob delete failed', key, e); }
}

// ---- clients (keyed by their assigned Twilio number, E.164) ----
async function getClientByNumber(toNumber) {
  const idx = (await getJson('clients/index', {})) || {};
  const id = idx[toNumber];
  if (!id) return null;
  return getJson('clients/' + id, null);
}
async function saveClient(client) {
  await putJson('clients/' + client.id, client);
  const idx = (await getJson('clients/index', {})) || {};
  if (client.twilio_number) { idx[client.twilio_number] = client.id; await putJson('clients/index', idx); }
  const all = (await getJson('clients/ids', [])) || [];
  if (!all.includes(client.id)) { all.push(client.id); await putJson('clients/ids', all); }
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
// at+body+direction; scalar fields prefer the incoming version.
async function saveConvo(clientId, phone, convo) {
  convo.updated_at = new Date().toISOString();
  const existing = await getJson(convoKey(clientId, phone), null);
  if (existing && Array.isArray(existing.messages) && Array.isArray(convo.messages)) {
    const seen = new Set();
    const union = [...existing.messages, ...convo.messages].filter(m => {
      const k = (m.at || '') + '|' + (m.direction || '') + '|' + (m.body || '');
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
    if (!convo.created_at && existing.created_at) convo.created_at = existing.created_at;
  }
  await putJson(convoKey(clientId, phone), convo);
  const idxKey = 'convos-index/' + clientId;
  const idx = (await getJson(idxKey, {})) || {};
  idx[phone] = { updated_at: convo.updated_at, status: convo.status, service: convo.service || '', name: convo.name || '' };
  await putJson(idxKey, idx);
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
}
async function listLeads(clientId) {
  const convos = await listConvos(clientId);
  return Promise.all(convos.map(async (c) => {
    const l = await getJson('leads/' + clientId + '/' + encodeURIComponent(c.customer_phone), null);
    return { phone: c.customer_phone, convo: c, lead: l };
  }));
}

module.exports = { getClientByNumber, saveClient, listClients, getConvo, saveConvo, listConvos, saveLead, listLeads, getJson, putJson, deleteKey };
