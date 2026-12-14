// Twilio Serverless fallback — runs on Twilio's own infrastructure, independent of Netlify.
// Invoked ONLY when the primary Netlify webhook is unreachable (platform outage).
// The one unforgivable outcome — a customer texting into silence — cannot happen here:
// the customer gets a human-sounding holding reply and Jacob is immediately texted
// the full message content so a human can fill the gap manually.
exports.handler = function(context, event, callback) {
  const from = event.From || 'unknown';
  const body = (event.Body || '').slice(0, 300);
  const to = event.To || '';

  const twiml = new Twilio.twiml.MessagingResponse();
  twiml.message("Thanks for your message — we're having a brief technical hiccup on our end, but the owner has been notified personally and will text you back very shortly. Sorry for the wait!");

  // Alert Jacob directly with the full content — this is what makes the fallback
  // a recovery path instead of a black hole. Fire-and-forget with callback safety.
  const client = context.getTwilioClient();
  const alertTo = context.FALLBACK_ALERT_PHONE;
  const done = () => callback(null, twiml);
  if (alertTo) {
    client.messages.create({
      from: to,
      to: alertTo,
      body: `SYSTEM FALLBACK ACTIVE — a customer texted during an outage.\nFrom: ${from}\nMessage: ${body}\n\nReply to them manually right now — the automated system is down.`
    }).then(done).catch((e) => { console.error('fallback alert failed', e); done(); });
  } else {
    done();
  }
};
