// Owner-alert delivery tracking. Every owner-directed alert SMS is recorded by its
// Twilio sid the moment it's accepted; sms-status.js clears the record when the carrier
// confirms delivery, and alert-escalation.js (5-min cron) escalates anything still
// pending after 5 minutes — because a silently filtered alert on a hot lead is a
// customer who concludes the product failed.
const { sendSms } = require('./twilio');
const { putJson } = require('./store');

async function sendOwnerAlert(client, body, meta) {
  const res = await sendSms(client.twilio_number, client.owner_phone, body);
  if (res && res.sid) {
    try {
      await putJson('alert-pending/' + res.sid, {
        client_id: client.id,
        owner_phone: client.owner_phone,
        twilio_number: client.twilio_number,
        business_name: client.business_name || '',
        kind: (meta && meta.kind) || 'owner-alert',
        customer_phone: (meta && meta.customer_phone) || null,
        at: new Date().toISOString()
      });
    } catch (e) { console.error('alert-pending record failed', e); }
  }
  return res;
}

module.exports = { sendOwnerAlert };
