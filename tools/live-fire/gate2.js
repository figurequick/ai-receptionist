// Gate 2 live certification harness — REAL Twilio calls/SMS between our own numbers.
// Business = demo line +13185158267 (demo-ridgeline). Evidence appended to gate2-evidence.jsonl.
// Twilio-to-Twilio sends create a second 'inbound'/'received' record on the receiving number — excluded.
// Usage (env: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, G2_CUSTOMER, G2_ALLOW_LIVE=1):
//   node gate2.js call <label>                 place a missed call (caller hangs up at ~4s), capture text-back
//   node gate2.js sms <label> "<body>"         customer texts the business, capture AI reply
//   node gate2.js replay-voice <label> <CallSid>   re-deliver a real call's webhook (signed) — must be deduped
//   node gate2.js replay-sms <label> <MessageSid> "<body>"  re-deliver a real inbound SMS webhook — must be deduped
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const SID = process.env.TWILIO_ACCOUNT_SID, TOKEN = process.env.TWILIO_AUTH_TOKEN;
const AUTH = Buffer.from(SID + ':' + TOKEN).toString('base64');
const CUST = process.env.G2_CUSTOMER;
const BLOCKED_CUSTOMERS = new Set(['+13185158267', '+18556795203', '+18443351865', '+13183746366']);
const LIVE_COMMANDS = new Set(['call', 'sms', 'replay-voice', 'replay-sms']);
const BIZ = '+13185158267';
const OUT = path.join(__dirname, 'gate2-evidence.jsonl');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function tw(method, p, data) {
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${SID}/${p}`, { method,
    headers: { Authorization: 'Basic ' + AUTH, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: data ? new URLSearchParams(data).toString() : undefined });
  return { ok: r.ok, status: r.status, body: await r.json().catch(() => ({})) };
}
async function msgsTo(to, from, sinceMs) {
  const r = await tw('GET', `Messages.json?To=${encodeURIComponent(to)}&From=${encodeURIComponent(from)}&PageSize=20`);
  return (r.body.messages || []).filter(m => m.direction !== 'inbound' && Date.parse(m.date_created) >= sinceMs - 1500)
    .sort((a, b) => Date.parse(a.date_created) - Date.parse(b.date_created));
}
async function finalStatus(sid) {
  for (let i = 0; i < 20; i++) {
    const m = (await tw('GET', `Messages/${sid}.json`)).body;
    if (['delivered', 'undelivered', 'failed', 'received'].includes(m.status)) return m;
    await sleep(3000);
  }
  return (await tw('GET', `Messages/${sid}.json`)).body;
}
async function collectReplies(sinceMs, waitMs) {
  const deadline = Date.now() + waitMs; let found = [];
  while (Date.now() < deadline) { found = await msgsTo(CUST, BIZ, sinceMs); if (found.length) { await sleep(8000); found = await msgsTo(CUST, BIZ, sinceMs); break; } await sleep(2000); }
  const out = [];
  for (const m of found) { const f = await finalStatus(m.sid); out.push({ sid: m.sid, created: m.date_created, status: f.status, error: f.error_code, body: m.body }); }
  return out;
}
function record(o) { o.recorded_at = new Date().toISOString(); fs.appendFileSync(OUT, JSON.stringify(o) + '\n'); console.log(JSON.stringify(o, null, 2)); }
function sign(url, params) { let d = url; for (const k of Object.keys(params).sort()) d += k + params[k]; return crypto.createHmac('sha1', TOKEN).update(d).digest('base64'); }
async function postSigned(fn, params) {
  const url = `https://tradetoolsmith.com/.netlify/functions/${fn}`;
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-Twilio-Signature': sign(url, params) }, body: new URLSearchParams(params).toString() });
  return { status: r.status, body: (await r.text()).slice(0, 300) };
}
(async () => {
  const [cmd, label, a1, a2] = process.argv.slice(2);
  if (LIVE_COMMANDS.has(cmd)) {
    if (!CUST) {
      console.error('Set G2_CUSTOMER explicitly before running live commands');
      process.exitCode = 1;
      return;
    }
    if (BLOCKED_CUSTOMERS.has(CUST)) {
      console.error('G2_CUSTOMER is prohibited for live commands');
      process.exitCode = 1;
      return;
    }
    if (process.env.G2_ALLOW_LIVE !== '1') {
      console.error('Live commands require G2_ALLOW_LIVE=1');
      process.exitCode = 1;
      return;
    }
  }
  const t0 = Date.now();
  if (cmd === 'call') {
    const c = await tw('POST', 'Calls.json', { From: CUST, To: BIZ, Twiml: '<Response><Pause length="4"/><Hangup/></Response>', Timeout: '15' });
    if (!c.ok) return record({ label, cmd, error: c.body });
    const replies = await collectReplies(t0, 75000);
    let call = {}; for (let i = 0; i < 10; i++) { call = (await tw('GET', `Calls/${c.body.sid}.json`)).body; if (call.status === 'completed' || call.status === 'busy' || call.status === 'no-answer' || call.status === 'failed' || call.status === 'canceled') break; await sleep(3000); }
    const startMs = call.start_time ? Date.parse(call.start_time) : null;
    // The webhook sees the INBOUND leg (different CallSid from the outbound-api leg we placed).
    const legs = (await tw('GET', `Calls.json?To=${encodeURIComponent(BIZ)}&From=${encodeURIComponent(CUST)}&PageSize=5`)).body.calls || [];
    const inbound = legs.find(l => l.direction === 'inbound' && Date.parse(l.start_time) >= t0 - 2000) || {};
    record({ label, cmd, inbound_call_sid: inbound.sid, call_sid: c.body.sid, call_status: call.status, call_start: call.start_time, call_end: call.end_time, duration_s: call.duration,
      classification: replies.length ? 'missed → text-back fired' : 'no text-back', replies,
      latency_s: replies[0] && startMs ? (Date.parse(replies[0].created) - startMs) / 1000 : null });
  } else if (cmd === 'sms') {
    const s = await tw('POST', 'Messages.json', { From: CUST, To: BIZ, Body: a1 });
    if (!s.ok) return record({ label, cmd, error: s.body });
    const inbound = await finalStatus(s.body.sid);
    const replies = await collectReplies(t0, 60000);
    record({ label, cmd, inbound_sid: s.body.sid, inbound_status: inbound.status, inbound_error: inbound.error_code, sent: a1, replies,
      latency_s: replies[0] ? (Date.parse(replies[0].created) - Date.parse(inbound.date_created)) / 1000 : null });
  } else if (cmd === 'replay-voice') {
    const r = await postSigned('twilio-voice', { CallSid: a1, From: CUST, To: BIZ, Called: BIZ, CallStatus: 'ringing', Direction: 'inbound', AccountSid: SID });
    const replies = await collectReplies(t0, 45000);
    record({ label, cmd, replayed_call_sid: a1, webhook: r, new_messages: replies, pass: /Hangup/.test(r.body) && replies.length === 0 });
  } else if (cmd === 'replay-sms') {
    const r = await postSigned('twilio-sms', { MessageSid: a1, SmsSid: a1, From: CUST, To: BIZ, Body: a2, NumMedia: '0', AccountSid: SID });
    const replies = await collectReplies(t0, 45000);
    record({ label, cmd, replayed_message_sid: a1, webhook: r, new_messages: replies, pass: r.status === 200 && replies.length === 0 });
  } else console.log('unknown cmd');
})();
