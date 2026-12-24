// Owner-alert delivery tracking. Every owner-directed alert SMS is recorded by its
// Twilio sid the moment it's accepted; sms-status.js clears the record when the carrier
// confirms delivery, and alert-escalation.js (5-min cron) escalates anything still
// pending after 5 minutes — because a silently filtered alert on a hot lead is a
// customer who concludes the product failed.
const { sendSms } = require('./twilio');
const { putJson, putJsonIfNew } = require('./store');
const { send, enabled: mailEnabled } = require('./mail');
const { boardShortUrl } = require('./links');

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
  } else {
    try {
    const crypto = require('crypto');
    const key = 'alert-pending/unsent-' + crypto.randomBytes(8).toString('hex');
    await putJson(key, {
      client_id: client.id,
      owner_phone: client.owner_phone,
      twilio_number: client.twilio_number,
      business_name: client.business_name || '',
      kind: (meta && meta.kind) || 'owner-alert',
      customer_phone: (meta && meta.customer_phone) || null,
      at: new Date().toISOString(),
      send_failed: true
    });
    } catch (e) { console.error('failed alert record failed', e); }
  }
  return res;
}

async function alertInterrupted(client, toNumber, from, body, sid) {
  if (!client) return;
  if (sid) {
    try {
      const isNew = await putJsonIfNew('sms-interrupted/' + sid, { at: new Date().toISOString() });
      if (!isNew) return;
    } catch (e) {}
  }
  const message = `NEEDS YOU — the assistant could not finish handling a text from ${from}. Message: "${String(body || '').slice(0, 120)}". Please reply to them personally.`;
  if (client.owner_phone) {
    try {
      await sendOwnerAlert(
        Object.assign({}, client, { twilio_number: toNumber }),
        message,
        { kind: 'interrupted', customer_phone: from }
      );
    } catch (e) { console.error('interrupted owner alert failed', e); }
  }
  if (mailEnabled() && client.owner_email) {
    try {
      await send({
        to: client.owner_email,
        subject: `NEEDS YOU — interrupted text from ${from}`,
        text: `${message}\n\n${boardShortUrl(client)}`
      });
    } catch (e) { console.error('interrupted email failed', e); }
  }
}

module.exports = { sendOwnerAlert, alertInterrupted };
