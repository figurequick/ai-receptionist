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
async function saveConvo(clientId, phone, convo) {
  convo.updated_at = new Date().toISOString();
  await putJson(convoKey(clientId, phone), convo);
  const idxKey = 'convos-index/' + clientId;
  const idx = (await getJson(idxKey, {})) || {};
  idx[phone] = { updated_at: convo.updated_at, status: convo.status, service: convo.service || '', name: convo.name || '' };
  await putJson(idxKey, idx);
}
async function listConvos(clientId) {
  const idx = (await getJson('convos-index/' + clientId, {})) || {};
  const out = [];
  for (const phone of Object.keys(idx)) {
    const c = await getConvo(clientId, phone);
    if (c) out.push(c);
  }
  return out.sort((a, b) => (b.updated_at || '').localeCompare(a.updated_at || ''));
}

// ---- leads (one per conversation, created when qualified) ----
async function saveLead(clientId, phone, lead) {
  lead.updated_at = new Date().toISOString();
  await putJson('leads/' + clientId + '/' + encodeURIComponent(phone), lead);
}
async function listLeads(clientId) {
  const convos = await listConvos(clientId);
  const out = [];
  for (const c of convos) {
    const l = await getJson('leads/' + clientId + '/' + encodeURIComponent(c.customer_phone), null);
    out.push({ phone: c.customer_phone, convo: c, lead: l });
  }
  return out;
}

module.exports = { getClientByNumber, saveClient, listClients, getConvo, saveConvo, listConvos, saveLead, listLeads, getJson, putJson, deleteKey };
