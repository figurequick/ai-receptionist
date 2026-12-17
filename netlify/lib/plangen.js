// Sales plan generator. AI drafts the personalized plan content as structured JSON;
// a fixed enterprise template renders it — layout is NEVER model-generated, so every
// document is consistently branded. The AI writes words, not design.
const MODEL = 'claude-haiku-5-5';

async function draftPlanContent(lead) {
  const key = process.env.ANTHROPIC_API_KEY;
  if (!key) throw new Error('ANTHROPIC_API_KEY missing');
  const system = `You write personalized sales plan documents for Trade Toolsmith, an AI receptionist for plumbing and HVAC companies. When the shop can't pick up, the AI receptionist answers the call by voice in the shop's name, tells the caller it is a virtual assistant and that the call is recorded, collects the caller's name, the job, the service address, how urgent it is and the best time to call back, flags emergencies, books the job straight into the shop's Jobber or Housecall Pro schedule (shops on anything else get the lead on their Trade Toolsmith lead board) and texts the owner the details of every lead. You write in the voice of Jacob, the founder: direct, warm, plain-spoken, Louisiana-practical, never corporate. You are writing TO the owner of a specific shop, using what they told us.

Voice rules:
- Write like a smart person who read their note carefully, not a marketing machine
- Short sentences. No jargon. No "leverage", "optimize", "solutions"
- Never fabricate their numbers — use only what they gave; where they didn't give a number, use conservative framing ("even if it's only...")
- Never name competitors in the document
- Confident but never hypey; the math carries the persuasion
- Describe only what the product does as stated above. Never say it texts customers, gives prices or quotes, collects photos, sends follow-ups, books into ServiceTitan, or connects to any software other than Jobber or Housecall Pro
- Never write a phone number, email address or web address anywhere in the document; contact details are added separately

Return ONLY valid JSON, no markdown fences:
{
  "opening": "2-3 sentences proving you read their note — mirror their exact situation back, reference their own words naturally",
  "leak_math": "3-4 sentences quantifying their monthly loss in dollars using their numbers; conservative and honest",
  "how_it_works": "3-4 sentences describing exactly what happens from the moment a call goes unanswered, specific to their trade",
  "sample_scenario_1": {"title": "short title e.g. 'Emergency burst pipe, 9:40 PM'", "customer": "what the caller says first", "reply": "what the AI receptionist says back, in their company's name", "outcome": "one-line outcome note"},
  "sample_scenario_2": {"title": "...", "customer": "...", "reply": "...", "outcome": "..."},
  "sample_scenario_3": {"title": "...", "customer": "...", "reply": "...", "outcome": "..."},
  "owner_experience": "2-3 sentences on what they personally see and do: the text alert for each lead, the job already booked in Jobber or Housecall Pro (or on the lead board), and staying in control",
  "recovery_math": "3-4 sentences: conservative payback framing against the $197/month founding rate — jobs recovered to break even, then upside",
  "close": "2-3 sentences: founding terms, guarantee, and the single next step — confident, not pushy"
}`;
  const user = `Their form submission:
- Name: ${lead.name || 'unknown'}
- Business: ${lead.business || 'unknown'}
- Trade: ${lead.trade || 'plumbing/HVAC'}
- Phone: ${lead.phone || 'not given'}
- How they handle leads today: ${lead.current_method || 'not specified'}
- Leads missed per week: ${lead.hours_per_week || 'not specified'}
- What they told us, verbatim: "${lead.problem || 'nothing'}"

Write the plan JSON for this specific owner. Their verbatim words are the most important material — the opening must show we actually read them.${lead.enrichmentNote || ""}`;

  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: MODEL, max_tokens: 4000, system,
      messages: [{ role: 'user', content: user }]
    })
  });
  if (!r.ok) throw new Error('anthropic ' + r.status);
  const data = await r.json();
  const text = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  const cleaned = text.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch (e) {
    // truncated output: drop back to the last complete top-level field and close the object
    const cut = cleaned.lastIndexOf('",');
    if (cut > 0) {
      const repaired = cleaned.slice(0, cut + 1) + '\n}';
      try { return JSON.parse(repaired); } catch (e2) {}
    }
    throw e;
  }
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function renderPlanHtml(lead, c) {
  const scenario = (s, i) => s ? `
    <div class="scen">
      <div class="scen-h"><span class="scen-num">${i}</span>${esc(s.title)}</div>
      <div class="bubble in">${esc(s.customer)}</div>
      <div class="bubble out">${esc(s.reply)}</div>
      <div class="scen-out">${esc(s.outcome)}</div>
    </div>` : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Your lead-response plan — ${esc(lead.business || lead.name)}</title>
<style>
*{box-sizing:border-box;margin:0}
body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#eef1f5;color:#0b1b2b;line-height:1.55}
.doc{max-width:680px;margin:0 auto;background:#fff;box-shadow:0 2px 24px rgba(11,27,43,.12)}
.letterhead{background:#0b1b2b;color:#fff;padding:34px 40px 30px}
.letterhead .brand{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#f0925a;font-weight:800;margin-bottom:14px}
.letterhead h1{font-size:26px;line-height:1.25;font-weight:800}
.letterhead .for{color:#9db2c6;font-size:14px;margin-top:8px}
.body{padding:34px 40px 40px}
h2{font-size:18px;margin:30px 0 10px;padding-top:22px;border-top:1px solid #e5eaf0;font-weight:800}
h2:first-of-type{border-top:none;padding-top:0;margin-top:0}
p{margin-bottom:12px;font-size:15.5px;color:#2c3d4f}
.scen{background:#f7f9fb;border:1px solid #e5eaf0;border-radius:14px;padding:16px 18px;margin:14px 0}
.scen-h{font-weight:800;font-size:14px;margin-bottom:12px;display:flex;align-items:center;gap:9px}
.scen-num{background:#f26a1b;color:#fff;width:22px;height:22px;border-radius:7px;display:inline-flex;align-items:center;justify-content:center;font-size:12px;font-weight:800}
.bubble{max-width:88%;padding:9px 13px;border-radius:13px;font-size:14px;margin-bottom:8px}
.bubble.in{background:#e8ecf1;border-bottom-left-radius:4px}
.bubble.out{background:#0b1b2b;color:#fff;margin-left:auto;border-bottom-right-radius:4px}
.scen-out{font-size:13px;color:#0e8a5f;font-weight:700;margin-top:6px}
.terms{background:#f2f7ff;border:1px solid #d5e4fb;border-radius:14px;padding:20px 22px;margin-top:16px}
.terms b{color:#0b1b2b}
.cta{display:block;background:#f26a1b;color:#fff;text-align:center;font-weight:800;font-size:17px;padding:16px;border-radius:12px;text-decoration:none;margin-top:22px}
.foot{padding:22px 40px 30px;color:#8b9aa9;font-size:12.5px;border-top:1px solid #e5eaf0}
@media(max-width:640px){.letterhead,.body,.foot{padding-left:20px;padding-right:20px}}
</style></head>
<body><div class="doc">
<div class="letterhead">
  <div class="brand">Trade Toolsmith</div>
  <h1>Your lead-response plan</h1>
  <div class="for">Prepared for ${esc(lead.name)}${lead.business ? ' — ' + esc(lead.business) : ''} · ${new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}</div>
</div>
<div class="body">
  <h2>What you told us</h2>
  <p>${esc(c.opening)}</p>
  <h2>What it's costing you</h2>
  <p>${esc(c.leak_math)}</p>
  <h2>How your system would work</h2>
  <p>${esc(c.how_it_works)}</p>
  <h2>What your customers would experience</h2>
  ${scenario(c.sample_scenario_1, 1)}
  ${scenario(c.sample_scenario_2, 2)}
  ${scenario(c.sample_scenario_3, 3)}
  <h2>What you'd see</h2>
  <p>${esc(c.owner_experience)}</p>
  <h2>The math</h2>
  <p>${esc(c.recovery_math)}</p>
  <h2>Terms</h2>
  <div class="terms">
    <p style="margin-bottom:8px">${esc(c.close)}</p>
    <p style="font-size:13.5px;color:#4a5c6e;margin-bottom:0"><b>In writing:</b> The first 10 shops pay $197/month, locked in as long as they stay; standard price after the first 10 is $297/month. No setup fee. 400 call minutes a month are included; extra minutes are $0.35 each, and we tell you before any overage is billed. You pay nothing until it books your first real job; if no job is booked within 60 days of going live, you owe nothing. No contract, cancel anytime.</p>
  </div>
</div>
<div class="foot">Trade Toolsmith · Monroe, Louisiana · tradetoolsmith.com · (318) 374-6366<br>Questions? Just reply to the email this came in — a person reads everything.</div>
</div></body></html>`;
}

module.exports = { draftPlanContent, renderPlanHtml };
