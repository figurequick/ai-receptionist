// One-tap approve-and-send: Jacob reviews the plan, taps the link, customer gets it.
const { getJson, putJson } = require('../lib/store');
const { send, enabled } = require('../lib/mail');

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font-family:system-ui;max-width:560px;margin:60px auto;padding:0 20px;text-align:center;color:#0b1b2b}h1{font-size:22px}</style></head><body><h1>${title}</h1><p>${body}</p></body></html>`;

exports.handler = async (event) => {
  const q = event.queryStringParameters || {};
  const plan = await getJson('plans/' + (q.id || ''), null);
  if (!plan || plan.token !== q.token) return { statusCode: 403, body: 'forbidden' };
  if (plan.status === 'sent') {
    return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: page('Already sent', 'This plan was already sent to the customer.') };
  }
  const doc = await getJson('plans-html/' + q.id, null);
  if (!doc || !enabled()) return { statusCode: 500, body: 'missing doc or mail' };

  // GET with ?confirm=1 actually sends — plain GET shows a confirm page, so an
  // accidental tap or link-prefetch can never fire a customer-facing email.
  if (q.confirm !== '1') {
    return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: page('Send this plan?',
      `This will email the plan to <b>${plan.lead.email}</b>.<br><br><a href="?id=${q.id}&token=${q.token}&confirm=1" style="display:inline-block;background:#f26a1b;color:#fff;font-weight:800;padding:14px 28px;border-radius:10px;text-decoration:none;margin-top:8px">Confirm — send it</a>`) };
  }

  await send({
    to: plan.lead.email,
    subject: `Your lead-response plan — ${plan.lead.business || 'inside'}`,
    html: doc.html
  });
  plan.status = 'sent';
  plan.sent_at = new Date().toISOString();
  await putJson('plans/' + q.id, plan);
  return { statusCode: 200, headers: { 'Content-Type': 'text/html' }, body: page('Sent.', `The plan is on its way to <b>${plan.lead.email}</b>. They reply straight to you — now it's a conversation.`) };
};
