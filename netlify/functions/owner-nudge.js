// Every 15 minutes: if an owner hasn't acknowledged a qualified lead within 15 minutes,
// nudge them again. The lead is perishable — this is the retention system's core loop.
// Max 2 nudges per lead, only within 3 hours of qualifying (after that it's cold anyway).
const store = require('../lib/store.js');
const mail = require('../lib/mail.js');
const twilio = require('../lib/twilio.js');
const links = require('../lib/links.js');
const { sendOwnerAlert } = require('../lib/alerts');

const { listClients, listConvos, saveConvo, getJson, putJson } = store;
const { send, enabled: mailEnabled } = mail;
const { sendSms, withOptOut } = twilio;

const MIN15 = 15 * 60e3;
const MAX_AGE = 3 * 3600e3;
const MAX_NUDGES = 2;

async function run() {
  try {
    const beats = (await getJson('system/cron-heartbeats', {})) || {};
    beats['owner-nudge'] = new Date().toISOString();
    await putJson('system/cron-heartbeats', beats);
  } catch (e) {}
  const clients = await listClients();
  let nudged = 0;
  for (const client of clients) {
    if (client.demo || !client.owner_phone) continue;
    const convos = await listConvos(client.id);
    for (const convo of convos) {
      if (!convo.owner_alerted || convo.owner_ack_at) continue;
      const qualifiedAt = Date.parse(convo.qualified_at || convo.updated_at || 0);
      if (!qualifiedAt) continue;
      const age = Date.now() - qualifiedAt;
      if (age < MIN15 || age > MAX_AGE) continue;
      const nudges = convo.nudge_count || 0;
      if (nudges >= MAX_NUDGES) continue;
      const lastNudge = Date.parse(convo.last_nudge_at || 0) || 0;
      if (Date.now() - lastNudge < MIN15) continue;

      const mins = Math.round(age / 60e3);
      const ack = links.ackUrl(client, convo.customer_phone);
      const who = convo.name || convo.customer_phone;
      const what = convo.service || 'new job';
      try {
        await sendOwnerAlert(client,
          `Still waiting — ${who} (${what}) reached out ${mins} min ago and hasn't heard back. Every minute costs you the job.\nCustomer: ${convo.customer_phone}\nOn it? Tap: ${ack}`,
          { kind: 'owner-nudge', customer_phone: convo.customer_phone });
      } catch (e) { console.error('nudge sms failed', e); }
      if (mailEnabled() && client.owner_email) {
        await send({
          to: client.owner_email,
          subject: `${mins} minutes and counting — ${who} is waiting`,
          text: `${who} reached out about ${what} ${mins} minutes ago. Leads that get a call back within 15 minutes book. Leads that wait an hour usually don't.\n\nCustomer number: ${convo.customer_phone}\nNeed: ${what}\nUrgency: ${convo.urgency || 'unknown'}\n\nWhen you're on it, tap this link so the system knows:\n${ack}`
        });
      }
      // Keeping-warm text to the CUSTOMER — once per lead, when the owner is slow.
      // Silence in the callback window is where captured jobs die; this holds them.
      if (!convo.warm_sent_at && !convo.outcome && convo.status !== 'closed') {
        try {
          const first = (convo.name || '').split(' ')[0];
          const warmText = withOptOut(convo,
            `Hi${first ? ' ' + first : ''} — the owner is finishing up on a job right now but you're next in line. He'll call you back within the hour. Sorry for the wait. — ${client.business_name}`,
            client);
          const warmResult = await sendSms(client.twilio_number, convo.customer_phone, warmText);
          if (warmResult && warmResult.ok === true) {
            convo.warm_sent_at = new Date().toISOString();
          }
        } catch (e) { console.error('warm text failed', e); }
      }
      convo.nudge_count = nudges + 1;
      convo.last_nudge_at = new Date().toISOString();
      await saveConvo(client.id, convo.customer_phone, convo);
      nudged++;
    }
  }
  return new Response(`nudged ${nudged}`);
};

// v1 classic format — required because Netlify cannot execute streaming-mode
// (v2) functions on a schedule; v1 handlers run in buffered mode.
exports.handler = run;
exports.config = { schedule: '*/15 * * * *' };
