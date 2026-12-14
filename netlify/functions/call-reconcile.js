// Call-event reconciliation — the safety net for carrier reliability.
// Carriers and webhook delivery are never 100%: a missed-call event can drop silently,
// which means a real customer called, nobody answered, AND no text-back fired — the exact
// failure this product exists to prevent. This cron runs daily, pulls yesterday's actual
// inbound calls per client number straight from the Twilio call log (the carrier-side truth),
// and compares each caller against our conversations. Any caller with no text-back recorded
// is a dropped event: we alert Jacob with the details so the customer can be recovered manually.
const { listClients, listConvos, getConvo } = require('../lib/store');
const { sendSms, withOptOut, missedCallSmsEnabled } = require('../lib/twilio');
const { send, enabled: mailEnabled } = require('../lib/mail');

const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || 'pro.flowify@gmail.com';

async function twilioGet(path) {
  const auth = Buffer.from(process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN).toString('base64');
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${process.env.TWILIO_ACCOUNT_SID}/${path}`, {
    headers: { Authorization: 'Basic ' + auth }
  });
  if (!r.ok) throw new Error('twilio api ' + r.status);
  return r.json();
}

exports.handler = async () => {
  if (!(process.env.TWILIO_ACCOUNT_SID && process.env.TWILIO_AUTH_TOKEN)) {
    return { statusCode: 200, body: 'twilio not configured' };
  }
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const clients = await listClients();
  const gaps = [];
  let checked = 0;

  for (const client of clients) {
    const number = client.number;
    if (!number) continue;
    let calls;
    try {
      const qs = new URLSearchParams({
        To: number,
        'StartTime>': since.toISOString().slice(0, 10),
        PageSize: '100'
      });
      const data = await twilioGet(`Calls.json?${qs}`);
      calls = data.calls || [];
    } catch (e) {
      console.error('call log fetch failed for', number, e);
      continue;
    }
    // Only inbound calls to the client number matter — outbound/dialed legs are noise.
    const inbound = calls.filter(c => c.direction === 'inbound' && new Date(c.start_time) >= since);
    checked += inbound.length;
    if (!inbound.length) continue;

    const convos = await listConvos(client.id);
    const activePhones = new Set(
      convos
        .filter(c => (c.messages || []).some(m => m.direction === 'out'))
        .map(c => c.customer_phone)
    );
    const normalize = p => (p || '').replace(/\D/g, '').slice(-10);
    const engaged = new Set([...activePhones].map(normalize));

    for (const call of inbound) {
      const callerNorm = normalize(call.from);
      // Owner's own phone and system test numbers aren't leads — skip if it matches the owner.
      if (client.owner_phone && normalize(client.owner_phone) === callerNorm) continue;
      if (!engaged.has(callerNorm)) {
        // AUTO-RECOVERY: the timed follow-up path. A dropped carrier event means this caller
        // has heard nothing since they called. Fire the text-back now — hours late is imperfect,
        // silence is fatal. Skip demo clients (nobody real to recover) and mark the recovery
        // in the conversation so the owner sees what happened.
        let recovered = false;
        if (missedCallSmsEnabled(client) && !client.demo && ['no-answer', 'completed', 'busy'].includes(call.status)) {
          try {
            const convo = (await getConvo(client.id, call.from)) ||
              { client_id: client.id, customer_phone: call.from, channel: 'sms', status: 'active', messages: [], created_at: new Date().toISOString() };
            const recoveryText = withOptOut(convo, `Hi, this is ${client.business_name} — so sorry, we see you called and we missed you! What can we help you with?`, client);
            const r = await sendSms(number, call.from, recoveryText);
            if (r && r.ok) {
              recovered = true;
              convo.messages.push({ direction: 'out', body: recoveryText, at: new Date().toISOString(), auto: true, recovered: true, call_sid: call.sid });
              const { saveConvo } = require('../lib/store');
              await saveConvo(client.id, call.from, convo);
            }
          } catch (e) { console.error('auto-recovery failed for', call.from, e); }
        }
        gaps.push({
          business: client.business_name || client.id,
          number, caller: call.from,
          at: call.start_time,
          duration: call.duration,
          status: call.status,
          recovered
        });
      }
    }
  }

  if (gaps.length && mailEnabled()) {
    const lines = gaps.map(g =>
      `• ${g.caller} called ${g.business} (${g.number}) at ${g.at} — ${g.recovered ? 'AUTO-RECOVERED: late text-back sent by reconcile' : 'NOT RECOVERED — needs manual callback NOW'}`
    ).join('\n');
    await send({
      to: OWNER_ALERT_EMAIL,
      subject: `RECONCILE ALERT: ${gaps.length} missed-call event(s) never fired a text-back`,
      text: `The daily reconciliation found inbound calls in the carrier log with no corresponding conversation in the system.\n\nThese are dropped carrier events — the exact failure mode this product sells against. Recover these customers manually NOW:\n\n${lines}\n\nChecked ${checked} inbound calls across ${clients.length} client numbers in the last 24h.`
    });
  }

  console.log(`reconcile complete: ${checked} inbound calls checked, ${gaps.length} gaps`);
  return { statusCode: 200, body: JSON.stringify({ checked, gaps: gaps.length }) };
};
