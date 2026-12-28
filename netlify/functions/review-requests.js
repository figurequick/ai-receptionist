// Review generation engine — runs hourly.
// When a job is marked booked, a review request is queued for 3 days later
// (the job is done, the customer is happy, the moment is right).
// Hard rules: one per customer ever, only with the client's Google review link
// configured, quiet hours 9pm-8am Central, never to anyone who went quiet badly.
const store = require('../lib/store.js');
const twilio = require('../lib/twilio.js');

const { listClients, listConvos, saveConvo, getJson, putJson } = store;
const { sendSms } = twilio;

function localHour(timeZone) {
  const tz = timeZone || 'America/Chicago';
  try {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hour: 'numeric', hour12: false });
    return parseInt(fmt.format(new Date()), 10);
  } catch {
    const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', hour: 'numeric', hour12: false });
    return parseInt(fmt.format(new Date()), 10);
  }
}

async function run() {
  try {
    const beats = (await getJson('system/cron-heartbeats', {})) || {};
    beats['review-requests'] = new Date().toISOString();
    await putJson('system/cron-heartbeats', beats);
  } catch (e) {}

  const clients = await listClients();
  let sent = 0, skipped = 0;
  for (const client of clients) {
    if (!client.twilio_number || !client.google_review_link) continue;
    const h = localHour(client.voice_profile && client.voice_profile.timezone);
    if (h >= 21 || h < 8) { skipped++; continue; }
    const convos = await listConvos(client.id);
    for (const convo of convos) {
      if (!convo.review_request_at || convo.review_sent_at) { continue; }
      if (Date.now() < Date.parse(convo.review_request_at)) { continue; }
      if (!convo.written_consent_at) { skipped++; continue; }
      const first = (convo.name || '').split(' ')[0];
      const body = first
        ? `Hi ${first} — thanks for choosing ${client.business_name}! If we earned it, a quick Google review means the world to a local business: ${client.google_review_link}`
        : `Thanks for choosing ${client.business_name}! If we earned it, a quick Google review means the world to a local business: ${client.google_review_link}`;
      try {
        const result = await sendSms(client.twilio_number, convo.customer_phone, body);
        if (!result || result.ok !== true) {
          throw new Error('review-request SMS not accepted');
        }
        convo.messages.push({ direction: 'out', body, at: new Date().toISOString(), auto: true, review_request: true });
        convo.review_sent_at = new Date().toISOString();
        await saveConvo(client.id, convo.customer_phone, convo);
        sent++;
      } catch (e) {
        console.error('review request failed', client.id, convo.customer_phone, e);
      }
    }
  }
  return { statusCode: 200, body: JSON.stringify({ sent, skipped }) };
}

exports.handler = run;
