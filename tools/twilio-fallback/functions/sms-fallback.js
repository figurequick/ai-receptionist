// Twilio Serverless fallback — runs on Twilio's own infrastructure, independent of Netlify.
// Invoked ONLY when the primary Netlify webhook is unreachable (platform outage).
// The one unforgivable outcome — a customer texting into silence — cannot happen here:
// the customer gets a human-sounding holding reply and Jacob is immediately texted
// the full message content so a human can fill the gap manually.
exports.handler = function(context, event, callback) {
  const from = event.From || 'unknown';
  const body = (event.Body || '').slice(0, 300);
  const to = event.To || '';

  // Alert Jacob directly with the full content — this is what makes the fallback
  // a recovery path instead of a black hole. Fire-and-forget with callback safety.
  const client = context.getTwilioClient();
  const alertTo = context.FALLBACK_ALERT_PHONE;
  const done = (twiml) => callback(null, twiml);

  (async () => {
    const now = Date.now();
    let inboundAt = null;
    if (event.MessageSid) {
      try {
        const inbound = await client.messages(event.MessageSid).fetch();
        const created = Date.parse(inbound.dateCreated || inbound.date_created || '');
        if (Number.isFinite(created)) inboundAt = created;
      } catch (e) {}
    }
    let alreadyReplied = false;
    try {
      const recent = await client.messages.list({ from: to, to: from, limit: 20 });
      alreadyReplied = (recent || []).some((message) => {
        const created = Date.parse(message.dateCreated || message.date_created || '');
        const status = String(message.status || '').toLowerCase();
        return Number.isFinite(created) && created >= now - 120000 && created <= now &&
          (inboundAt === null || created >= inboundAt) &&
          !['failed', 'undelivered', 'canceled'].includes(status);
      });
    } catch (e) {
      console.error('fallback recent reply lookup failed', e);
    }

    const twiml = new Twilio.twiml.MessagingResponse();
    const alertBody = alreadyReplied
      ? `SYSTEM FALLBACK — primary webhook errored after the system had already replied.\nFrom: ${from}\nMessage: ${body}\nCheck the thread.`
      : `SYSTEM FALLBACK ACTIVE — a customer texted during an outage.\nFrom: ${from}\nMessage: ${body}\n\nReply to them manually right now — the automated system is down.`;
    if (!alreadyReplied) {
      twiml.message("Thanks for your message — we're having a brief technical hiccup on our end, but the owner has been notified personally and will text you back very shortly. Sorry for the wait!");
    }

    if (alertTo) {
      try {
        await client.messages.create({ from: to, to: alertTo, body: alertBody });
      } catch (e) {
        console.error('fallback alert failed', e);
      }
    }
    done(twiml);
  })().catch((e) => {
    console.error('fallback processing failed', e);
    const twiml = new Twilio.twiml.MessagingResponse();
    twiml.message("Thanks for your message — we're having a brief technical hiccup on our end, but the owner has been notified personally and will text you back very shortly. Sorry for the wait!");
    done(twiml);
  });
};
