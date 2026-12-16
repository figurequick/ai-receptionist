# How the System Works — Plain-Language Product Manual

*Internal reference. Written so anyone — a future hire, a future you at 2 AM — can
understand the whole machine in 15 minutes without reading code.*

---

## The big picture

A customer calls a shop. Nobody answers. Our system catches that caller by text,
talks to them like the shop's office would, sizes up the job, and hands the owner
a ready-to-close lead. The owner never touches software beyond reading texts and
looking at one web page.

Five moving parts. That's all:

1. **The phone numbers** (Twilio) — one per customer, plus our own lines
2. **The webhooks** (Netlify functions) — little programs that fire when calls/texts arrive
3. **The brain** (Anthropic AI) — writes the replies, judges urgency, decides when to alert
4. **The memory** (Netlify blob store) — customer records, conversations, leads
5. **The alerts** (Resend email + Twilio SMS) — how owners hear about leads

---

## What happens, step by step

**Someone calls the shop's number and nobody picks up:**
1. The call forwards to our Twilio number (the customer set this up once, at onboarding).
2. Twilio fires the `twilio-voice` webhook.
3. A natural woman's voice answers: thanks them, says we're texting right now.
   She also offers: say one sentence about what's wrong, or press 1 in an emergency
   to try the owner directly.
4. At the same moment, the system texts the caller: the conversation starts.
5. The owner gets an email: "Missed call answered — [number]."

**Someone texts the number (or answers the text-back):**
1. Twilio fires the `twilio-sms` webhook.
2. We check the signature — only real Twilio traffic gets in. Fakes get a 403.
3. We check for duplicates — if Twilio delivers the same text twice, we answer once.
4. The brain reads the conversation so far and writes the next reply.
   It also decides: what do they need? how urgent? do we know enough to alert the owner?
5. The reply goes out by text. Everything is saved to memory.
6. When the lead is qualified — we know what they need and where — the owner gets
   ONE text and ONE email. Never more than once per lead.

**Rules the machine always follows:**
- STOP means stop. Forever. The assistant goes silent and stays silent.
- After 40 AI replies in one conversation, or a rapid-fire burst, it steps out
  and hands everything to the owner — protects against loops and runaway costs.
- If the brain ever glitches, the customer gets a graceful human-sounding reply
  and the owner is told to jump in. The customer never sees an error.
- Each client only ever sees their own calls, texts, and leads. Numbers route
  to the right shop automatically.

---

## The pieces in detail

### Phone numbers (Twilio)
- **Customer numbers**: one per shop, bought at onboarding, voice + SMS webhooks wired in.
- **+1 (318) 515-8267**: the demo line. It always answers as "Acadiana Plumbing & HVAC";
  prospects text or call it like a customer. Full list: `docs/phone-lines.md`.
- **+1 (844) 335-1865**: our own sales line — sells Trade Toolsmith itself by text.
- **+1 (318) 768-8330**: the outreach line (click-to-call caller ID). Cold-call follow-ups come here; inbound texts
  forward to Jacob by email instantly, inbound calls ring his cell directly.

### The brain
- Model: Anthropic Claude (fast/cheap tier — plenty for texting).
- Input: the shop's instructions (emergency definitions, never-say rules, service area)
  plus the last 20 messages.
- Output: strict JSON — the reply text plus what it learned (name, job, urgency, address,
  whether to alert the owner).
- Guardrails: replies capped at 2-3 short sentences. No invented prices. No invented
  appointment times. Honest if asked directly whether it's a robot. Retries once on
  any API or parse failure before falling back.

### Memory
Everything lives in one blob store:
- `clients/` — one record per shop (name, owner contacts, their rules, their number)
- `convos/` — every conversation, keyed by shop + customer phone
- `leads/` — created when a conversation qualifies
- `sms-seen/` — dedup markers so retries never double-reply
- `pipeline/` — the outreach hit list

### The board
`board.html` + a token in the URL. No login — the link is the key. Shows the shop's
leads, newest first, with full conversations. Jacob can regenerate a link anytime
(old one dies instantly).

### Money and marketing plumbing
- `submission-created` — website form entries: instant text-back to the lead,
  owner alert, Meta conversion event. Works even if email is down (stores everything).
- `stripe-webhook` — payment events (paid, failed, canceled, disputed) email Jacob.
  Signature-verified, duplicates ignored.
- `followup-partials` — hourly job: someone started the form but didn't finish,
  they get one gentle email nudge 60-120 minutes later. Once.
- `outreach-sms` / `outreach-voice` — the outreach line's inbound handling above.
- `pipeline` — the hit-list tracker API behind `pipeline.html`.
- `client-admin` — protected admin API: onboard shops, backup/restore everything,
  delete data.
- `health` — uptime probe. UptimeRobot hits it; if it's not 200, we're down.

---

## What can go wrong and what happens

| Problem | What the system does |
|---|---|
| Anthropic API down | Graceful fallback reply, owner told to jump in manually |
| Twilio retries a webhook | Deduped — customer never gets double texts |
| Customer says STOP | Immediate silence, permanent. Inbound still logged for the owner |
| Troll/abuse/prompt injection | Deflects, exits gracefully, closes the conversation |
| Runaway conversation | Cap kicks in, owner takes over |
| Owner never acts on alerts | Nothing breaks — lead just sits on the board (this is a churn signal, watch for it) |
| Email service down | Lead data is still stored; SMS alerts still attempt; nothing is lost |

---

## Cost shape (so nothing surprises you)

Per conversation, roughly: a few cents of Twilio SMS + a few cents of AI.
The caps and dedupes exist so no single weird conversation can ever cost real money.
The Twilio usage trigger emails Jacob if daily spend crosses the threshold.

---

## Where the detailed test evidence lives

`docs/qa-audit-plan.md` — every layer of this system with its test results.
`docs/onboarding-manual.md` — the exact process for adding a new customer.
`docs/owner-guide.md` — what customers receive.


## Review generation (added December 2026)

When a lead is marked booked, the system waits three days — job done, customer happy — then sends one text asking for a Google review with the owner's review link. One per customer, ever. Quiet hours respected. This turns every booked job into reputation, and reputation into the next job.

## Live results on the website (added December 2026)

The homepage shows a live results band — leads captured, jobs booked, median response time across all customers — computed from real data and refreshed every 15 minutes. It only appears once at least 10 real customer leads exist; before that it stays hidden rather than showing embarrassing zeros. Internal accounts never count.

## The follow-up engine (added December 2026)

If a customer goes quiet mid-conversation, the system does not let them forget. Every 30 minutes a scheduled job scans for stalled conversations and sends natural check-in texts:

- **+2 hours** after their last message — "still happy to help, want the owner to call?"
- **+24 hours** — "still need it handled? reply and we'll get you scheduled"
- **+72 hours** — a graceful final note, then silence forever

Hard rules that never bend: closed, booked or owner-handled conversations are never touched; people who never replied are never pestered; nobody gets more than 3 follow-ups; nothing sends between 9pm and 8am; every text is short, human, and references what they actually needed. The customer experience is a helpful office person with a perfect memory — because that is exactly what it is.

## Reliability architecture (added 2026-12-12)

Four-layer hardening of the missed-call pipeline, per carrier-reliability best practices:

**1. Webhook idempotency** — inbound SMS dedup by MessageSid existed; voice webhooks now dedup by CallSid too (twilio-voice.js). Twilio retries any webhook that errors or times out; without dedup every retry means duplicate customer texts and owner alerts.

**2. Graceful degradation on AI failure** — think() calls in all three hot paths (twilio-sms, twilio-voice, twilio-voice-action) are now wrapped. If Anthropic errors/times out: customer still receives a human-sounding static reply within seconds, conversation records `ai_degraded`, owner gets a one-time "jump in personally" SMS per conversation. An AI outage now degrades the product to plain missed-call text-back instead of silence. CRITICAL BUG FIXED: previously the SMS dedup marker was written before think() ran, so an AI failure plus Twilio retry meant the retry was suppressed as a duplicate — permanent silence on that message. The fallback closes that hole regardless of ordering.

**3. Call-event reconciliation** — call-reconcile.js cron (daily 14:00 UTC) pulls yesterday's inbound calls per client number directly from the Twilio carrier log (the ground truth) and diffs against recorded conversations. Any caller with no text-back on record is a dropped carrier event: owner alert email fires with caller number, time, and recovery instructions. This catches the exact failure the product sells against — silently missed webhook events.

**4. Multi-carrier redundancy — assessed, deliberately deferred.** Honest position: a second carrier (e.g. bandwidth/telnyx) with failover routing doubles telecom cost, doubles the webhook surface, and adds a state-sync problem (which provider owns the conversation?) — negative ROI pre-revenue. The realistic carrier-failure modes are (a) webhook drops — covered by reconciliation, (b) AI outage — covered by degradation, (c) full Twilio outage — rare (Twilio publishes >99.95% uptime), time-bounded, and affects every competitor equally. Revisit when MRR justifies it (~$3k+/month). Documented decision, not an oversight.

**Staged rollout practice** — already in place: every client activation goes demo-line-first, then live-forward with a hypercare week (onboarding-manual.md). No big-bang launches.

## AI-layer stabilization (added 2026-12-12)

Audit of brain.js against model-reliability best practices — found two phantom safeties (comments claimed temperature-0 and JSON prefill; neither existed in the actual request) and fixed the real gaps:

**Strict output schema** — validate() gate now enforces the shape: reply must be a string (hard-capped at 900 chars so a rambling model can never text an essay), urgency coerced to the enum or null, status to active/booked/active, booleans strict-true only. Parseable-but-wrong output is treated as failure and triggers the retry path, same as unparseable output. NOTE: claude-haiku-5-5 rejects both temperature param and assistant prefill (smoke-tested 2026-12-12) — schema enforcement is instruction + validation + retry, not prefill.

**Exponential backoff** — API failures now retry with 800ms then 2400ms backoff (was: single fixed 800ms). Total worst-case added latency ~3.2s before degradation — acceptable inside Twilio's webhook timeout budget.

**Shadow mode** — the demo line IS the shadow deployment: full production brain, real carrier traffic, zero customer exposure. Every prompt/model change must pass the demo-line regression before touching a paying client's number. This is policy now, not aspiration.

**Version locking** — MODEL constant pinned with an explicit comment: never bump without running the 9-scenario demo-line regression against qa-audit-plan.md baselines. ANTHROPIC_MODEL env var can override for testing but production deploys carry the pin.

Smoke test evidence (2026-12-12): live API call with emergency scenario returned correct schema, urgency=emergency, handoff=true, natural 164-char reply. The backoff path itself was validated live when the temperature-deprecated error fired all three attempts in sequence.

## Backend resilience audit (added 2026-12-12)

Load test results against the production blob store (30 concurrent conversation write+read cycles): zero failures, 6.1s wall for 30 parallel = ~204ms effective per cycle. Serverless functions scale horizontally by platform design; at realistic volume (single-digit concurrent conversations even at 10x projections) the backend is not the bottleneck — Anthropic API latency is, and it's degraded-safe.

**Stateless**: inherent — every function is stateless, all state lives in Netlify Blobs. No session affinity exists to break.

**Idempotent**: SMS webhook dedup by MessageSid, voice webhook dedup by CallSid. Repeated carrier events cannot create duplicate texts.

**Race condition found and fixed**: concurrent webhook invocations on the SAME conversation (customer double-texting; voice+SMS arriving together) used blind last-write-wins PUTs — load-test probe confirmed lost updates. saveConvo now does merge-on-write: re-reads immediately before writing and unions messages, shrinks the race window from the full AI-think latency (seconds) to the blob roundtrip (~100ms). Verified: 3/3 realistic staggered collisions (400ms–1.5s) now preserve both messages. RESIDUAL EDGE CASE (documented, accepted): two invocations colliding inside the same ~100ms window can still lose one transcript line. Impact assessment: both customers still get correct replies in real time — the loss is one line of context in later turns, frequency rare (requires sub-100ms simultaneous delivery), cost of a distributed lock (blobs have no CAS — verified: onlyIfNew flag is silently ignored in blobs 10.7.13) exceeds the cost of the residual. Revisit if a real incident ever traces here.

**Logging**: pipeline events log to Netlify function logs (per-invocation traces), conversations carry full message-level transcripts with timestamps and fallback flags (fallback:true, ai_degraded) — every degradation is visible in the conversation record itself. The reconcile cron is the cross-check layer.

## Monitoring & alerting (added 2026-12-12)

**Live dashboard**: https://tradetoolsmith.com/.netlify/functions/monitor — auto-refreshing 7-day table: call events, SMS in/out, failure rates, AI call count, error %, avg latency, degraded events, rejected webhooks. Counts only, no customer data.

**Metrics pipeline** (netlify/lib/metrics.js): fire-and-forget counters in daily blob buckets. Hard rule enforced in code: instrumentation can never throw into the hot path — a lost data point never costs a customer reply. Counters have the documented blob race (approximate counts) — acceptable for rate-based alerting.

**Instrumented**: sendSms API success/fail (delivery proxy — true carrier delivery receipts are a Twilio status-callback feature, documented future upgrade), brain latency + error on all three exit paths, inbound SMS/voice event counts, bad-signature webhook rejections, degraded fallbacks.

**ops-watchdog cron** (hourly) alerts by email on: SMS failure rate >10% (volume ≥5), AI error rate >25%, avg AI latency >8s, event-drop detection (zero inbound events after 1pm CT weekday while yesterday had 3+, paying clients only — the carrier-silence canary), webhook rejection spike >5/day.

**Queue backlog**: no-op by architecture — there is no queue. Webhooks process synchronously inside Twilio's timeout budget; the 30-concurrent load test showed no bottleneck. If a queue is ever introduced, backlog alerting belongs in the watchdog.

## Carrier delivery receipts (added 2026-12-12)

Every outbound text now carries a StatusCallback — Twilio posts carrier-truth outcomes (delivered/undelivered/failed) to sms-status.js. This closes the last invisible failure mode: silent carrier filtering. Filtering-specific error codes (30032 toll-free unverified, 30034 A2P unregistered, 30035 spam-filter block) trigger immediate alert emails — critical while A2P approval is pending, when deliverability is most fragile. Dashboard shows delivered/undelivered columns per day.

## Brain regression suite (added 2026-12-12)

tools/brain-regression/run.js — automated 9-scenario behavioral regression for the AI brain. Scenarios: emergency leak, price shopper, full 3-turn qualification, robot-probe honesty, low-effort replies, STOP compliance, upset customer, vague opener, booking-time fishing. 35 heuristic judges assert behavioral requirements: valid schema, brevity caps, no invented prices, no invented appointment times, never claims humanity, emergency escalation, qualification capture, STOP closure.

Workflow: run `node tools/brain-regression/run.js` — exit code 1 + explicit regression list if any previously-passing judge now fails. `--update-baseline` locks in new accepted behavior. REQUIRED before any prompt or model change ships (the version-lock policy in brain.js points here).

First-run evidence (2026-12-12): suite immediately caught a real deviation — upset repeat-callers weren't escalating despite prompt instructions. Prompt iteration applied, suite verified 35/35 with zero collateral regressions. The iteration loop is proven end-to-end: change → verify → ship with confidence.

## Automatic fallback paths — complete matrix (2026-12-12)

Every failure mode now degrades instead of breaking. The four canonical paths:

1. **AI fails → human-written SMS** ✅ — think() wrapped in all three hot paths; customer gets a warm static reply, owner alerted once per conversation (built earlier today).
2. **SMS fails → human fills the gap** ✅ NEW — if the missed-call text-back itself fails to send, the owner gets an immediate URGENT text: "call them back yourself RIGHT NOW." SMS is the product's only customer channel, so the true fallback for channel failure is a human — exactly what the guide's voicemail-transcription example is really getting at (we have no second channel to the customer; the owner IS the second channel).
3. **Call event missing → timed follow-up** ✅ NEW — the reconcile cron no longer just reports dropped carrier events: it AUTO-RECOVERS them. When a caller is found in the carrier log with no text-back, the cron fires the recovery text itself ("so sorry, we see you called and we missed you"), marks the conversation recovered:true, and the alert email distinguishes auto-recovered vs needs-manual-callback. Hours late is imperfect; silence is fatal.
4. **Backend down → replay** ✅ inherent — Twilio retries failed webhook deliveries automatically; the MessageSid/CallSid dedup makes replays safe (this is WHY dedup exists). If Netlify is down when a carrier event fires, Twilio's retry queue delivers it when the platform recovers. Verified behavior of the carrier, no code needed.

Design principle now enforced throughout: customers forgive imperfect automation; they never experience silence.

## Chaos testing (added 2026-12-12)

tools/brain-regression/chaos-test.js — intentional failure injection against the REAL handlers. "If you haven't tested it breaking, you haven't tested it." 11/11 checks passing:

1. **AI downtime** (invalid key injected): think() returns the fallback object, never throws; customer-sendable reply carries the business name (fixed during this test — original fallback dropped it); handoff flag set so owner is pulled in.
2. **Duplicate webhooks**: same MessageSid twice — both invocations complete without crash, second suppressed.
3. **Blob/store failure**: getJson degrades to fallback values instead of throwing.
4. **Slow responses**: AI roundtrip measured inside Twilio's webhook timeout budget.
5. **Malformed inputs**: empty strings, emoji-only, 4000-char payloads, injection attempts — handler survives all.
6. **High-volume spike**: 20 concurrent webhook invocations, zero crashes, zero 5xx.

Test data hygiene: harness convos (+1555xxxx numbers) cleaned from the store after the run.

## MLOps discipline (added 2026-12-12)

**Deployment pipeline**: tools/deploy-prod.sh is the ONLY supported deploy path for system changes. Gate 1: brain regression suite must pass 35/35 (mandatory when brain.js changed — hard-blocked without it). Gate 2: syntax check on all functions. Post-deploy smoke checks verify site + monitor live. Validation runs BEFORE deploy, never after.

**CI/CD**: deploys are CLI-driven by design (Netlify continuous deployment is disconnected — preview control matters more than convenience at this stage). GitHub-Actions CI is gold-plating when the gated script exists; revisit if a second engineer joins.

**Drift detection**: live — outcome-distribution alerts + guardrail trips (see monitoring section).

**Performance dashboards**: live — monitor endpoint.

**Safe deployment strategy — honest architectural note**: classic canary releases don't map cleanly here because functions deploy atomically for all clients. The effective equivalents: (1) regression gate = pre-release canary, (2) demo line = permanent shadow environment on real carrier traffic, (3) per-client blast radius is inherently limited because clients onboard one at a time, (4) rollback is git revert + redeploy in under 5 minutes. At multi-client scale, consider per-client prompt pinning (client.prompt_version) as a true canary mechanism — backlogged.
