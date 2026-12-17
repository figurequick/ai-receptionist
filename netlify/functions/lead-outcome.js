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
// the deferral promise converts — automatically. A usable SMS sender delivers the
// congratulations and setup link; otherwise the founder email calls for manual follow-up.
async function triggerPaymentCheck(client, convo) {
  if (!convo || convo.outcome !== 'booked') return;
  if (client.payment_triggered_at || client.terms !== 'founding') return;
  const { putJson, getJson } = require('../lib/store');
  const twilio = require('../lib/twilio');
  const mail = require('../lib/mail');
  client.payment_triggered_at = new Date().toISOString();
  await putJson('clients/' + client.id, client);
  const link = process.env.FOUNDING_PAYMENT_LINK;
  let smsResult = null;
  try {
    if (client.owner_phone) {
      // Payment details are included only when the link is configured — the literal
      // string "undefined" must never reach a customer.
      // Without a link, the owner hears that Jacob follows up personally instead.
      const paymentPart = link
        ? ` As agreed, founding terms activate now: the $1,000 setup is split into 3 monthly payments of $333 (months 1-3), then just the $297/mo flat rate — nothing else changes. Details: ${link}`
        : ` Jacob will personally follow up today with the simple payment setup — nothing else changes about your service.`;
      const from = process.env.OWNER_ALERT_FROM_NUMBER || (client.sms_disabled ? null : client.twilio_number);
      if (from) {
        try {
          smsResult = await twilio.sendSms(from, client.owner_phone,
            `Congrats on the first booked job — that's the system proving itself.${paymentPart} — and thank you for betting on us early. — Jacob, Trade Toolsmith`);
        } catch (e) { console.error('payment trigger SMS failed', e); }
      }
    }
    if (mail.enabled()) {
      await mail.send({
        to: process.env.OWNER_SMS_EMAIL || process.env.OWNER_EMAIL,
        subject: `PAYMENT TRIGGER: ${client.business_name} booked their first job`,
        text: `${client.business_name}'s first booked job was just confirmed${convo.name ? ' (' + convo.name + ')' : ''}.

${link
    ? (smsResult && smsResult.sid
      ? 'The founding payment link was sent automatically.'
      : 'The founding payment link text was NOT delivered (no alert number configured, or the line is voice-only). The link must be sent manually.')
    : 'NO FOUNDING_PAYMENT_LINK configured — set it in Netlify env and send it manually this time.'}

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
