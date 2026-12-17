// Twilio Usage Trigger callback — fires when daily spend crosses the configured threshold.
// Emails Jacob so a runaway loop or leaked credential gets caught in hours, not on the invoice.
const mail = require('../lib/mail');

exports.handler = async (event) => {
  const params = new URLSearchParams(event.body || '');
  const usage = params.get('CurrentUsage') || params.get('Usage') || 'unknown';
  const category = params.get('UsageCategory') || 'totalprice';
  console.warn('TWILIO USAGE TRIGGER', category, usage);
  try {
    await mail.send({
      to: process.env.OWNER_EMAIL,
      subject: `Twilio usage alert: $${usage} today`,
      text: `Twilio usage trigger fired.\nCategory: ${category}\nCurrent usage: ${usage}\n\nIf you don't recognize the activity, log into the Twilio console and check the usage + logs pages — and message Devin.`
    });
  } catch (e) { console.error('usage alert email failed', e); }
  return { statusCode: 200, body: 'ok' };
};
