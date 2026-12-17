// Twilio Usage Trigger callback — fires when daily spend crosses the configured threshold.
// Emails Jacob so a runaway loop or leaked credential gets caught in hours, not on the invoice.
const mail = require('../lib/mail');

exports.handler = async (event) => {
  if (!await require('../lib/twilio').verifyTwilioRequest(event)) {
    return { statusCode: 403, body: 'forbidden' };
  }
  const body = event && event.isBase64Encoded
    ? Buffer.from(event.body || '', 'base64').toString('utf8')
    : (event && event.body) || '';
  const params = new URLSearchParams(body);
  const usage = params.get('CurrentValue') || params.get('CurrentUsage') || params.get('Usage') || 'unknown';
  const category = params.get('UsageCategory') || 'totalprice';
  const accountSid = params.get('AccountSid');
  let accountName = 'main account';
  if (accountSid && accountSid !== process.env.TWILIO_ACCOUNT_SID) {
    const clients = await require('../lib/store').listClients();
    const client = (clients || []).find(candidate => candidate.twilio_subaccount_sid === accountSid);
    accountName = client ? `${client.id} (${client.business_name || 'unnamed'})` : 'unknown account';
  }
  console.warn('TWILIO USAGE TRIGGER', category, usage);
  try {
    await mail.send({
      to: process.env.OWNER_EMAIL,
      subject: `Twilio usage alert (${accountName}): $${usage} today`,
      text: `Twilio usage trigger fired for ${accountName}.\nCategory: ${category}\nCurrent usage: ${usage}\n\nIf you don't recognize the activity, log into the Twilio console and check the usage + logs pages — and message Devin.`
    });
  } catch (e) { console.error('usage alert email failed', e); }
  return { statusCode: 200, body: 'ok' };
};
