// Voice fallback — Netlify outage version of the missed-call path. The caller hears a
// human-sounding apology instead of a dead line, and Jacob is texted the caller's number
// so the lead can be worked manually until the platform recovers.
exports.handler = function(context, event, callback) {
  const from = event.From || 'unknown';
  const to = event.To || '';

  const twiml = new Twilio.twiml.VoiceResponse();
  const voiceOnly = event.voice_only === '1';
  const greeting = "Hi — thanks for calling! Our phones are having a brief technical hiccup right now, but the owner has been notified and will call you back personally very shortly. " +
    (voiceOnly ? 'Sorry about this.' : 'Sorry about this — please feel free to text this number as well.');
  twiml.say({ voice: 'alice' }, greeting);
  twiml.hangup();

  const client = context.getTwilioClient();
  const alertTo = context.FALLBACK_ALERT_PHONE;
  const alertFrom = context.FALLBACK_ALERT_FROM || to;
  const done = () => callback(null, twiml);
  if (voiceOnly && !context.FALLBACK_ALERT_FROM) {
    console.error('FALLBACK_ALERT_FROM not set; cannot alert for subaccount number', to);
    done();
    return;
  }
  if (alertTo) {
    client.messages.create({
      from: alertFrom,
      to: alertTo,
      body: `SYSTEM FALLBACK ACTIVE — a customer CALLED during an outage and got the fallback greeting.\nCaller: ${from}\nLine called: ${to}\n\nCall them back manually right now — the automated text-back system is down.`
    }).then(done).catch((e) => { console.error('voice fallback alert failed', e); done(); });
  } else {
    done();
  }
};
