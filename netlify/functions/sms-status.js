// Twilio delivery-status callback — the carrier-truth endpoint.
// Twilio posts here as each message moves: queued -> sent -> delivered (or undelivered/failed).
// This is what API-level acceptance can never tell you: silent carrier filtering shows up
// here as undelivered with error codes (30032 toll-free unverified, 30034 A2P unregistered,
// 30035 spam-filter blocks) — the exact failure modes that kill this product invisibly.
const { verifyTwilioRequest } = require('../lib/twilio');
const { incr } = require('../lib/metrics');
const { getJson, putJson, deleteKey, getConvo, saveConvo } = require('../lib/store');
const { recordTestCall } = require('../lib/provisioning');
const { send, enabled: mailEnabled } = require('../lib/mail');

const OWNER_ALERT_EMAIL = process.env.OWNER_ALERT_EMAIL || '';
// Error codes worth an immediate alert — they mean filtering/registration problems, not random carrier noise.
const ALERT_CODES = { '30032': 'toll-free number unverified', '30034': 'A2P 10DLC unregistered/flagged', '30035': 'carrier spam filter block', '30005': 'handset unreachable/off (repeats = dead number)', '21610': 'unsubscribed recipient' };

exports.handler = async (event) => {
  if (!await verifyTwilioRequest(event)) { return { statusCode: 403, body: 'forbidden' }; }
  const params = new URLSearchParams(event.body || '');
  // verifyTwilioRequest accepts the main account and known tenant subaccounts only.
  const sid = params.get('MessageSid') || params.get('SmsSid') || '';
  const status = params.get('MessageStatus') || '';
  const err = params.get('ErrorCode') || '';
  const to = params.get('To') || '';

  const fields = {};
  if (status === 'delivered') fields.sms_delivered = 1;
  if (status === 'undelivered' || status === 'failed') fields.sms_undelivered = 1;
  if (Object.keys(fields).length) await incr(fields);

  // Record per-message status for reconciliation/debugging (small, keyed by sid).
  if (sid && (status === 'undelivered' || status === 'failed' || status === 'delivered')) {
    await putJson('sms-status/' + sid, { status, error: err || null, to, at: new Date().toISOString() });
  }
  // Owner-alert delivery confirmation: carrier-confirmed delivery clears the pending record
  // so the escalation cron stands down. A failure status leaves it in place — escalation fires.
  if (sid && status === 'delivered') {
    const verification = await getJson('test-call-pending/' + sid, null);
    if (verification && verification.client_id) {
      const client = await getJson('clients/' + verification.client_id, null);
      if (client) {
        await recordTestCall(client);
        await deleteKey('test-call-pending/' + sid);
      }
    }
    try {
      const pending = await getJson('alert-pending/' + sid, null);
      if (pending && pending.client_id && pending.customer_phone) {
        const convo = await getConvo(pending.client_id, pending.customer_phone);
        if (convo && !convo.alert_delivered_at) {
          convo.alert_delivered_at = new Date().toISOString();
          await saveConvo(pending.client_id, pending.customer_phone, convo);
        }
      }
      // Emergency pending stays: delivered != seen, voice escalation at
      // 5 min still fires unless board-open/callback acked it.
      if (!pending || pending.tier !== 'emergency') await deleteKey('alert-pending/' + sid);
      else { pending.delivered_at = new Date().toISOString(); await putJson('alert-pending/' + sid, pending); }
    } catch (e) {}
  }

  // Filtering-specific failures alert immediately — every minute of silent filtering is dead leads.
  if ((status === 'undelivered' || status === 'failed') && ALERT_CODES[err]) {
    const { alert: recordAlert } = require('../lib/metrics');
    await recordAlert('critical', `Carrier filtering hit: ${err} (${ALERT_CODES[err]}) texting ${to}`);
  }
  if ((status === 'undelivered' || status === 'failed') && ALERT_CODES[err] && mailEnabled() && OWNER_ALERT_EMAIL) {
    await send({
      to: OWNER_ALERT_EMAIL,
      subject: `SMS DELIVERY FAILURE (${err}) — ${ALERT_CODES[err]}`,
      text: `A text to ${to} failed at carrier level.\n\nError ${err}: ${ALERT_CODES[err]}\nStatus: ${status}\nMessageSid: ${sid}\n\nIf this is 30032/30034/30035, carriers are filtering your traffic — check the A2P/toll-free registration status immediately. Dashboard: https://tradetoolsmith.com/.netlify/functions/monitor`
    });
  }
  return { statusCode: 200, body: 'ok' };
};
