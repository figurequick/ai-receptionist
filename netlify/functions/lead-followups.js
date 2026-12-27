// Sends tenant-scoped owner reminders for Lead Board follow-ups that became due.
const { listClients, listConvos, updateJson } = require('../lib/store');
const { notifyOwner } = require('../lib/notify');
const { boardShortUrl } = require('../lib/links');

async function run({ now = Date.now() } = {}) {
  let sent = 0;
  for (const client of await listClients()) {
    for (const convo of await listConvos(client.id)) {
      const due = convo.follow_up_at && Date.parse(convo.follow_up_at) <= now;
      if (!due || convo.followup_reminded_at || ['won', 'lost'].includes(String(convo.lead_status || '').toLowerCase())) continue;
      const key = `convos/${client.id}/${encodeURIComponent(convo.customer_phone)}`;
      let claimed = false;
      await updateJson(key, current => {
        claimed = false;
        if (!current || !current.follow_up_at || Date.parse(current.follow_up_at) > now ||
            current.followup_reminded_at) return undefined;
        if (current.followup_notifying_at &&
            Date.parse(current.followup_notifying_at) > now - 15 * 60e3) return undefined;
        claimed = true;
        return { ...current, followup_notifying_at: new Date(now).toISOString() };
      });
      if (!claimed) continue;
      const result = await notifyOwner(client, {
        kind: 'follow-up-reminder',
        subject: `Follow up now: ${convo.name || convo.customer_phone}`,
        text: [
          `${convo.name || 'A caller'} is due for follow-up.`,
          `Phone: ${convo.customer_phone}`,
          `Service: ${convo.service || 'Not provided'}`,
          ...(convo.preferred_service_time ? [`Preferred service time: ${convo.preferred_service_time}`] : []),
          `Preferred callback time: ${convo.callback_time || 'Not provided'}`,
          `Lead Board: ${boardShortUrl(client)}`
        ].join('\n')
      });
      await updateJson(key, current => current ? {
        ...current,
        followup_notifying_at: null,
        ...(result.ok ? { followup_reminded_at: new Date(now).toISOString() } : {})
      } : undefined);
      if (result.ok) sent++;
    }
  }
  return { sent };
}

exports.handler = async event => {
  if (event && event.httpMethod) return { statusCode: 405, body: 'scheduled only' };
  try {
    return { statusCode: 200, body: JSON.stringify(await run()) };
  } catch (error) {
    console.error('lead follow-up sweep failed', error.message);
    return { statusCode: 500, body: 'error' };
  }
};

exports.run = run;
