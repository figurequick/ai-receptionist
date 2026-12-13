// Background worker: enrich + AI-draft the personalized plan, store it, notify Jacob
// with review + approve-to-send links. Triggered by submission-created; never blocks the lead's response.
const { draftPlanContent, renderPlanHtml } = require('../lib/plangen');
const { enrichLead } = require('../lib/enrich');
const { getJson, putJson } = require('../lib/store');
const { send, enabled } = require('../lib/mail');
const crypto = require('crypto');

exports.handler = async (event) => {
  const secret = process.env.INTERNAL_WEBHOOK_SECRET;
  const params = new URLSearchParams(event.body || '');
  if (!secret || params.get('secret') !== secret) return { statusCode: 403, body: 'forbidden' };

  const lead = {
    name: params.get('name'), business: params.get('business'), trade: params.get('trade'),
    email: params.get('email'), phone: params.get('phone'),
    current_method: params.get('current_method'), hours_per_week: params.get('hours_per_week'),
    problem: params.get('problem'), intent: params.get('intent')
  };
  if (!lead.email) return { statusCode: 400, body: 'no email' };

  const planId = crypto.randomBytes(9).toString('hex');
  const token = crypto.randomBytes(18).toString('hex');

  // enrichment — verified data only
  let enrichment = null;
  try { enrichment = await enrichLead(lead); } catch (e) { console.error('enrich failed', e); }

  // build enrichment briefing for the AI — only facts, labeled
  const facts = [];
  if (enrichment && enrichment.phone) {
    if (enrichment.phone.lineType === 'mobile') facts.push('Their phone is a mobile line — they run the business from a cell phone, like most owners.');
    if (enrichment.phone.lineType === 'landline') facts.push('Their phone is a landline — likely an office line, possibly with an answering setup.');
    if (enrichment.phone.carrier) facts.push(`Carrier: ${enrichment.phone.carrier}.`);
  }
  if (enrichment && enrichment.business && enrichment.business.found) {
    const b = enrichment.business;
    if (b.reviewCount) facts.push(`Public record shows roughly ${b.reviewCount} reviews${b.rating ? ' with about a ' + b.rating + '-star rating' : ''} — they're established and care about reputation.`);
    if (b.since) facts.push(`In business since approximately ${b.since}.`);
  }
  const enrichmentNote = facts.length
    ? `\n\nVerified facts about their business (use naturally IF relevant, never forced, never invented beyond these):\n${facts.map(f => '- ' + f).join('\n')}`
    : '\n\nNo verified public facts were found — rely entirely on what they told us. Do NOT invent reputation, size, or history.';

  let content, html;
  try {
    content = await draftPlanContent({ ...lead, enrichmentNote });
    html = renderPlanHtml(lead, content);
  } catch (e) {
    console.error('plan generation failed', e);
    if (enabled()) await send({
      to: process.env.OWNER_SMS_EMAIL || 'pro.flowify@gmail.com',
      subject: 'Plan generation FAILED — write manually',
      text: `Lead: ${lead.name} (${lead.business}) ${lead.email}\nNote: ${lead.problem}\n\nThe AI plan generator errored: ${e.message}. Write this one by hand.`
    });
    return { statusCode: 500, body: 'generation failed' };
  }

  await putJson('plans/' + planId, {
    id: planId, token, lead, content, enrichment,
    created_at: new Date().toISOString(), status: 'draft'
  });
  await putJson('plans-html/' + planId, { html });

  const base = 'https://tradetoolsmith.com/.netlify/functions';
  const reviewUrl = `${base}/plan-view?id=${planId}&token=${token}`;
  const sendUrl = `${base}/plan-send?id=${planId}&token=${token}`;

  if (enabled()) {
    await send({
      to: process.env.OWNER_SMS_EMAIL || 'pro.flowify@gmail.com',
      subject: `${lead.intent === 'Start right away' ? 'HOT — ' : ''}Plan ready for review: ${lead.name} (${lead.business || lead.trade})`,
      text: `The AI-drafted plan is ready. Review it, then send with one tap — or edit your own version first.\n\nLead: ${lead.name} — ${lead.business || ''}\nTrade: ${lead.trade}\nMisses/wk: ${lead.hours_per_week}\nTheir words: "${(lead.problem || '').slice(0, 200)}"\n\nREVIEW THE PLAN:\n${reviewUrl}\n\nAPPROVE & SEND TO CUSTOMER:\n${sendUrl}\n\n(The customer gets it as a formatted email the moment you tap send.)`
    });
  }
  return { statusCode: 200, body: 'drafted' };
};
