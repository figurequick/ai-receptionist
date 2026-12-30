const { missedCallSmsEnabled } = require('./twilio');
const { sendOwnerAlert, missedCallAlertSms, leadAlertEmail, sendTeamLeadAlerts } = require('./alerts');
const { boardShortUrl } = require('./links');
const { send, enabled: mailEnabled } = require('./mail');
const ladder = require('./alert-ladder');
const { formatPhone } = require('./phone');

async function sendMissedCallAlert(client, toNumber, caller) {
  const missedCallSms = missedCallSmsEnabled(client);
  const alertBody = missedCallAlertSms({ caller, shop: client.business_name, textBack: missedCallSms, board: boardShortUrl(client) });
  let smsOk = false;
  let emailOk = false;
  const plan = ladder.missedCallPlan(client);
  if (plan.sms && client.owner_phone) {
    try {
      const smsRes = await sendOwnerAlert(
        Object.assign({}, client, { twilio_number: toNumber }),
        alertBody,
        { kind: 'missed-call', customer_phone: caller }
      );
      smsOk = !!(smsRes && smsRes.ok);
    } catch (e) { console.error('missed call owner alert failed', e); }
  }
  if (mailEnabled() && client.owner_email) {
    try {
      const rich = leadAlertEmail({ shop: client.business_name, heading: 'Missed call', name: caller, phone: caller, urgency: 'urgent', summary: missedCallSms ? 'Automatic text-back was sent. Please call them back.' : 'Automatic text-back is OFF - please call them back.', board: boardShortUrl(client) });
      const mailRes = await send({
        to: client.owner_email,
        subject: `Missed call — ${formatPhone(caller)}`,
        text: rich.text,
        html: rich.html
      });
      emailOk = !mailRes || mailRes.ok !== false;
    } catch (e) { console.error('missed call email failed', e); }
  }
  try {
    const rich = leadAlertEmail({ shop: client.business_name, heading: 'Missed call', name: caller, phone: caller, urgency: 'urgent', board: boardShortUrl(client) });
    await sendTeamLeadAlerts(Object.assign({}, client, { twilio_number: toNumber }), {
      smsBody: alertBody, sms: plan.sms, email: true,
      emailSubject: `Missed call — ${formatPhone(caller)}`, emailText: rich.text, emailHtml: rich.html
    });
  } catch (e) { console.error('team missed-call alert failed', e); }
  return { ok: smsOk || emailOk || !plan.sms, smsOk, emailOk, gated: !plan.sms, gate_reason: plan.reason };
}

module.exports = { sendMissedCallAlert };
