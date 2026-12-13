# API contracts — webhook payloads the system consumes and produces

## Inbound (Twilio → us). All verified by HMAC-SHA1 signature (X-Twilio-Signature).

### POST /.netlify/functions/twilio-voice
Form fields used: From, To/Called, CallSid, plus Gather callbacks.
Returns: TwiML. Dedup: voice-seen/<CallSid>. Failure must never dead-end: always returns valid TwiML.

### POST /.netlify/functions/twilio-voice-action
Fields: Digits, SpeechResult, From, To. '1' = emergency forward to owner cell (never for demo clients).
Speech folded into conversation as inbound, brain replies by SMS. Returns TwiML.

### POST /.netlify/functions/twilio-sms
Fields: From, To, Body, NumMedia, MessageSid. Dedup: sms-seen/<MessageSid>.
STOP closes permanently. Caps: 40 AI replies/convo, 12 inbound/10min → human handoff.
Returns 200 always (never error — errors cost retries cost duplicates).

### POST /.netlify/functions/sms-status (delivery callbacks)
Fields: MessageSid/SmsSid, MessageStatus (queued/sent/delivered/undelivered/failed), ErrorCode, To.
30032/30034/30035 → immediate filtering alert. All outcomes recorded sms-status/<sid> + metrics.

### POST /.netlify/functions/stripe-webhook — billing events (see docs/stripe.md)
### POST /.netlify/functions/submission-created — Netlify Forms lead capture → notification chain

## Internal/owner endpoints
GET  /.netlify/functions/monitor — ops dashboard HTML (metrics + alerts + status banner)
GET  /.netlify/functions/health — liveness
GET  /.netlify/functions/public-stats — aggregate proof stats (threshold-gated on site)
POST /.netlify/functions/lead-outcome — token-protected; owner marks booked/lost; schedules review ask
GET  /.netlify/functions/owner-ack — owner acknowledgment link (stops nudges)
GET  /.netlify/functions/board, /pipeline — internal boards

## Outbound APIs we consume
Twilio REST: Messages.json (sendSms — always carries StatusCallback), Calls.json (reconcile)
Anthropic: POST /v1/messages — strict JSON output contract validated by schema gate (brain.js)
Resend: owner email alerts. Anthropic model PINNED: claude-haiku-5-5 (no temperature, no prefill support — verified).
