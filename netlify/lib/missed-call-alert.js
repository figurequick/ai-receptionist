const { missedCallSmsEnabled } = require('./twilio');
const { sendOwnerAlert } = require('./alerts');
const { send, enabled: mailEnabled } = require('./mail');

async function sendMissedCallAlert(client, toNumber, caller) {
  const missedCallSms = missedCallSmsEnabled(client);
  const alertBody = missedCallSms
    ? `Missed call from ${caller} to ${client.business_name}. Please call them back.`
    : `Missed call from ${caller} to ${client.business_name}. Automatic text-back is OFF — please call them back.`;
  if (client.owner_phone) {
    try {
      await sendOwnerAlert(
        Object.assign({}, client, { twilio_number: toNumber }),
        alertBody,
        { kind: 'missed-call', customer_phone: caller }
      );
    } catch (e) { console.error('missed call owner alert failed', e); }
  }
  if (mailEnabled() && client.owner_email) {
    try {
      await send({
        to: client.owner_email,
        subject: `Missed call — ${caller}`,
        text: missedCallSms
          ? alertBody
          : `A customer called ${client.business_name} and nobody picked up. Automatic text-back is OFF — please call them back.\n\nCustomer: ${caller}`
      });
    } catch (e) { console.error('missed call email failed', e); }
  }
}

module.exports = { sendMissedCallAlert };
