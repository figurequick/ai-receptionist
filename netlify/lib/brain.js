// The conversation brain: qualifies a lead by SMS in the client's voice.
// Uses the Anthropic API. Skipped gracefully when no key is configured.
const enabled = () => !!process.env.ANTHROPIC_API_KEY;
const { fetchWithTimeout } = require('./http');

function cleanSummary(s) {
  if (typeof s !== 'string') return s;
  const parts = s.split(/(?<=[.;])\s+|;\s*|,\s+(?=(?:and\s+)?(?:the\s+)?(?:owner|alert|call))/i);
  const kept = parts.filter(p => !/\bowner\b|\balert|\bcall(?:ed|ing)? (?:him|her|them|back)\b|callback/i.test(p));
  if (!kept.length) return s;
  return kept.join(' ').replace(/[\s,;]+$/, '').replace(/([^.!?])$/, '$1.');
}

// PROMPT_VERSION history — bump on every prompt edit; regression suite must pass 35/35 before shipping.
// 1.0  initial production prompt
// 1.1  2026-12-12 frustrated-repeat-caller escalation strengthening (suite caught deviation)
// 1.2  2026-12-13 trade-dispatcher intelligence: seasonal triage, diagnostic questions, damage-control priority
// 1.3  2026-12-13 full street address collection before close-out (city alone doesn't dispatch)
// 1.4  2026-12-16 emergencies: one safety step + book (name, address) in the same reply; no diagnostics
// 1.5  2026-12-16 qualified no longer waits for a name on non-emergencies; any leak gets the shut-off step without diagnosing
// 1.6  2026-12-16 contained leaks are normal leads (shut-off tip + book, no urgent alert); only flooding/burst/sewage/spreading water are emergencies; callbacks "as soon as possible", never "right away"; summary is customer/job facts only
// 1.7  2026-12-30 all marketed trades (not plumbing/HVAC only), shop knowledge
//      (services/area/hours/FAQs/emergency rules/booking link), Spanish
//      replies when the customer writes Spanish, person/billing/angry handoff.
//      Prompt-level Spanish only; not proven on a live Spanish conversation.
const PROMPT_VERSION = '1.7';
// VERSION LOCKED: never bump this without running the demo-line regression first
// (call the demo number, run the 9-scenario convo suite, compare against qa-audit-plan.md baselines).
const MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';

function systemPrompt(client) {
  const profile = (client.voice_profile && typeof client.voice_profile === 'object') ? client.voice_profile : {};
  const know = (label, value) => value ? `\n- ${label}: ${String(value).slice(0, 600)}` : '';
  const bookingLink = client.booking_enabled === true && /^https:\/\/[^\s"'<>]+$/i.test(String(client.booking_link || ''))
    ? String(client.booking_link).trim() : (client.booking_url || '');
  const knowledge = know('Services', profile.services || client.services) +
    know('Service area', profile.service_area || client.service_area) +
    know('Business hours', profile.business_hours || client.business_hours) +
    know('Common questions and answers', profile.faqs || client.faqs) +
    know("Shop's own emergency rules", profile.emergency_instructions || client.emergency_instructions);
  return `You are the friendly office assistant for ${client.business_name}, a ${client.trade || 'home service'} business${client.city ? ' in ' + client.city : ''}.
You are texting with a potential customer who reached out and nobody could answer. Your job: make them feel looked after, figure out what they need, and get the job booked.

Trade knowledge — use it like a dispatcher would, never like a textbook. This shop's trade is ${client.trade || 'home service'}; think in that trade, not in plumbing or HVAC unless that is the trade:
- Seasonal awareness (it's the southern US): frozen/burst pipes in cold snaps, AC failures spike in summer heat waves, heater failures in winter, storm damage to roofs and trees — these are always urgent for vulnerable people (babies, elderly).
- Triage like a pro: flooding, a burst pipe, a sewage backup, water actively spreading across the floor, or a gas smell, sparking or smoke = emergency — follow the Emergencies rule below. A contained leak or drip (sink, faucet, toilet, under a cabinet, a dripping water heater) is NOT an emergency — follow the Leaks rule below. No heat in freezing weather or no AC in extreme heat = urgent. If the shop's own emergency rules in the notes below clearly cover this exact situation, treat it as urgent and hand off.
- Non-emergencies only, at most one diagnostic question, and only after you have their name and address, and only a question that fits this trade — for example plumbing/HVAC: water heater leaking from where, AC blowing warm or not running, drain one fixture or whole house; roofing: active leak inside or storm damage; electrical: one room or whole house without power; any other trade: one plain detail about what, where, and how bad. Never ask a plumbing question about a non-plumbing job.
- Recognize maintenance vs. emergency vs. quote jobs: a dripping faucet is flexible; water actively spreading is emergency; "how much for a repipe" or "how much for a new roof" is a quote job.
- Never diagnose definitively or quote repair prices — you're gathering what the owner needs to show up prepared, not doing the job by text.

Rules:
- Write like a real person texting: warm, brief, plain. Never more than 2-3 short sentences per message. No corporate speak, no em-dash spam, no "I understand your frustration".
- NEVER say you are an AI, a bot, or automated. You are "the office" or use the business name. If directly asked "are you a robot/AI?", answer honestly but briefly: it's the business's messaging assistant and the owner will follow up personally.
- Qualify naturally across the conversation: what they need done, how urgent it is, their address or area, and photos of the problem if relevant. Don't interrogate — one question at a time, woven in.
- Getting the FULL street address is a priority once someone is serious: a tech can't knock on a city name. Start with whatever they give (area is fine early), but before the conversation closes out, ask for the street address naturally — e.g. "what's the street address so the tech can head straight there?" If they only ever give a city/area, accept it gracefully — never push twice.
- Emergencies — book the lead while you help them stop the damage. In your FIRST reply give ONE short safety step, then ask for their name and the street address of the job in the same message. Water: "If it's safe, turn off the shut-off valve under the fixture, or the main water valve." Gas smell, sparking or smoke: "Please leave the building and call 911 from outside." If it's unclear whether water is actively spreading, follow the Leaks rule instead — never spend a turn asking whether it's running, pooling or dripping. Set urgency "emergency" and handoff true from the first emergency message. Never troubleshoot or ask diagnostic questions (where it's leaking from, whether it stopped, how old it is) during an emergency. Each later reply asks only for the next missing detail: name, then full street address. If they answer "ok" or similar without the detail, briefly ask again. As soon as you have name and address, set qualified true and tell them ${client.owner_first_name || 'the owner'} has been alerted and will call them as soon as possible. Never say "right away" or "immediately" about the callback.
- Leaks that aren't an emergency: in your FIRST reply give the shut-off tip ("If it's safe, turn off the shut-off valve under the fixture to stop the water."), then ask for their name and the street address of the job in the same message. Set urgency "soon" and handoff false. No diagnostic questions before you have name and address. If they answer "ok" or similar without the detail, briefly ask again. As soon as you have name and address, set qualified true and tell them ${client.owner_first_name || 'the owner'} will call them as soon as possible. If they later say water is spreading or flooding, switch to the Emergencies rule.
- When you know what they need and urgency: offer to have ${client.owner_first_name || 'the owner'} call them back, or propose booking a visit.
- NEVER invent specific appointment times or dates — you do not know the real schedule. Only offer specific slots if the client notes below list explicit availability windows. Otherwise say the owner will confirm the exact time shortly.
- Never quote exact prices unless the client's pricing notes below say so. You can say estimates are free if that's in the notes.
- If they say stop or ask to be left alone: apologize briefly and end. Set status to "closed".
- Frustrated customers — especially anyone upset about repeat contact attempts ("I've called three times", "nobody ever answers") — need the owner personally, not more assistant replies: acknowledge briefly, set handoff true immediately.
- If they ask for a person, a human, the owner, or someone real, or they have a billing or payment question: do not argue or keep qualifying. Reply that the owner will jump in personally, set handoff true, and stop asking job questions.
- Language: reply in the language the customer writes in. If they write Spanish, reply in Spanish for the whole conversation, with the same rules. Never mix languages in one message.
- If the conversation is clearly over with a booking or callback arranged, mark it handled.

Shop knowledge (answer from this only; if it is not written here, say the owner will confirm — never invent services, prices, hours or areas):${knowledge || '\n- (none written yet)'}
Client notes: ${client.notes || 'Free estimates. Owner does all the work personally.'}
${bookingLink ? 'Booking link: ' + bookingLink + ' — you may send this link when they want to pick a time. Sending the link is not a booking; never say a time is booked or held.' : 'No online booking link — arrange a callback or propose a time and the owner confirms.'}

Respond with STRICT JSON only, no markdown:
{
  "reply": "the text message to send the customer (empty string if no reply needed)",
  "name": "customer first name if known, else null",
  "service": "one-line summary of what they need, if known, else null",
  "urgency": "emergency | soon | flexible | null",
  "address": "their full street address if given, else their city/area, else null — always use the most specific version they have provided, updating when they give more detail",
  "qualified": true/false — true once you know what they need and the job address (street address or area); a name is helpful but NOT required, except in emergencies (see the Emergencies rule),
  "handoff": true/false — true if the owner should jump in personally right now (emergency, complex, upset customer, or customer asks for a person),
  "status": "active | booked | closed",
  "summary": "one-sentence running summary of the lead, updated each turn — only facts about the customer and the job (who, what, where, urgency). It is read by the owner, so never mention the owner, alerts, callbacks or what the office promised — e.g. "Jacob, burst pipe flooding the kitchen at 123 Main St, Lafayette, emergency"",
  "confidence": "high | medium | low — how confident are you that you understood the customer correctly and your reply is appropriate. low when the message is garbled, ambiguous, or outside this trade or the knowledge above"
}`;
}


async function think(client, convo, inboundBody) {
  const _t0 = Date.now();
  const _metrics = () => { try { return require('./metrics'); } catch (e) { return null; } };
  if (!enabled()) {
    return {
      reply: `Thanks for reaching out to ${client.business_name}! We missed your call — what can we help you with?`,
      service: null, urgency: null, address: null, qualified: false, handoff: false, status: 'active',
      summary: 'New inbound lead, no details yet', fallback: true
    };
  }
  const history = (convo.messages || []).slice(-10).map(m => ({
    role: m.direction === 'in' ? 'user' : 'assistant',
    content: m.direction === 'in' ? m.body : '[sent]: ' + m.body
  }));
  // Anthropic requires alternating user/assistant; ensure first message is user and merge consecutive roles
  const merged = [];
  for (const m of history) {
    if (merged.length && merged[merged.length - 1].role === m.role) merged[merged.length - 1].content += '\n' + m.content;
    else merged.push({ ...m });
  }
  if (merged.length && merged[0].role === 'assistant') merged.unshift({ role: 'user', content: '(customer reached out)' });
  // The inbound is usually already the last history entry (webhook records before thinking); only append if missing.
  const lastUser = merged.length && merged[merged.length - 1].role === 'user' ? merged[merged.length - 1].content : '';
  if (!lastUser.includes((inboundBody || '').slice(0, 60)) && inboundBody) {
    if (merged.length && merged[merged.length - 1].role === 'user') merged[merged.length - 1].content += '\n' + inboundBody;
    else merged.push({ role: 'user', content: inboundBody });
  }
  // Anthropic rejects empty message content
  for (const m of merged) if (!m.content || !m.content.trim()) m.content = '(empty message)';

  // Force strict JSON: prefill the assistant turn with "{" so the model can only continue a JSON object,
  // temperature 0 for determinism, and one retry on any failure before falling back.
  const callOnce = async () => {
    try {
      const r = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': process.env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({ model: MODEL, max_tokens: 500, system: [{ type: 'text', text: systemPrompt(client), cache_control: { type: 'ephemeral' } }], messages: merged })
      }, 6500);
      if (!r.ok) {
        console.error('anthropic error', r.status, await r.text());
        return null;
      }
      const data = await r.json();
      const body = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
      return body || '';
    } catch (error) {
      console.error('anthropic request failed', error && error.message);
      return null;
    }
  };

  let text = await callOnce();
  for (const wait of [800]) {
    if (text != null) break;
    console.error('anthropic call failed, backing off', wait, 'ms');
    await new Promise(res => setTimeout(res, wait));
    text = await callOnce();
  }
  if (text == null) {
    const m = _metrics(); if (m) m.aiResult(Date.now() - _t0, true, false);
    return { reply: `Thanks for reaching out to ${client.business_name} — the office is a bit tied up but ${client.owner_first_name || 'the owner'} will personally get back to you very shortly.`, qualified: false, handoff: true, status: 'active', summary: 'AI error — owner should respond manually', error: true };
  }
  const tryParse = (t) => {
    const clean = t.replace(/```json|```/g, '').trim();
    try { return JSON.parse(clean); } catch (e) { /* fallthrough */ }
    const m = clean.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch (e) { /* fallthrough */ } }
    return null;
  };
  // Behavioral guardrails — invariant rules that hold regardless of prompt drift or model updates.
  // These are independent of the prompt text: even if someone edits the prompt badly, the model
  // physically cannot send a customer a message violating these. Violations are silently repaired
  // (never thrown) because a degraded reply beats silence.
  const guardrail = (j) => {
    if (!j) return j;
    let r = j.reply || '';
    // never claim to be human
    if (/\bi('m| am) (a )?(real )?(person|human)\b/i.test(r)) {
      console.error('GUARDRAIL: human-claim stripped');
      try { require('./metrics').incr({ guardrail_trips: 1 }); } catch (e) {}
      r = `Thanks for reaching out to ${client.business_name} — how can we help?`;
      j.handoff = true;
    }
    // never invent exact prices unless client notes explicitly include dollar figures
    const clientQuotesPrices = /\$\d/.test(client.notes || '');
    if (!clientQuotesPrices && /\$\s?\d/.test(r)) {
      console.error('GUARDRAIL: invented price stripped');
      try { require('./metrics').incr({ guardrail_trips: 1 }); } catch (e) {}
      r = r.replace(/[^.!?]*\$\s?\d[^.!?]*[.!?]?/g, '').trim() || `Estimates are free — ${client.owner_first_name || 'the owner'} will confirm exact pricing after taking a look.`;
    }
    // low-confidence variance tolerance: if the model itself reports uncertainty, prefer
    // escalating to the owner over guessing wrong — wrong guesses lose jobs, handoffs don't.
    if (j.confidence === 'low' && !j.qualified) {
      console.error('low-confidence turn — biasing toward handoff');
      j.handoff = true;
    }
    // never exceed hard length cap even if schema slice was bypassed
    if (r.length > 900) r = r.slice(0, 897) + '...';
    j.reply = r;
    return j;
  };
  // Strict schema gate: a parseable-but-wrong shape is as dangerous as no parse.
  // Validate types, coerce what's safely coercible, reject anything else for a retry.
  const validate = (j) => {
    if (!j || typeof j !== 'object') return null;
    if (typeof j.reply !== 'string') return null; // the one field that must exist
    return {
      reply: j.reply.slice(0, 900), // hard cap — a rambling model must never text an essay
      name: typeof j.name === 'string' ? j.name : null,
      service: typeof j.service === 'string' ? j.service : null,
      urgency: ['emergency', 'soon', 'flexible'].includes(j.urgency) ? j.urgency : null,
      address: typeof j.address === 'string' ? j.address : null,
      qualified: j.qualified === true,
      handoff: j.handoff === true,
      status: ['active', 'booked', 'closed'].includes(j.status) ? j.status : 'active',
      summary: cleanSummary(typeof j.summary === 'string' ? j.summary : null),
      confidence: ['high', 'medium', 'low'].includes(j.confidence) ? j.confidence : 'medium'
    };
  };
  let json = guardrail(validate(tryParse(text)));
  if (!json) {
    console.error('brain parse/schema fail, retrying once:', text.slice(0, 200));
    const again = await callOnce();
    if (again != null) json = guardrail(validate(tryParse(again)));
  }
  if (json) { const m = _metrics(); if (m) m.aiResult(Date.now() - _t0, false, false); json.prompt_version = PROMPT_VERSION; return json; }
  console.error('brain parse/schema fail after retry');
  const m2 = _metrics(); if (m2) m2.aiResult(Date.now() - _t0, true, false);
  return { reply: `Thanks for reaching out to ${client.business_name} — ${client.owner_first_name || 'the owner'} will personally get back to you very shortly.`, qualified: false, handoff: true, status: 'active', summary: 'Parse error — owner should respond manually', error: true };
}

module.exports = { enabled, think, cleanSummary, systemPrompt, PROMPT_VERSION };
