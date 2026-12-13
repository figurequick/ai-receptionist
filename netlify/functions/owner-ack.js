// Owner taps this link (from an alert text/email or the nudge) to say "I'm on it".
// Marks the conversation acknowledged so the 15-minute nudge stays quiet.
const { listClients, getConvo, saveConvo } = require('../lib/store');

const page = (title, msg) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:#0b1b2b;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:20px}
.card{background:#12263a;border-radius:14px;padding:34px 30px;max-width:420px;box-shadow:0 8px 30px rgba(0,0,0,.4)}
h1{font-size:22px;margin:0 0 10px;color:#ff8a45}p{color:#c9d5e1;line-height:1.5;margin:0}</style></head>
<body><div class="card"><h1>${title}</h1><p>${msg}</p></div></body></html>`;

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const clients = await listClients();
  const client = clients.find(c => c.id === q.client);
  if (!client || !client.board_token || client.board_token !== q.token || !q.phone) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest alert you received.') };
  }
  const convo = await getConvo(client.id, q.phone);
  if (convo) {
    convo.owner_ack_at = convo.owner_ack_at || new Date().toISOString();
    await saveConvo(client.id, q.phone, convo);
  }
  return {
    statusCode: 200, headers: { 'Content-Type': 'text/html' },
    body: page('You\'re on it', `Marked — the system knows you're handling this one. Call or text the customer back now while they're still warm.`)
  };
};
