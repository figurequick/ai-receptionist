// Owner marks what happened with a lead: booked or lost.
// Tapped from the weekly report email or the lead board. One tap, no login.
const { listClients, getConvo, saveConvo, getJson, putJson } = require('../lib/store');

const page = (title, msg) => `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>
<style>body{font-family:-apple-system,'Segoe UI',Roboto,sans-serif;background:#0b1b2b;color:#fff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;text-align:center;padding:20px}
.card{background:#12263a;border-radius:14px;padding:34px 30px;max-width:420px;box-shadow:0 8px 30px rgba(0,0,0,.4)}
h1{font-size:22px;margin:0 0 10px;color:#ff8a45}p{color:#c9d5e1;line-height:1.5;margin:0}</style></head>
<body><div class="card"><h1>${title}</h1><p>${msg}</p></div></body></html>`;

async function applyOutcome(client, phone, outcome) {
  const leadKey = 'leads/' + client.id + '/' + encodeURIComponent(phone);
  const lead = await getJson(leadKey, null);
  if (lead) {
    lead.outcome = outcome;
    lead.outcome_at = new Date().toISOString();
    await putJson(leadKey, lead);
  }
  const convo = await getConvo(client.id, phone);
  if (convo) {
    convo.outcome = outcome;
    convo.outcome_at = new Date().toISOString();
    if (outcome === 'booked') {
      convo.status = 'closed';
      // review generation: queue a Google review request for 3 days after the job
      if (!convo.review_sent_at && client.google_review_link) {
        convo.review_request_at = new Date(Date.now() + 3 * 24 * 3600e3).toISOString();
      }
    }
    await saveConvo(client.id, phone, convo);
    if (outcome === 'booked') { try { await triggerPaymentCheck(client, convo); } catch (e) { console.error(e); } }
  }
  return !!(lead || convo);
}

// A successful founder notification is required before the one-time trigger is finalized.
async function triggerPaymentCheck(client, convo) {
  if (!convo || convo.outcome !== 'booked') return;
  if (client.payment_triggered_at || client.terms !== 'founding') return;
  const { getJson, putJson } = require('../lib/store');
  const mail = require('../lib/mail');
  client.payment_triggered_at = new Date().toISOString();
  await putJson('clients/' + client.id, client);
  if (!mail.enabled()) return;
  try {
    const result = await mail.send({
      to: process.env.OWNER_SMS_EMAIL || process.env.OWNER_EMAIL,
      subject: `PAYMENT TRIGGER: ${client.business_name} booked their first job`,
      text: `${client.business_name}'s first booked job was just confirmed${convo.name ? ' (' + convo.name + ')' : ''}. End their trial now in Stripe: Customers → ${client.business_name} → subscription → End trial now. If they have no card on file, send them https://buy.stripe.com/14A6oGdQie4K8dggp0g3605.`
    });
    if (!(result && result.ok)) throw new Error('founder email did not succeed');
  } catch (e) {
    const latest = (await getJson('clients/' + client.id, null)) || client;
    delete latest.payment_triggered_at;
    delete client.payment_triggered_at;
    console.error('payment trigger founder email failed', e);
    await putJson('clients/' + client.id, latest);
    return;
  }
  if (client.owner_email) {
    try {
      await mail.send({
        to: client.owner_email,
        subject: 'Your first booked job through Trade Toolsmith',
        text: "Congratulations on the first booked job from your Trade Toolsmith line. As agreed, your $197/month founding plan starts today and is billed to the card you saved at setup. Your rate stays locked while you're subscribed. Thank you for being a founding shop. — Jacob, Trade Toolsmith"
      });
    } catch (e) { console.error('payment trigger owner email failed', e); }
  }
}

exports.triggerPaymentCheck = triggerPaymentCheck;

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const clients = await listClients();
  const client = clients.find(c => c.id === q.client);
  if (!client || !client.board_token || client.board_token !== q.token || !q.phone || !['booked', 'lost'].includes(q.outcome || '')) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest report you received.') };
  }
  let targetClient = client;
  if (q.lead_client && q.lead_client !== q.client) {
    if (!Array.isArray(client.board_merge) || !client.board_merge.includes(q.lead_client)) {
      return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest report you received.') };
    }
    targetClient = clients.find(c => c.id === q.lead_client);
    if (!targetClient) {
      return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest report you received.') };
    }
  }
  await applyOutcome(targetClient, q.phone, q.outcome);
  if (q.json === '1') {
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, outcome: q.outcome }) };
  }
  const msg = q.outcome === 'booked'
    ? 'Marked as booked. Nice — this one counts toward your results. The conversation is wrapped up.'
    : 'Marked as lost. Noted in your numbers — the next one is already on its way.';
  const title = q.outcome === 'booked' ? 'Job booked' : 'Marked as lost';
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: page(title, msg) };
};
