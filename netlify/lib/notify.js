// Owner email is the dependable alert channel: texting needs carrier registration and is off for
// voice-only tenant numbers. Failures are retried once, recorded for the admin view and reported.
const mail = require('./mail');
const store = require('./store');

async function attempt(message) {
  try {
    const result = await mail.send(message);
    return !(result && result.ok === false);
  } catch (error) {
    console.error('owner email error', error && error.message);
    return false;
  }
}

async function recordFailure(client, kind, reason) {
  console.error('owner notification failed', client.id, kind, reason);
  try {
    const at = new Date().toISOString();
    await store.updateJson('notify-failures', list =>
      [...(list || []), { client_id: client.id, kind, reason, at }].slice(-200));
  } catch (error) { console.error('notification failure record failed', error.message); }
  const admin = process.env.OWNER_EMAIL;
  if (admin && mail.enabled() && admin !== client.owner_email) {
    await attempt({
      to: admin,
      subject: `Owner alert NOT delivered: ${client.business_name || client.id}`,
      text: `A ${kind} alert for ${client.business_name || client.id} could not be emailed (${reason}). Check the customer's alert address.`
    });
  }
}

async function notifyOwner(client, { subject, text, html, kind }) {
  let reason = null;
  if (!client.owner_email) reason = 'no owner email on file';
  else if (!mail.enabled()) reason = 'email is not configured';
  else {
    const message = { to: client.owner_email, subject, text, html };
    if (await attempt(message) || await attempt(message)) return { ok: true };
    reason = 'provider rejected the message twice';
  }
  await recordFailure(client, kind, reason);
  try { await require('./metrics').incr({ notification_failures: 1 }); } catch (metricError) {}
  return { ok: false, reason };
}

module.exports = { notifyOwner };
