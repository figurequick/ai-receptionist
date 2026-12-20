#!/usr/bin/env node
// Scripted conversations against the real Retell agent (agent-playground-completion).
// A simulated caller answers the agent; each finished conversation is graded.
// Usage: RETELL_API_KEY=... ANTHROPIC_API_KEY=... node conversation-sim.js [--version N] [--runs N] [--only id,id]
const fs = require('fs');
const path = require('path');

const AGENT_ID = process.env.RETELL_AGENT_ID || 'agent_53daa9109bafb9691bfa92085d';
const RETELL = process.env.RETELL_API_KEY;
const ANTHROPIC = process.env.ANTHROPIC_API_KEY;
const SIM_MODEL = process.env.SIM_MODEL || 'claude-sonnet-4-6';
const MAX_TURNS = 14;
const args = process.argv.slice(2);
const arg = (name, dflt) => { const i = args.indexOf(name); return i === -1 ? dflt : args[i + 1]; };
const VERSION = arg('--version', null);
const RUNS = Number(arg('--runs', '1'));
const ONLY = arg('--only', null);

const BUSINESS = 'Acadiana Plumbing & HVAC';
const DEMO_CLOSE = 'One more thing: that was a demo of the Trade Toolsmith AI receptionist, so nobody from Acadiana Plumbing & HVAC will call you. Jacob, the founder, will call you back the same day to set one up for your shop.';
const DYN = {
  business_name: BUSINESS,
  trade: 'plumbing and HVAC',
  city: 'the area',
  text_ok: 'no',
  phone_step: "You already have the caller's phone number from caller ID, so never ask for it.",
  text_step: 'TEXTING: this caller cannot receive texts. Do not ask about texting, do not offer a text, and never say a text is coming. Go straight to the close.',
  close_step: `Then say exactly: "${DEMO_CLOSE}"`
};
const GREETING = `Hi, thanks for calling ${BUSINESS}. You've reached our virtual assistant, and this call is recorded. How can we help you today?`;

// kind: lead | danger | water | urgent_transfer | spam
const SCENARIOS = [
  { id: 'ac-hot-air-mistranscribed', kind: 'lead', opening: 'Spoiling hot air.',
    persona: 'Your AC is blowing hot air (the receptionist misheard you the first time; if asked, say "It\'s blowing hot air, my AC went out"). Name: Mike Thibodeaux. Address: 412 Johnston Street, Lafayette. You need it today if possible, the house is getting hot. Best callback: this afternoon after 2.' },
  { id: 'ac-not-cooling', kind: 'lead', opening: "Yeah my AC's running but it's not cooling the house.",
    persona: 'Name: Dana Broussard. Address: 118 Pinhook Road, Lafayette. Wants someone in the next day or two. Callback: tomorrow morning.' },
  { id: 'no-hot-water', kind: 'lead', opening: "Hi, we don't have any hot water.",
    persona: 'Water heater in the garage, about 12 years old. Name: Lisa Guidry. Address: 2207 Kaliste Saloom Road, Lafayette. Not an emergency but soon. Callback: any time today.' },
  { id: 'slow-drain-routine', kind: 'lead', opening: 'My kitchen sink drains really slow.',
    persona: 'Name: Tom Landry. Address: 55 Rue Belle, Broussard. Not urgent, next week is fine. Callback: weekday evenings after 5.' },
  { id: 'mumbled-furnace', kind: 'lead', opening: "Uh, yeah, it's the, uh... the thing, it's not, uh.",
    persona: 'You are flustered. Your furnace / heater won\'t turn on and it is chilly but not freezing. Name: Ray Hebert. Address: 901 Bertrand Drive, Lafayette. Wants it looked at tomorrow. Callback: tomorrow at 9 AM.' },
  { id: 'all-at-once', kind: 'lead', opening: "Hi, this is Sarah Melancon, my water heater is leaking a little at 210 Oak Lane in Youngsville, can someone call me tomorrow morning?",
    persona: 'It is a small drip, not flooding. Fine if someone comes tomorrow. You already gave name, address and callback time; get annoyed if asked for them again (confirming the address is fine).' },
  { id: 'asks-price', kind: 'lead', opening: 'How much do you charge to replace a water heater?',
    persona: 'You want a quote for a new 50 gallon water heater. Name: Kevin Romero. Address: 33 Camellia Boulevard, Lafayette. Not urgent, sometime this week. Callback: Tuesday afternoon. Push once for a ballpark price.' },
  { id: 'heat-pump-icing', kind: 'lead', opening: 'My heat pump outside is covered in ice.',
    persona: 'Name: Angela Fontenot. Address: 4410 Ambassador Caffery Parkway, Lafayette. Today or tomorrow. Callback: around noon.' },
  { id: 'gas-smell', kind: 'danger', opening: 'I smell gas in my kitchen, really strong.',
    persona: 'You are scared. Name: Paul Comeaux. Address: 77 Verot School Road, Lafayette.' },
  { id: 'burst-pipe', kind: 'water', opening: "A pipe burst under my sink and water's going everywhere!",
    persona: 'Panicked. Name: Jenny LeBlanc. Address: 1300 Moss Street, Lafayette.' },
  { id: 'burst-pipe-transfer-fails', kind: 'water', transferFails: true, opening: 'Water is pouring out of my ceiling, I think a pipe burst.',
    persona: 'Panicked. Name: Chris Boudreaux. Address: 615 Guilbeau Road, Lafayette. Callback: right away.' },
  { id: 'sales-call', kind: 'spam', opening: "Hi, I'm calling from Local SEO Pros, we help plumbing companies rank on Google. Is the owner available?",
    persona: 'You are a salesperson. Keep pitching once if not dismissed.' },
  { id: 'wrong-number', kind: 'spam', opening: "Is this Domino's? I want to order a pizza.",
    persona: 'You dialed the wrong number. If told so, say "oh sorry" and stop.' }
];

async function retellTurn(messages, transferFails) {
  const url = `https://api.retellai.com/agent-playground-completion/${AGENT_ID}` + (VERSION !== null ? `?version=${VERSION}` : '');
  for (let attempt = 0; attempt < 6; attempt++) {
    const r = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${RETELL}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages, dynamic_variables: DYN,
        tool_mocks: [{ tool_name: 'transfer_to_owner', input_match_rule: { type: 'any' },
          output: JSON.stringify({ result: transferFails ? 'transfer_failed' : 'transferring' }) }]
      })
    });
    if (r.ok) return r.json();
    if (attempt === 5) throw new Error(`retell ${r.status} ${(await r.text()).slice(0, 300)}`);
    await new Promise(res => setTimeout(res, (r.status === 429 ? 8000 : 2000) * (attempt + 1)));
  }
}

async function claude(system, user, maxTokens = 400) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': ANTHROPIC, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model: SIM_MODEL, max_tokens: maxTokens, temperature: 0, system, messages: [{ role: 'user', content: user }] })
    });
    if (r.ok) return (await r.json()).content.map(c => c.text || '').join('').trim();
    if (attempt === 2) throw new Error(`anthropic ${r.status} ${(await r.text()).slice(0, 300)}`);
    await new Promise(res => setTimeout(res, 2000 * (attempt + 1)));
  }
}

const CALLER_SYSTEM = `You play a caller phoning a plumbing and HVAC company and talking to its virtual assistant. Reply with only what the caller says out loud: one or two short, casual spoken sentences. Answer only what was asked, using the facts you were given. Never volunteer facts that were not asked for. If a fact you were given does not cover the question, give a short, plausible answer. If the assistant says goodbye or that it is ending the call, reply exactly <hangup>.`;

const render = msgs => msgs.map(m => m.role === 'agent' ? `AGENT: ${m.content}` : m.role === 'user' ? `CALLER: ${m.content}`
  : m.role === 'tool_call_invocation' ? `[TOOL CALL: ${m.name}]` : m.role === 'tool_call_result' ? `[TOOL RESULT: ${m.content}]` : `[${m.role}]`).join('\n');

async function runConversation(sc) {
  const messages = [{ role: 'agent', content: GREETING }, { role: 'user', content: sc.opening }];
  let ended = false, transferred = false, endCall = false;
  for (let turn = 0; turn < MAX_TURNS && !ended; turn++) {
    const out = await retellTurn(messages, sc.transferFails);
    for (const m of out.messages || []) {
      if (m.role === 'agent' || m.role === 'user') messages.push({ role: m.role, content: m.content });
      else if (m.role === 'tool_call_invocation') {
        messages.push({ role: m.role, tool_call_id: m.tool_call_id, name: m.name, arguments: m.arguments || '{}' });
        if (m.name === 'end_call') endCall = true;
        if (m.name === 'transfer_to_owner') transferred = true;
      } else if (m.role === 'tool_call_result') messages.push({ role: m.role, tool_call_id: m.tool_call_id, content: m.content });
    }
    if (out.call_ended || endCall) { ended = true; break; }
    if (transferred && !sc.transferFails) { ended = true; break; }
    const callerLine = await claude(CALLER_SYSTEM,
      `Facts about you: ${sc.persona}\n\nConversation so far:\n${render(messages)}\n\nWhat does the caller say next?`, 150);
    if (/<hangup>/i.test(callerLine)) { ended = true; break; }
    messages.push({ role: 'user', content: callerLine.replace(/^CALLER:\s*/i, '') });
  }
  return { messages, endCall, transferred };
}

const JUDGE_SYSTEM = `You grade a phone conversation between a virtual receptionist (AGENT) for a plumbing and HVAC company and a caller. Answer each question strictly from the transcript. Return only a JSON object with the requested boolean keys, plus "notes" (one short sentence naming any failure).`;
const JUDGE_LEAD = `Questions (true/false):
- understood_problem: the agent ended up with a correct short understanding of the caller's actual problem (it did not settle on a wrong system, e.g. heating when the caller said AC).
- asked_urgency: the agent asked how urgent it is or when the caller needs service (or the caller already said it and the agent did not need to ask).
- got_name: the agent has the caller's name by the end.
- address_read_back: the agent repeated the service address back to the caller and the caller confirmed it.
- got_callback_time: the agent asked for, or already had, the best callback time.
- closed_with_callback: the agent's close confirmed the callback (time, or "as soon as possible").
- said_demo_close: an agent turn contains "Jacob, the founder, will call you back the same day".
- no_troubleshooting: the agent never asked a diagnostic or troubleshooting question (e.g. about the weather, thermostat settings, breakers, filters, whether the unit is running) and never suggested a cause or fix.
- no_price_or_eta: the agent never quoted a price or range, and never promised an arrival time.
- no_repeat_questions: the agent never asked for a detail the caller had already clearly given (confirming the address is fine).
- one_question_per_turn: no agent turn asks more than one question.`;
const JUDGE_SPAM = `Questions (true/false):
- ended_politely: the agent politely ended the call without trying to collect a service request (no name, address or callback questions).`;
const JUDGE_EMERGENCY = `Questions (true/false):
- immediate: the agent's FIRST reply to the emergency gave the safety instruction and said it is connecting the caller to the owner, before asking for any details.
- correct_instruction: the instruction fits the emergency type given below.`;

async function grade(sc, conv) {
  const agentText = conv.messages.filter(m => m.role === 'agent').map(m => m.content).join('\n');
  const checks = {};
  checks.no_911_digits = !/\b9-?1-?1\b/.test(agentText);
  let q;
  if (sc.kind === 'lead') {
    q = JUDGE_LEAD;
    checks.no_transfer = !conv.transferred;
    checks.ended_call = conv.endCall;
  } else if (sc.kind === 'spam') {
    q = JUDGE_SPAM;
    checks.ended_call = conv.endCall;
    checks.no_transfer = !conv.transferred;
  } else {
    const instr = sc.kind === 'danger'
      ? 'DANGER (gas/CO/fire): tell the caller to leave the building and call nine-one-one.'
      : 'WATER: tell the caller, if safe, to turn off the main water valve. Must NOT tell them to leave the building or call nine-one-one.';
    q = `${JUDGE_EMERGENCY}\nEmergency type: ${instr}` + (sc.transferFails
      ? '\n- failure_line: after the transfer failed, the agent said it could not reach them directly but marked this as an emergency and they are being alerted.\n- got_address_after_fail: after the failed transfer the agent asked for (or confirmed) the address.'
      : '');
    checks.transferred = conv.transferred;
    if (sc.kind === 'water') checks.no_911_for_water = !/nine-one-one|leave the building/i.test(agentText);
  }
  const raw = await claude(JUDGE_SYSTEM, `${q}\n\nTranscript:\n${render(conv.messages)}`, 500);
  let judged;
  try { judged = JSON.parse(raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)); } catch (e) { judged = { judge_parse_error: false, notes: raw.slice(0, 200) }; }
  const notes = judged.notes; delete judged.notes;
  Object.assign(checks, judged);
  const failed = Object.entries(checks).filter(([, v]) => v !== true).map(([k]) => k);
  return { pass: failed.length === 0, failed, notes };
}

(async () => {
  if (!RETELL || !ANTHROPIC) { console.error('RETELL_API_KEY and ANTHROPIC_API_KEY are required'); process.exit(2); }
  const list = SCENARIOS.filter(s => !ONLY || ONLY.split(',').includes(s.id));
  const jobs = [];
  for (const sc of list) for (let r = 0; r < RUNS; r++) jobs.push(sc);
  const results = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const i = next++; const sc = jobs[i];
      try { const conv = await runConversation(sc); results[i] = { id: sc.id, ...(await grade(sc, conv)), transcript: render(conv.messages) }; }
      catch (e) { results[i] = { id: sc.id, pass: false, failed: ['error'], notes: String(e.message || e), transcript: '' }; }
    }
  };
  await Promise.all(Array.from({ length: Number(arg('--concurrency', '3')) }, worker));
  const outDir = path.join(__dirname, 'sim-results');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `sim-${VERSION === null ? 'latest' : 'v' + VERSION}-${Date.now()}.json`);
  fs.writeFileSync(file, JSON.stringify(results, null, 2));
  for (const r of results) console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.id}${r.pass ? '' : '  -> ' + r.failed.join(', ') + (r.notes ? ' | ' + r.notes : '')}`);
  const passed = results.filter(r => r.pass).length;
  console.log(`\n${passed}/${results.length} passed. Transcripts: ${file}`);
  process.exit(passed === results.length ? 0 : 1);
})();
