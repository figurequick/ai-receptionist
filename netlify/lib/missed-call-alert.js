const { missedCallSmsEnabled } = require('./twilio');
const { sendOwnerAlert } = require('./alerts');
const { enabled: mailEnabled } = require('./mail');
const { notifyOwner } = require('./notify');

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
  if ((mailEnabled() && client.owner_email) || client.self_serve) {
    await notifyOwner(client, {
      kind: 'missed-call',
      subject: `Missed call — ${caller}`,
      text: missedCallSms
        ? alertBody
        : `A customer called ${client.business_name} and nobody picked up. Automatic text-back is OFF — please call them back.\n\nCustomer: ${caller}`
    });
  }
}

module.exports = { sendMissedCallAlert };
