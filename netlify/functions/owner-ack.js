// One-tap "I'm on it" link from owner lead alerts.
// GET renders a confirmation button (scanner-safe); POST records the acknowledgment atomically.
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
      const parsed = event.headers && /json/i.test(event.headers['content-type'] || event.headers['Content-Type'] || '')
        ? JSON.parse(event.body)
        : Object.fromEntries(new URLSearchParams(event.body));
      Object.assign(q, parsed);
    } catch (e) {}
  }
  return q;
}

exports.handler = async (event) => {
  const q = readParams(event);
  const clients = await listClients();
  const client = clients.find(c => c.id === q.client);
  if (!client || !client.board_token || !safeTokenEqual(client.board_token, q.token) || !q.phone) {
    return {
      statusCode: 403,
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      body: page('Link not valid', '<p>This link has expired or is incorrect. Use the newest alert you received.</p>')
    };
  }
  if (String(event.httpMethod || 'GET').toUpperCase() === 'GET') {
    const form = `<p>Tap below to stop reminders for this caller and mark that you are on it.</p>` +
      `<form method="POST" action="/.netlify/functions/owner-ack">` +
      `<input type="hidden" name="client" value="${esc(q.client)}">` +
      `<input type="hidden" name="token" value="${esc(q.token)}">` +
      `<input type="hidden" name="phone" value="${esc(q.phone)}">` +
      `<button type="submit">Mark: I'm on it</button></form>`;
    return {
      statusCode: 200,
      headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
      body: page('Claim this lead', form)
    };
  }
  if (String(event.httpMethod || '').toUpperCase() !== 'POST') {
    return { statusCode: 405, headers: { 'Content-Type': 'text/plain' }, body: 'method not allowed' };
  }
  const key = `convos/${client.id}/${encodeURIComponent(q.phone)}`;
  const now = new Date().toISOString();
  await updateJson(key, current => {
    if (!current) return undefined;
    return { ...current, owner_ack_at: current.owner_ack_at || now, updated_at: now };
  });
  await mergeBoardEntry(client.id, q.phone);
  return {
    statusCode: 200,
    headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
    body: page("You're on it", `<p>Marked — the system knows you're handling this one. Call or text the customer back now while they're still warm.</p>`)
  };
};
