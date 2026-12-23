# System architecture — Trade Toolsmith lead-response platform

## Request flows

### A. Missed call → text-back (the core money loop)
```
customer calls client number
  └─ client phone carrier forwards no-answer/busy → Twilio number
       └─ Twilio POST /.netlify/functions/twilio-voice  (signed, dedup by CallSid)
            ├─ TwiML greeting + Gather (speech or press-1 emergency forward)
            ├─ brain.think() → opening SMS via Twilio API  [fallback: static text if AI down]
            │    └─ SMS FAILS → URGENT owner text: "call them back NOW"
            ├─ owner email alert
            └─ <Gather> result → twilio-voice-action (speech folded into convo)
```

### B. SMS conversation loop
```
customer texts Twilio number
  └─ Twilio POST /.netlify/functions/twilio-sms  (signed, dedup by MessageSid)
       ├─ STOP → close conversation, stay silent forever after
       ├─ caps: >40 AI replies or >12 inbound/10min → human handoff message + owner alert
       ├─ brain.think(client, convo, body)   [schema-validated, backoff 800/2400ms, fallback on failure]
       ├─ reply SMS → carrier callback POST /sms-status (delivered/undelivered + filtering error alerts)
       ├─ qualified/handoff → owner SMS (with ack link) + owner email w/ transcript
       └─ saveConvo (merge-on-write) + saveLead once qualified
```

### C. Crons (netlify.toml scheduled, classic-mode functions)
```
followup-sequence */30min  — re-engagement touches 1-3 for stalled convos (quiet-hours aware)
owner-nudge */15min        — owner didn't acknowledge a qualified lead → escalate
followup-partials hourly   — abandoned form follow-ups
review-requests hourly     — booked+3days → Google review ask (once per customer ever)
weekly-report Mon 7am CT   — proof-of-value report per client
call-reconcile daily 14Z   — carrier truth vs system state; AUTO-RECOVERS dropped events
ops-watchdog hourly        — metric thresholds → alert emails; all alerts recorded for dashboard
```

### D. State
```
Netlify Blobs store 'lead-response':
  clients/<id>            client config (number, owner contacts, notes, trade, demo flag)
  convos/<client>/<phone> conversation transcripts (merge-on-write)
  convos-index/<client>   board index
  leads/<client>/<phone>  qualified lead records + outcome (booked etc.)
  metrics/YYYY-MM-DD      daily counters (events, latency, errors, delivery)
  alerts/YYYY-MM-DD       fired alert history (dashboard renders these)
  sms-seen/<sid> voice-seen/<sid>   webhook dedup markers
  sms-status/<sid>        per-message carrier delivery truth
```

### E. External dependencies and their failure posture
```
Twilio    voice+SMS carrier   outage → retries at Twilio edge; dedup makes replay safe
Anthropic conversation brain  outage → static fallback texts; owner alerted per convo
Resend    owner email         outage → owner SMS still fires (SMS-first alerting)
Netlify   hosting+functions   outage → Twilio queues webhooks; replays on recovery
Blobs     state               partial → getJson defensive-fallback; documented race residual
```

## Deployment
```
netlify deploy --prod --dir=site --functions=netlify/functions   (NETLIFY_AUTH_TOKEN env)
Site: static from site/ via tools/build.py (Jinja templates in templates/)
Functions: classic .js handlers — NOT streaming mode; crons declared in netlify.toml
Env vars: Netlify dashboard/CLI (TWILIO_*, ANTHROPIC_API_KEY, RESEND_*, STRIPE_*, ADMIN_SECRET)
```

## Rollback
```
Code: git revert + redeploy (same command). No database migrations exist — blobs are schemaless.
Client kill switch: customer stops call-forwarding → system goes inert instantly, zero uninstall.
Model rollback: ANTHROPIC_MODEL is pinned in brain.js — a bad model update is a one-line revert;
  brain regression suite (tools/brain-regression/run.js) must pass before any model/prompt change ships.
```
