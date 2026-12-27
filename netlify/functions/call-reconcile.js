// Call-event reconciliation — the safety net for carrier reliability.
// Carriers and webhook delivery are never 100%: a missed-call event can drop silently,
// which means a real customer called, nobody answered, AND no text-back fired — the exact
// failure this product exists to prevent. This cron runs daily, pulls yesterday's actual
// inbound calls per client number straight from the Twilio call log (the carrier-side truth),
// and compares each caller against our conversations. It recovers only calls with matching
// call-bound consent; otherwise unhandled calls are alerted for manual recovery.
const { listClients, listConvos } = require('../lib/store');
const { sendSms, withOptOut, missedCallSmsEnabled, accountSidForClient } = require('../lib/twilio');
const { send, enabled: mailEnabled } = require('../lib/mail');
const { fetchWithTimeout } = require('../lib/http');

const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || 'pro.flowify@gmail.com';

async function twilioGet(accountSid, path) {
  const auth = Buffer.from(process.env.TWILIO_ACCOUNT_SID + ':' + process.env.TWILIO_AUTH_TOKEN).toString('base64');
  const r = await fetchWithTimeout(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/${path}`, {
    headers: { Authorization: 'Basic ' + auth }
  }, 8000);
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
  let eligible = 0;

  const { getJson, getJsonOrThrow, putJson } = require('../lib/store');
  const beats = (await getJson('system/cron-heartbeats', {})) || {};
  beats['call-reconcile'] = new Date().toISOString();
  await putJson('system/cron-heartbeats', beats);

  for (const client of clients) {
    const number = client.twilio_number;
    if (!number) continue;
    eligible++;
    let calls;
    try {
      const qs = new URLSearchParams({
        To: number,
        'StartTime>': since.toISOString().slice(0, 10),
        PageSize: '100'
      });
      const data = await twilioGet(accountSidForClient(client), `Calls.json?${qs}`);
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
    const convoByPhone = new Map(convos.map(convo => [convo.customer_phone, convo]));
    const normalize = p => (p || '').replace(/\D/g, '').slice(-10);
    const engaged = new Set([...activePhones].map(normalize));

    for (const call of inbound) {
      if (call.sid && number === process.env.TT_DEMO_NUMBER) {
        let personalDemo = false;
        try {
          personalDemo = !!await getJsonOrThrow(
            `personal-demo-call/${call.sid}`,
            null,
            { consistency: 'strong' }
          );
        } catch (error) {
          console.error('personal demo marker read failed for', call.sid, error);
        }
        if (personalDemo) continue;
      }
      const callerNorm = normalize(call.from);
      // Owner's own phone and system test numbers aren't leads — skip if it matches the owner.
      if (client.owner_phone && normalize(client.owner_phone) === callerNorm) continue;
      const convo = convoByPhone.get(call.from);
      const messages = (convo && convo.messages) || [];
      const callRecorded = messages.some(message => message.call_sid === call.sid);
      const consentMatches = convo?.sms_consent?.call_sid === call.sid;
      const successfulOutbound = messages.some(message =>
        message.direction === 'out' && !message.failed && message.call_sid === call.sid
      );
      let recovered = false;
      if (consentMatches && !successfulOutbound && missedCallSmsEnabled(client) &&
          !client.demo && ['no-answer', 'completed', 'busy'].includes(call.status)) {
        try {
          const recoveryText = withOptOut(
            convo,
            `${client.business_name}: Thanks for calling — sorry we missed you! What can we help you with? Msg & data rates may apply. Reply HELP for help, STOP to opt out.`,
            client
          );
          const r = await sendSms(number, call.from, recoveryText);
          if (r && r.ok) {
            recovered = true;
            convo.messages.push({
              direction: 'out', body: recoveryText, at: new Date().toISOString(),
              auto: true, recovered: true, call_sid: call.sid
            });
            const { saveConvo } = require('../lib/store');
            await saveConvo(client.id, call.from, convo);
          }
        } catch (e) { console.error('auto-recovery failed for', call.from, e); }
      }
      if (callRecorded || recovered || engaged.has(callerNorm)) continue;
      if (client.ring_owner_first === true) {
        try {
          const childCalls = await twilioGet(
            accountSidForClient(client),
            'Calls.json?' + new URLSearchParams({ ParentCallSid: call.sid, PageSize: '20' })
          );
          if ((childCalls.calls || []).some(child => child.status === 'completed')) continue;
        } catch (e) { console.error('owner-first child call fetch failed for', call.sid, e); }
      }
      gaps.push({
        business: client.business_name || client.id,
        number, caller: call.from,
        at: call.start_time,
        duration: call.duration,
        status: call.status,
        recovered: false
      });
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
  if (!eligible && clients.length) {
    console.error('call reconciliation found no clients with twilio_number');
    return { statusCode: 500, body: JSON.stringify({ checked, gaps: gaps.length, error: 'no eligible client numbers' }) };
  }

  console.log(`reconcile complete: ${checked} inbound calls checked, ${gaps.length} gaps`);
  return { statusCode: 200, body: JSON.stringify({ checked, gaps: gaps.length }) };
};
