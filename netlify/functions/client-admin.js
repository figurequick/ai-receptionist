// Admin endpoint for onboarding clients. Protected by ADMIN_SECRET.
// POST {secret, client:{id, business_name, trade, city, twilio_number, owner_email, owner_phone, owner_first_name, notes, booking_url, voice_greeting}}
const { saveClient, listClients, listConvos, getConvo, getJson, putJson, deleteKey } = require('../lib/store');
const crypto = require('crypto');
const { safeEqual } = require('../lib/security');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!safeEqual(d.secret, process.env.ADMIN_SECRET)) return { statusCode: 403, body: 'forbidden' };

  if (d.list) {
    const clients = await listClients();
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(clients.map(c => ({ id: c.id, business_name: c.business_name, twilio_number: c.twilio_number, active: c.active }))) };
  }


  // Full data export for backup: POST {secret, backup:true}
  if (d.backup) {
    const ids = (await getJson('clients/ids', [])) || [];
    const out = { exported_at: new Date().toISOString(), clients: {}, convos: {}, leads: {}, indexes: {}, client_ids: ids };
    for (const cid of ids) {
      out.clients[cid] = await getJson('clients/' + cid);
      const idx = (await getJson('convos-index/' + cid, {})) || {};
      out.indexes[cid] = idx;
      for (const phone of Object.keys(idx)) {
        const enc = encodeURIComponent(phone);
        out.convos[cid + '/' + phone] = await getJson('convos/' + cid + '/' + enc);
        const lead = await getJson('leads/' + cid + '/' + enc);
        if (lead) out.leads[cid + '/' + phone] = lead;
      }
    }
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(out) };
  }

  // Restore from a backup object: POST {secret, restore:<backup object>}
  if (d.restore) {
    const b = d.restore;
    if (!b || !b.client_ids) return { statusCode: 400, body: 'not a backup object' };
    let count = 0;
    await putJson('clients/ids', b.client_ids);
    for (const [cid, c] of Object.entries(b.clients || {})) { if (c) { await putJson('clients/' + cid, c); count++; } }
    for (const [cid, idx] of Object.entries(b.indexes || {})) { await putJson('convos-index/' + cid, idx); }
    for (const [k, v] of Object.entries(b.convos || {})) {
      if (!v) continue;
      const slash = k.indexOf('/');
      const cid = k.slice(0, slash), phone = k.slice(slash + 1);
      await putJson('convos/' + cid + '/' + encodeURIComponent(phone), v); count++;
    }
    for (const [k, v] of Object.entries(b.leads || {})) {
      if (!v) continue;
      const slash = k.indexOf('/');
      const cid = k.slice(0, slash), phone = k.slice(slash + 1);
      await putJson('leads/' + cid + '/' + encodeURIComponent(phone), v);
    }
    // rebuild number index
    const numIdx = {};
    for (const c of Object.values(b.clients || {})) if (c && c.twilio_number) numIdx[c.twilio_number] = c.id;
    await putJson('clients/index', numIdx);
    return { statusCode: 200, body: JSON.stringify({ ok: true, restored: count }) };
  }

  // Delete a conversation (+ its lead record + index entry): POST {secret, delete_convo:{client_id, phone}}
  if (d.delete_convo) {
    const { client_id, phone } = d.delete_convo;
    if (!client_id || !phone) return { statusCode: 400, body: 'need client_id, phone' };
    const enc = encodeURIComponent(phone);
    await deleteKey(`convos/${client_id}/${enc}`);
    await deleteKey(`leads/${client_id}/${enc}`);
    const idxKey = `convos-index/${client_id}`;
    const idx = (await getJson(idxKey, {})) || {};
    if (idx[phone]) { delete idx[phone]; await putJson(idxKey, idx); }
    return { statusCode: 200, body: JSON.stringify({ ok: true, deleted: phone }) };
  }

  // Delete a client entirely (config + all conversations): POST {secret, delete_client:{id}}
  if (d.delete_client) {
    const id = d.delete_client.id;
    if (!id) return { statusCode: 400, body: 'need id' };
    const idx = (await getJson(`convos-index/${id}`, {})) || {};
    for (const phone of Object.keys(idx)) {
      const enc = encodeURIComponent(phone);
      await deleteKey(`convos/${id}/${enc}`);
      await deleteKey(`leads/${id}/${enc}`);
    }
    await deleteKey(`convos-index/${id}`);
    await deleteKey(`clients/${id}`);
    return { statusCode: 200, body: JSON.stringify({ ok: true, deleted: id }) };
  }

  const c = d.client || {};
  if (!c.id || !c.business_name || !c.twilio_number) return { statusCode: 400, body: 'need id, business_name, twilio_number' };
  // These ids would overwrite the client index blobs and break call routing.
  if (c.id === 'ids' || c.id === 'index') return { statusCode: 400, body: 'invalid client id' };
  if (!c.board_token) c.board_token = crypto.randomBytes(16).toString('hex');
  c.active = c.active !== false;
  c.created_at = c.created_at || new Date().toISOString();
  
  await saveClient(c);
  const base = process.env.URL || 'https://tradetoolsmith.com';
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ok: true, board_url: `${base}/board.html?client=${encodeURIComponent(c.id)}&token=${c.board_token}` })
  };
};
