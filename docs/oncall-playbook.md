# On-call playbook — what to do when each alert fires

Every alert the system can fire, what it means, and the exact response. Ordered by severity.

## CRITICAL — act within the hour

### "SMS DELIVERY FAILURE (30032/30034/30035)"
Means: carriers are filtering your texts. Customers are getting silence right now.
1. Check registration status: Twilio console → Messaging → Regulatory compliance. 30032 = toll-free verification; 30034/30035 = A2P campaign problem.
2. If registration incomplete/rejected: fix and resubmit same day (docs/twilio-verification-fallback.md).
3. If registration looks fine: open Twilio support ticket with the MessageSid from the alert.
4. Notify affected client owners manually if their leads are affected — a heads-up phone call saves the account.
5. Do NOT scale ad spend while this is active.

### "URGENT: the automatic text-back to X FAILED to send"
Means: one specific customer got nothing. A human must fill the gap.
1. Call/text that customer yourself (or the client owner does) within minutes.
2. Then diagnose: check Twilio error in function logs; usually balance, number misconfig, or carrier block.

### "RECONCILE ALERT — NOT RECOVERED"
Means: a carrier event dropped AND auto-recovery failed. Manual callback required.
1. Call the customer number in the alert.
2. Check why recovery failed — usually the number itself is unreachable/deactivated.

## WARNING — act same day

### "AI error rate >25%"
Means: Anthropic outage or a bad brain deploy. Fallbacks are absorbing it but quality is degraded.
1. Check status.anthropic.com. If outage: nothing to do — fallbacks hold, owner alerts fire per-conversation.
2. If NOT an outage: suspect the last deploy. `git log` the brain.js changes; revert + redeploy if recent.
3. Run tools/brain-regression/run.js — it must pass 35/35 before considering the incident closed.

### "AI avg latency >8s"
1. Usually Anthropic congestion — transient. If persistent 24h+, consider model swap (regression suite first).

### "SMS failure rate >10%"
Means: API-level send failures (not carrier filtering — that's CRITICAL above).
1. Twilio console → check account balance and number status first. 90% of the time it's balance or a suspended number.

### "EVENT DROP: zero inbound events"
Means: weekday afternoon silence when yesterday was active — webhooks may not be reaching us.
1. Verify manually: text the demo line. If the system responds, the canary was a false positive (slow day) — note and move on.
2. If no response: check Twilio number webhook config (console → phone numbers → voice/sms webhook URLs) and Netlify function health. This is the worst operational scenario — treat as critical if confirmed.

### "X bad-signature webhook hits"
Means: misconfiguration or probing.
1. Under 20/day scattered: internet noise, ignore.
2. Bursts or sustained: verify auth token hasn't rotated in Twilio console; check function logs for patterns.

## Weekly routine (5 minutes, Monday)
1. Open the ops dashboard — scan the banner. Green = done.
2. Read the backlog-review automation email — act on anything marked READY NOW.
3. Glance at delivered vs. sent ratio — should be >95% once A2P is approved.

## Escalation
Anything you can't resolve in 30 minutes: message Devin with the alert text — the full system
context is in docs/ and the fix loop is fast.
