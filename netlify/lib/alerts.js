// Owner-alert delivery tracking. Every owner-directed alert SMS is recorded by its
// Twilio sid the moment it's accepted; sms-status.js clears the record when the carrier
// confirms delivery, and alert-escalation.js (5-min cron) escalates anything still
// pending after 5 minutes — because a silently filtered alert on a hot lead is a
// customer who concludes the product failed.
const { sendSms, toGsm } = require('./twilio');
const { putJson, putJsonIfNew } = require('./store');
const { send, enabled: mailEnabled } = require('./mail');
const { boardShortUrl } = require('./links');

async function sendFounderText(body) {
  const to = process.env.OWNER_SMS_NUMBER;
  const from = process.env.OWNER_ALERT_FROM_NUMBER || process.env.TT_DEMO_NUMBER;
  if (!from || !to) return { skipped: true };
  return sendSms(from, to, toGsm(body), { ownerAlert: true });
}

async function sendOwnerAlert(client, body, meta) {
  const from = process.env.OWNER_ALERT_FROM_NUMBER || client.twilio_number;
  const res = await sendSms(from, client.owner_phone, toGsm(body), { ownerAlert: true });
  if (res && res.sid) {
    try {
      await putJson('alert-pending/' + res.sid, {
        client_id: client.id,
        owner_phone: client.owner_phone,
        twilio_number: from,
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
      twilio_number: from,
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

function truncateField(value, maxLength) {
  const text = String(value || '');
  return text.length > maxLength ? text.slice(0, maxLength - 3) + '...' : text;
}

function aiCallAlertSms({ urgency, name, job, address, callback, callbackTime, preferredServiceTime, board }) {
  const fields = [
    `${urgency === 'emergency' ? 'EMERGENCY ' : urgency === 'urgent' ? 'URGENT ' : ''}Lead: ${truncateField(name || 'Caller', 30)}`,
    job && `Service: ${truncateField(job, 60)}`,
    address && `Address: ${truncateField(address, 40)}`,
    callback && `Call: ${truncateField(callback, 24)}`,
    preferredServiceTime && `Service time: ${truncateField(preferredServiceTime, 24)}`,
    callbackTime && `Callback: ${truncateField(callbackTime, 24)}`,
    board
  ].filter(Boolean);
  return toGsm(fields.join(' | '));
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

module.exports = { sendFounderText, sendOwnerAlert, aiCallAlertSms, alertInterrupted };
