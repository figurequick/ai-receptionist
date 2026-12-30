// Every 5 minutes: tiered passive-ack ladder (lib/alert-ladder).
// Business hours 5/15/30 nudges; emergency same + voice escalation via
// alert-escalation; urgent after-hours one morning nudge; routine
// after-hours held for the 7am digest. Board-open / callback / delivery
// stands the ladder down — contractor never replies or taps an ack link.
const store = require('../lib/store.js');
const { writeHeartbeat } = require('../lib/heartbeat');
const mail = require('../lib/mail.js');
const twilio = require('../lib/twilio.js');
const links = require('../lib/links.js');
const ladder = require('../lib/alert-ladder');
const { sendOwnerAlert, nudgeAlertSms, warmText: warmSms, leadAlertEmail } = require('../lib/alerts');

const { listClients, listConvos, saveConvo } = store;
const { send, enabled: mailEnabled } = mail;
const { sendSms, withOptOut } = twilio;

async function run() {
  try { await writeHeartbeat('owner-nudge'); } catch (e) {}
  const clients = await listClients();
  const now = new Date();
  let nudged = 0, digests = 0;
  for (const client of clients) {
    if (client.demo || !client.owner_phone) continue;
    const convos = await listConvos(client.id);

    // Morning digest: routine overnight leads, one text total.
    const digest = ladder.digestDue(client, convos, now);
    if (digest) {
      try {
        await sendOwnerAlert(client, ladder.digestSms(digest.length, links.boardShortUrl(client), digest),
          { kind: 'morning-digest' });
        for (const convo of digest) {
          convo.digest_sent_at = now.toISOString();
          convo.digest_pending = false;
          await saveConvo(client.id, convo.customer_phone, convo);
        }
        digests++;
      } catch (e) { console.error('digest sms failed', e); }
    }

    for (const convo of convos) {
      const due = ladder.nudgeDue(client, convo, now);
      if (!due) continue;
      const who = convo.name || convo.customer_phone;
      const what = convo.service || 'new job';
      try {
        await sendOwnerAlert(client,
          nudgeAlertSms({ who, job: what, mins: due.ageMin, phone: convo.customer_phone, board: links.boardShortUrl(client) }),
          { kind: 'owner-nudge', customer_phone: convo.customer_phone, urgency: convo.urgency, tier: due.tier });
      } catch (e) { console.error('nudge sms failed', e); }
      // On-call backup gets a copy once the owner has had 15 minutes
      // (stage>=1) or on the morning nudge — never the first ping.
      const oncall = ladder.settings(client).oncall_phone;
      if (oncall && oncall !== ladder.normalizePhone(client.owner_phone) && (due.stage >= 1 || due.action === 'morning_nudge')) {
        try {
          await sendOwnerAlert(Object.assign({}, client, { owner_phone: oncall }),
            nudgeAlertSms({ who, job: what, mins: due.ageMin, phone: convo.customer_phone, board: links.boardShortUrl(client) }),
            { kind: 'owner-nudge-oncall', customer_phone: convo.customer_phone, tier: due.tier });
        } catch (e) { console.error('oncall nudge failed', e); }
      }
      // 30-min stage (or morning) also emails — paper trail, not more texts.
      if ((due.action === 'nudge_email' || due.action === 'morning_nudge') &&
          mailEnabled() && client.owner_email) {
        const rich = leadAlertEmail({ shop: client.business_name, heading: `Still waiting (${due.ageMin} min): ${who}`, name: who, job: what, urgency: convo.urgency || 'urgent', phone: convo.customer_phone, summary: `${who} reached out ${due.ageMin} minutes ago and has not heard back. Leads called back within 15 minutes book; leads that wait an hour usually do not.`, board: links.boardShortUrl(client) });
        await send({ to: client.owner_email, subject: `${due.ageMin} minutes and counting - ${who} is waiting`, text: rich.text, html: rich.html });
      }
      // Keeping-warm text to the CUSTOMER — once, business/emergency only.
      if ((due.tier === 'business' || due.tier === 'emergency') &&
          !convo.warm_sent_at && !convo.outcome && convo.status !== 'closed') {
        try {
          const warmText = withOptOut(convo, warmSms(convo.name, client.business_name), client);
          const warmResult = await sendSms(client.twilio_number, convo.customer_phone, warmText);
          if (warmResult && warmResult.ok === true) convo.warm_sent_at = now.toISOString();
        } catch (e) { console.error('warm text failed', e); }
      }
      convo.nudge_count = (convo.nudge_count || 0) + 1;
      convo.last_nudge_at = now.toISOString();
      await saveConvo(client.id, convo.customer_phone, convo);
      nudged++;
    }
  }
  return new Response(`nudged ${nudged}, digests ${digests}`);
}

exports.handler = run;
exports.config = { schedule: '*/5 * * * *' };
