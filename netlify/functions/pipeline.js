// Hit-list pipeline tracker. Single-user (Jacob), protected by ADMIN_SECRET as the token.
// GET  /.netlify/functions/pipeline?token=...        -> { prospects: [...] }
// POST { token, action, ... }                        -> same, after mutation
// Actions: update {id, fields}, touch {id, type, note}, add {prospect}, seed {prospects} (only when empty)
const { getJson, putJson } = require('../lib/store');
const { safeEqual } = require('../lib/security');

const KEY = 'pipeline/prospects';
const ok = (prospects) => ({
  statusCode: 200,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ prospects })
});
const forbidden = { statusCode: 403, body: 'forbidden' };

function auth(event) {
  const secret = process.env.ADMIN_SECRET;
  if (!secret) return false;
  let token = null;
  if (event.httpMethod === 'GET') {
    token = (event.queryStringParameters || {}).token;
  } else {
    try { token = JSON.parse(event.body || '{}').token; } catch (e) { token = null; }
  }
  return safeEqual(token, secret);
}

exports.handler = async (event) => {
  if (!auth(event)) return forbidden;

  if (event.httpMethod === 'GET') {
    return ok((await getJson(KEY, [])) || []);
  }
  if (event.httpMethod !== 'POST') return { statusCode: 405, body: 'method not allowed' };

  let d;
  try { d = JSON.parse(event.body || '{}'); } catch (e) { return { statusCode: 400, body: 'bad json' }; }
  let prospects = (await getJson(KEY, [])) || [];

  if (d.action === 'seed') {
    if (prospects.length > 0) return ok(prospects); // never overwrite
    if (!Array.isArray(d.prospects)) return { statusCode: 400, body: 'prospects must be array' };
    prospects = d.prospects.map((p, i) => ({
      id: 'p' + i + '-' + Math.random().toString(36).slice(2, 8),
      business: String(p.business || '').slice(0, 120),
      city: String(p.city || '').slice(0, 60),
      parish: String(p.parish || '').slice(0, 60),
      phone: String(p.phone || '').slice(0, 30),
      trades: String(p.trades || '').slice(0, 80),
      stage: 'new',
      follow_up: null,
      notes: '',
      touches: [],
      created: new Date().toISOString()
    }));
    await putJson(KEY, prospects);
    return ok(prospects);
  }

  if (d.action === 'add') {
    const p = d.prospect || {};
    prospects.push({
      id: 'p' + Date.now() + '-' + Math.random().toString(36).slice(2, 8),
      business: String(p.business || '').slice(0, 120),
      city: String(p.city || '').slice(0, 60),
      parish: String(p.parish || '').slice(0, 60),
      phone: String(p.phone || '').slice(0, 30),
      trades: String(p.trades || '').slice(0, 80),
      stage: 'new',
      follow_up: null,
      notes: '',
      touches: [],
      created: new Date().toISOString()
    });
    await putJson(KEY, prospects);
    return ok(prospects);
  }

  const idx = prospects.findIndex((p) => p.id === d.id);
  if (idx === -1) return { statusCode: 404, body: 'not found' };
  const p = prospects[idx];

  if (d.action === 'touch') {
    p.touches.push({ ts: new Date().toISOString(), type: String(d.type || 'note').slice(0, 20), note: String(d.note || '').slice(0, 500) });
    if (d.follow_up !== undefined) p.follow_up = d.follow_up || null;
    if (d.stage) p.stage = String(d.stage).slice(0, 20);
    prospects[idx] = p;
    await putJson(KEY, prospects);
    return ok(prospects);
  }

  if (d.action === 'update') {
    const f = d.fields || {};
    for (const k of ['business', 'city', 'parish', 'phone', 'trades', 'stage', 'follow_up', 'notes']) {
      if (f[k] !== undefined) p[k] = typeof f[k] === 'string' ? f[k].slice(0, 500) : f[k];
    }
    prospects[idx] = p;
    await putJson(KEY, prospects);
    return ok(prospects);
  }

  if (d.action === 'delete') {
    prospects.splice(idx, 1);
    await putJson(KEY, prospects);
    return ok(prospects);
  }

  return { statusCode: 400, body: 'unknown action' };
};
