// Marks a lead's outcome as booked or lost.
// GET renders a confirmation button (scanner-safe); POST applies atomically and syncs Lead Board.
const crypto = require('crypto');
const { listClients, updateJson, mergeBoardEntry } = require('../lib/store');

const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function safeTokenEqual(expected, provided) {
  const a = Buffer.from(String(expected || ''), 'utf8');
  const b = Buffer.from(String(provided || ''), 'utf8');
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

const page = (title, bodyHtml) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:#0b1b2b;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:20px}
.card{background:#12263a;border-radius:14px;padding:34px 30px;max-width:420px;width:100%;box-shadow:0 8px 30px rgba(0,0,0,.4)}
h1{font-size:22px;margin:0 0 10px;color:#ff8a45}p{color:#c9d5e1;line-height:1.5;margin:0 0 18px}
button{background:#f26a1b;color:#fff;border:0;border-radius:10px;padding:12px 22px;font-size:16px;font-weight:700;cursor:pointer;width:100%}</style></head>
<body><div class="card"><h1>${esc(title)}</h1>${bodyHtml}</div></body></html>`;

function readParams(event) {
  const q = { ...(event.queryStringParameters || {}) };
  if (event.httpMethod === 'POST' && event.body) {
    try {
      const ct = event.headers && (event.headers['content-type'] || event.headers['Content-Type'] || '');
      const parsed = /json/i.test(ct) ? JSON.parse(event.body) : Object.fromEntries(new URLSearchParams(event.body));
      Object.assign(q, parsed);
    } catch (e) {}
  }
  return q;
}

async function applyOutcome(client, phone, outcome) {
  const now = new Date().toISOString();
  const leadKey = 'leads/' + client.id + '/' + encodeURIComponent(phone);
  const convoKey = 'convos/' + client.id + '/' + encodeURIComponent(phone);
  let found = false;
  await updateJson(leadKey, current => {
    if (!current) return undefined;
    found = true;
    return { ...current, outcome, outcome_at: now, lead_status: outcome === 'booked' ? 'WON' : 'LOST', updated_at: now };
  });
  await updateJson(convoKey, current => {
    if (!current) return undefined;
    found = true;
    const next = { ...current, outcome, outcome_at: now, lead_status: outcome === 'booked' ? 'WON' : 'LOST', updated_at: now };
    if (outcome === 'booked') {
      next.status = 'closed';
      if (!next.review_sent_at && client.google_review_link) {
        next.review_request_at = new Date(Date.now() + 3 * 24 * 3600e3).toISOString();
      }
    } else if (outcome === 'lost') {
      next.status = 'closed';
    }
    return next;
  });
  await mergeBoardEntry(client.id, phone);
  return found;
}

exports.handler = async (event) => {
  const q = readParams(event);
  const clients = await listClients();
  const client = clients.find(c => c.id === q.client);
  if (!client || !client.board_token || !safeTokenEqual(client.board_token, q.token) || !q.phone || !['booked', 'lost'].includes(q.outcome || '')) {
    return {
      statusCode: 403,
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      body: page('Link not valid', '<p>This link has expired or is incorrect. Use the newest report you received.</p>')
    };
  }
  let targetClient = client;
  if (q.lead_client && q.lead_client !== q.client) {
    if (!Array.isArray(client.board_merge) || !client.board_merge.includes(q.lead_client)) {
      return { statusCode: 403, headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }, body: page('Link not valid', '<p>This link has expired or is incorrect. Use the newest report you received.</p>') };
    }
    targetClient = clients.find(c => c.id === q.lead_client);
    if (!targetClient) {
      return { statusCode: 403, headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }, body: page('Link not valid', '<p>This link has expired or is incorrect. Use the newest report you received.</p>') };
    }
  }
  const method = String(event.httpMethod || 'GET').toUpperCase();
  if (method === 'GET' && q.json !== '1') {
    const label = q.outcome === 'booked' ? 'Mark job booked' : 'Mark lead lost';
    const form = `<p>Confirm to update this lead on your Lead Board.</p>` +
      `<form method="POST" action="/.netlify/functions/lead-outcome">` +
      `<input type="hidden" name="client" value="${esc(q.client)}">` +
      `<input type="hidden" name="token" value="${esc(q.token)}">` +
      `<input type="hidden" name="phone" value="${esc(q.phone)}">` +
      `<input type="hidden" name="outcome" value="${esc(q.outcome)}">` +
      (q.lead_client ? `<input type="hidden" name="lead_client" value="${esc(q.lead_client)}">` : '') +
      `<button type="submit">${esc(label)}</button></form>`;
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      body: page(label, form)
    };
  }
  if (method !== 'POST' && q.json !== '1') {
    return { statusCode: 405, headers: { 'Content-Type': 'text/plain' }, body: 'method not allowed' };
  }
  await applyOutcome(targetClient, q.phone, q.outcome);
  if (q.json === '1') {
    return { statusCode: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }, body: JSON.stringify({ ok: true, outcome: q.outcome }) };
  }
  const msg = q.outcome === 'booked'
    ? 'Marked as booked. Nice — this one counts toward your results. The conversation is wrapped up.'
    : 'Marked as lost. Noted in your numbers — the next one is already on its way.';
  const title = q.outcome === 'booked' ? 'Job booked' : 'Marked as lost';
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    body: page(title, `<p>${esc(msg)}</p>`)
  };
};
