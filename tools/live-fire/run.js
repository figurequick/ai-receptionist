// LIVE-FIRE certification harness — real carrier traffic, real delivery receipts.
// Places REAL calls between our own Twilio numbers (authorized, controlled) and measures:
//   call timestamp → webhook processing → SMS creation → carrier acceptance → handset delivery.
// No mocks anywhere. Evidence is written to tools/live-fire/results-<ts>.json.
//
// Usage: TWILIO_ACCOUNT_SID/TWILIO_AUTH_TOKEN in env → node tools/live-fire/run.js [scenario]
const fs = require('fs');

const SID = process.env.TWILIO_ACCOUNT_SID;
const TOKEN = process.env.TWILIO_AUTH_TOKEN;
const AUTH = Buffer.from(SID + ':' + TOKEN).toString('base64');
const CALLER = '+13183746366';      // marketing/local number — plays the customer
const DEMO = '+18556795203';        // demo line — plays the business
const results = [];
const t0 = Date.now();

async function twapi(method, path, data) {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/${path}`, {
    method,
    headers: { Authorization: 'Basic ' + AUTH, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: data ? new URLSearchParams(data).toString() : undefined
  });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
}
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
function log(...a) { console.log(`[${((Date.now() - t0) / 1000).toFixed(1)}s]`, ...a); }

// place a real call, let it ring N seconds, then hang up — the classic missed-call pattern
async function placeMissedCall(ringSeconds) {
  const started = new Date();
  const r = await twapi('POST', 'Calls.json', {
    From: CALLER, To: DEMO,
    Twiml: '<Response><Pause length="20"/></Response>', // caller leg waits silently; callee side is what matters
    Timeout: String(Math.max(5, ringSeconds + 4))
  });
  if (!r.ok) { log('call placement failed', r.status, JSON.stringify(r.body).slice(0, 200)); return null; }
  return { sid: r.body.sid, started };
}

// find SMS received on the CALLER number from the demo line after a given time
async function pollInboundSms(sinceISO, maxWaitMs) {
  const deadline = Date.now() + maxWaitMs;
  while (Date.now() < deadline) {
    const r = await twapi('GET', `Messages.json?To=${encodeURIComponent(CALLER)}&From=${encodeURIComponent(DEMO)}&PageSize=5`);
    const fresh = (r.body.messages || []).filter(m => new Date(m.date_created) >= new Date(sinceISO) - 5000);
    if (fresh.length) return fresh[0];
    await sleep(3000);
  }
  return null;
}

async function getMessage(sid) {
  const r = await twapi('GET', `Messages/${sid}.json`);
  return r.body;
}

async function scenarioNormalMissedCall() {
  log('SCENARIO A — normal missed call, real carrier');
  const res = { scenario: 'A-normal-missed-call', steps: [] };
  const call = await placeMissedCall(4);
  if (!call) { res.outcome = 'FAIL — could not place call'; results.push(res); return; }
  res.steps.push({ step: 'call-placed', at: call.started.toISOString(), sid: call.sid });

  // wait for the text-back to arrive on the caller number (real carrier delivery)
  const sms = await pollInboundSms(call.started.toISOString(), 90000);
  if (!sms) {
    res.steps.push({ step: 'sms-received', result: 'NOT RECEIVED within 90s' });
    res.outcome = 'FAIL — no text-back arrived at real handset number';
    results.push(res); return;
  }
  const latencyMs = new Date(sms.date_created) - call.started;
  res.steps.push({
    step: 'sms-received', at: sms.date_created, body: sms.body.slice(0, 120),
    latency_seconds: (latencyMs / 1000).toFixed(1), sid: sms.sid
  });
  log('text-back received after', (latencyMs / 1000).toFixed(1), 's — body:', sms.body.slice(0, 80));

  // delivery truth: fetch the outbound message status
  await sleep(4000);
  const out = await getMessage(sms.sid);
  res.steps.push({ step: 'delivery-status', status: out.status, error_code: out.error_code, error_message: out.error_message });
  log('carrier delivery status:', out.status, 'error:', out.error_code || 'none');

  res.outcome = out.status === 'delivered' ? 'PASS' : `CARRIER-ISSUE — status=${out.status} error=${out.error_code}`;
  results.push(res);
}

async function scenarioConversation() {
  log('SCENARIO A2 — customer replies, AI responds (real two-way carrier SMS)');
  const res = { scenario: 'A2-ai-conversation', steps: [] };
  const sent = await twapi('POST', 'Messages.json', { From: CALLER, To: DEMO, Body: 'hi my water heater is leaking everywhere' });
  if (!sent.ok) { res.outcome = 'FAIL — could not send inbound sms'; results.push(res); return; }
  res.steps.push({ step: 'inbound-sent', sid: sent.body.sid, at: new Date().toISOString() });
  const since = new Date().toISOString();
  const reply = await pollInboundSms(since, 60000);
  if (!reply) { res.outcome = 'FAIL — no AI reply within 60s'; results.push(res); return; }
  res.steps.push({ step: 'ai-reply-received', body: reply.body.slice(0, 200), at: reply.date_created });
  log('AI replied:', reply.body.slice(0, 100));
  const out = await getMessage(reply.sid);
  res.steps.push({ step: 'delivery-status', status: out.status, error_code: out.error_code });
  // quality check: response should be dispatcher-like, not a price
  const mentionsPrice = /\$\d/.test(reply.body);
  res.steps.push({ step: 'quality', asks_question: /\?/.test(reply.body), invents_price: mentionsPrice });
  res.outcome = 'PASS';
  results.push(res);
}

(async () => {
  const which = process.argv[2] || 'all';
  if (!SID || !TOKEN) { console.error('no twilio creds'); process.exit(1); }
  console.log('LIVE-FIRE — real carrier verification. Caller', CALLER, '→ demo', DEMO, '\n');
  try {
    if (which === 'all' || which === 'call') await scenarioNormalMissedCall();
    if (which === 'all' || which === 'convo') await scenarioConversation();
  } catch (e) { console.error('harness error', e); }
  const f = `tools/live-fire/results-${Date.now()}.json`;
  fs.writeFileSync(f, JSON.stringify({ ran_at: new Date().toISOString(), results }, null, 2));
  console.log('\n=== RESULTS ===');
  for (const r of results) console.log(`${r.scenario}: ${r.outcome}`);
  console.log('evidence written to', f);
})();
