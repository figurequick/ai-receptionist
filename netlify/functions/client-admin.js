// Admin endpoint for onboarding clients. Protected by ADMIN_SECRET.
// POST {secret, client:{...}} or {secret, provision:{client:{id, business_name, ...}, area_code}}
const { saveClient, listClients, listConvos, getConvo, getJson, putJson, deleteKey, removeClient } = require('../lib/store');
const { provisionContractor, setSubaccountStatus } = require('../lib/provision');
const { boardShortUrl } = require('../lib/links');
const { termsAcceptUrl } = require('../lib/terms');
const { JOBBER_REDIRECT_URI } = require('../lib/jobber');
const crypto = require('crypto');

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method' };
  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  if (!process.env.ADMIN_SECRET || d.secret !== process.env.ADMIN_SECRET) return { statusCode: 403, body: 'forbidden' };

  if (d.terms_link) {
    const clientId = d.terms_link.client_id;
    if (!clientId) return { statusCode: 400, body: 'need client_id' };
    const client = await getJson('clients/' + clientId, null);
    if (!client) return { statusCode: 404, body: 'client not found' };
    if (!client.terms_token) {
      client.terms_token = crypto.randomBytes(16).toString('hex');
      await putJson('clients/' + client.id, client);
    }
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ok: true,
        url: termsAcceptUrl(client),
        accepted: client.terms_acceptance || null
      })
    };
  }

  if (d.jobber_link) {
    const clientId = d.jobber_link.client_id;
    if (!clientId) return { statusCode: 400, body: 'need client_id' };
    const client = await getJson('clients/' + clientId, null);
    if (!client) return { statusCode: 404, body: 'client not found' };
    if (!client.jobber_token) {
      client.jobber_token = crypto.randomBytes(16).toString('hex');
      await putJson('clients/' + client.id, client);
    }
    const jobberTokens = await getJson('jobber/' + client.id, null);
    const result = {
      ok: true,
      url: `${JOBBER_REDIRECT_URI}?c=${encodeURIComponent(client.id)}&t=${encodeURIComponent(client.jobber_token)}`,
      connected: jobberTokens && jobberTokens.refresh_token ? client.jobber_connected_at || null : null,
      account: client.jobber_account_name || null
    };
    if (client.jobber_connected_at && !jobberTokens) result.needs_reconnect = true;
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(result)
    };
  }

  if (d.provision) {
    const input = d.provision;
    const requested = input.client || {};
    if (!requested.id || !requested.business_name) return { statusCode: 400, body: 'need client id and business_name' };
    const existing = await getJson('clients/' + requested.id, null);
    if (existing && existing.twilio_number && !existing.twilio_subaccount_sid) {
      return { statusCode: 409, body: 'client already has a main-account number' };
    }

    try {
      const provisioned = await provisionContractor({
        clientId: requested.id,
        areaCode: input.area_code,
        nearNumber: input.near_number || requested.owner_phone,
        existing: existing || {},
        onSubaccount: async sid => {
          const partial = Object.assign({}, existing || {}, requested, {
            id: requested.id,
            twilio_subaccount_sid: sid
          });
          delete partial.twilio_number;
          delete partial.twilio_number_sid;
          await saveClient(partial);
        }
      });
      const client = Object.assign({}, existing || {}, requested, {
        id: requested.id,
        twilio_number: provisioned.number,
        twilio_number_sid: provisioned.numberSid,
        twilio_subaccount_sid: provisioned.subaccountSid,
        sms_disabled: true,
        missed_call_sms: false,
        ai_receptionist: true,
        active: true,
        board_token: (existing && existing.board_token) || requested.board_token || crypto.randomBytes(16).toString('hex'),
        created_at: (existing && existing.created_at) || requested.created_at || new Date().toISOString()
      });
      await saveClient(client);
      return {
        statusCode: 200,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ok: true,
          number: provisioned.number,
          subaccount_sid: provisioned.subaccountSid,
          board_url: boardShortUrl(client)
        })
      };
    } catch (error) {
      console.error('client provisioning failed', error);
      const noNumbers = String(error && error.message || '').startsWith('no local numbers available in area code ');
      return { statusCode: noNumbers ? 409 : 502, body: String(error && error.message || 'provision failed') };
    }
  }

  if (d.suspend || d.reactivate) {
    const action = d.suspend ? 'suspend' : 'reactivate';
    const id = (d[action] || {}).id;
    if (!id) return { statusCode: 400, body: 'need id' };
    const client = await getJson('clients/' + id, null);
    if (!client || !client.twilio_subaccount_sid) return { statusCode: 409, body: 'client requires a subaccount' };
    try {
      await setSubaccountStatus(client.twilio_subaccount_sid, action === 'suspend' ? 'suspended' : 'active');
      client.active = action === 'reactivate';
      await saveClient(client);
      return { statusCode: 200, body: JSON.stringify({ ok: true }) };
    } catch (error) {
      console.error(`client ${action} failed`, error);
      return { statusCode: 502, body: String(error && error.message || `${action} failed`) };
    }
  }

  // Self-service oversight: {secret, self_serve:true} lists accounts and founding slots.
  if (d.self_serve) {
    const tenants = require('../lib/tenants');
    const provisioning = require('../lib/provisioning');
    const offer = require('../lib/offer');
    const accounts = [];
    for (const id of await tenants.listIds()) {
      const t = await tenants.get(id);
      accounts.push({
        id, email: t.account_email, state: provisioning.lifecycle(t), plan: t.billing.plan || null,
        billing: t.billing.status, number: t.provisioning.number || null,
        provisioning_error: t.provisioning.error || null, attempts: t.provisioning.attempts || 0
      });
    }
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ accounts, founding: await offer.read(), notify_failures: await getJson('notify-failures', []) })
    };
  }

  if (d.retry_provisioning) {
    const tenants = require('../lib/tenants');
    const provisioning = require('../lib/provisioning');
    const id = d.retry_provisioning.id;
    await tenants.update(id, t => {
      if (!['failed', 'needs_input'].includes(t.provisioning.status)) return undefined;
      t.provisioning = { ...t.provisioning, status: null, attempts: 0, error: null };
      return t;
    });
    const queued = await provisioning.maybeQueue(id);
    if (queued) await provisioning.invoke(id);
    return { statusCode: queued ? 200 : 409, body: JSON.stringify({ ok: queued }) };
  }

  if (d.release_founding_slot) {
    await require('../lib/offer').release(d.release_founding_slot.id, { admin: true });
    return { statusCode: 200, body: JSON.stringify({ ok: true }) };
  }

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
    for (const [number, cid] of Object.entries(numIdx)) await putJson('numbers/' + encodeURIComponent(number), { client_id: cid });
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
    await removeClient(id);
    return { statusCode: 200, body: JSON.stringify({ ok: true, deleted: id }) };
  }

  const c = d.client || {};
  if (!c.id || !c.business_name || !c.twilio_number) return { statusCode: 400, body: 'need id, business_name, twilio_number' };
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
