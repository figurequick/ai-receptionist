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

// Payment trigger: when a founding-deferred client's FIRST job gets marked booked,
// the deferral promise converts — automatically. The shop owner gets a congratulations
// text with the setup activation, zero action required from anyone. If the payment
// link isn't configured, Jacob gets a one-tap notification instead of silence.
async function triggerPaymentCheck(client, convo) {
  if (!convo || convo.outcome !== 'booked') return;
  if (client.payment_triggered_at || client.terms !== 'founding') return;
  const { putJson, getJson } = require('../lib/store');
  const twilio = require('../lib/twilio');
  const mail = require('../lib/mail');
  client.payment_triggered_at = new Date().toISOString();
  await putJson('clients/' + client.id, client);
  const link = process.env.FOUNDING_PAYMENT_LINK;
  try {
    if (link && client.owner_phone) {
      await twilio.sendSms(client.twilio_number, client.owner_phone,
        `Congrats on the first booked job — that's the system proving itself. As agreed, founding terms activate now: setup spread over months 1-3, nothing else changes. Details: ${link} — and thank you for betting on us early. — Jacob, Trade Toolsmith`);
    }
    if (mail.enabled()) {
      await mail.send({
        to: process.env.OWNER_SMS_EMAIL || process.env.OWNER_EMAIL,
        subject: `PAYMENT TRIGGER: ${client.business_name} booked their first job`,
        text: `${client.business_name}'s first booked job was just confirmed${convo.name ? ' (' + convo.name + ')' : ''}.

${link ? 'The founding payment link was sent automatically.' : 'NO FOUNDING_PAYMENT_LINK configured — set it in Netlify env and send it manually this time.'}

This is the moment the company made its first dollar of provable value.`
      });
    }
  } catch (e) { console.error('payment trigger send failed', e); }
}

exports.triggerPaymentCheck = triggerPaymentCheck;

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const clients = await listClients();
  const client = clients.find(c => c.id === q.client);
  if (!client || !client.board_token || client.board_token !== q.token || !q.phone) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest report you received.') };
  }
  // No outcome param → chooser page with big tappable buttons. SMS link previews
  // (Google Messages auto-fetches links) can only ever reach this harmless page —
  // never an outcome mutation. Two bare outcome URLs in one text would self-corrupt.
  if (!q.outcome) {
    const chooser = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Mark this lead</title><style>
body{font-family:system-ui;margin:0;background:#0b1b2b;min-height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}
h1{color:#fff;font-size:20px;margin-bottom:6px;text-align:center}
p{color:#9db2c6;font-size:14px;margin-bottom:30px;text-align:center}
a.b{display:flex;align-items:center;justify-content:center;width:100%;max-width:340px;padding:20px;border-radius:14px;font-size:19px;font-weight:800;text-decoration:none;margin-bottom:14px}
a.good{background:#0e8a5f;color:#fff}
a.bad{background:#26394f;color:#9db2c6}
</style></head><body>
<h1>How did it go?</h1><p>One tap — the board updates everywhere.</p>
<a class="b good" href="?client=${encodeURIComponent(q.client)}&token=${encodeURIComponent(q.token)}&phone=${encodeURIComponent(q.phone)}&outcome=booked">✓ Booked it</a>
<a class="b bad" href="?client=${encodeURIComponent(q.client)}&token=${encodeURIComponent(q.token)}&phone=${encodeURIComponent(q.phone)}&outcome=lost">Didn't land</a>
</body></html>`;
    return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: chooser };
  }
  if (!['booked', 'lost'].includes(q.outcome)) {
    return { statusCode: 403, headers: { 'Content-Type': 'text/html' }, body: page('Link not valid', 'This link has expired or is incorrect. Use the newest report you received.') };
  }
  await applyOutcome(client, q.phone, q.outcome);
  if (q.json === '1') {
    return { statusCode: 200, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ok: true, outcome: q.outcome }) };
  }
  const msg = q.outcome === 'booked'
    ? 'Marked as booked. Nice — this one counts toward your results. The conversation is wrapped up.'
    : 'Marked as lost. Noted in your numbers — the next one is already on its way.';
  const title = q.outcome === 'booked' ? 'Job booked' : 'Marked as lost';
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: page(title, msg) };
};
