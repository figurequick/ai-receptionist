# Reliability Hardening + Word-of-Mouth Engineering — Investigation Report

Internal document. December 13, 2026.

---

## PART 1 — Reliability hardening

Ranked by blast radius: what breaks the most customers the fastest.

### R1 — CRITICAL: single-invocation state corruption risk (write-path atomicity)

The core SMS flow reads a conversation, mutates it, writes it back. Two rapid inbound
texts from the same customer (extremely common — people double-text) can interleave:
both read the same convo, both write, one overwrite loses a message. The board snapshot
migration already proved this bug class is real, not theoretical (the race that collapsed
the board to one entry during the speed work).

**Hardening:**
- Per-conversation write serialization: include the message count or a version stamp in
  the convo object; on write conflict, re-read and merge rather than overwrite.
- Cheap version: append-only message log (messages stored as individual keys, convo object
  holds only metadata) — eliminates the race structurally rather than by lock.
- Priority: HIGH before customer volume. Every missed message is a degraded customer experience
  in the exact product whose entire promise is "nothing gets missed."

### R2 — HIGH: lost inbound messages when the platform is down

When Netlify was down (credit incident), Twilio webhooks got 5xx. Twilio retries briefly
then gives up — those customer texts are GONE forever. The customer texted into a void and
got nothing. This is the worst possible failure for this product: silent loss is worse than
a loud outage.

**Hardening:**
- Twilio offers a fallback URL for webhooks — configure a secondary endpoint (even a minimal
  always-on worker elsewhere) that captures the payload to a dead-letter store and replies
  with a static "we'll be right with you" TwiML. Cost: nearly nothing; benefit: zero lost leads.
- The ops-watchdog already catches platform death — but the gap between death and human
  response is where leads die. The fallback endpoint is the real fix.
- Priority: HIGH. This is cheap insurance against the exact incident that already happened once.

### R3 — HIGH: owner-alert delivery is single-point-of-failure per lead

If the owner's carrier filters the alert SMS (or their phone is off/dead), the alert is gone.
There is no retry. The nudge system partially covers this (it re-sends at 15 min) — but only
if `owner_alerted` was set, which happens even when the SMS physically failed.

**Hardening:**
- Track SMS delivery status per alert (sms-status webhook already receives delivery receipts —
  wire alert delivery confirmation into convo state). If delivery fails or stays unknown after
  5 minutes, escalate channel: email + a voice call to the owner ("press 1, you have a hot lead").
  A voice call escalation is the ultimate can't-ignore channel and fits the emergency logic.
- Priority: HIGH — one filtered alert on a hot lead is a customer who thinks the product didn't work.

### R4 — MEDIUM: AI provider single point

Anthropic outage = degraded mode (fallback replies — already handled gracefully, good).
But sustained outage means no qualification at all.

**Hardening:** fallback chain to a second provider (OpenAI/Gemini) behind the same prompt
interface. Effort is moderate; defer until first real outage — the static fallback already
prevents silence, which is the critical floor. Backlog.

### R5 — MEDIUM: cron silent death

The nudge, warm-text, and report systems all depend on Netlify scheduled functions firing.
Cron heartbeat tracking exists (system/cron-heartbeats) — verify the watchdog actually alarms
when a heartbeat goes stale, not just records it. Gap if unverified.

### R6 — MEDIUM: secrets/config degradation

A bad env var deploy (wrong Twilio creds, expired token) degrades silently in pieces.
**Hardening:** extend health.js beyond blob readability to a canary check per dependency
(Twilio API reachable, Anthropic key valid, blobs writable) — one endpoint that answers
"is every dependency alive," polled by UptimeRobot. Cheap, high value.

### R7 — LOW (already handled, verify only)

- Backup automation exists — verify restore path actually works once (untested backups are not backups).
- Regression/chaos suites gate brain changes — discipline is in place.
- Webhook signature rejection metrics exist.

### Priority order for implementation

1. R2 fallback webhook endpoint (half day, eliminates worst failure mode)
2. R3 delivery-confirmed owner alerts + voice escalation (half day)
3. R1 write-path atomicity (a day, structural)
4. R6 dependency canary (an hour)
5. R5 verify watchdog alarms on stale heartbeats (minutes — verify, maybe zero work)
6. R4/R7 backlog items

---

## PART 2 — Engineering word-of-mouth ("customers spontaneously tell other people")

Research basis: referral science consistently shows willingness-to-recommend spikes
immediately after a value moment and decays within weeks — the ask must trigger within
minutes-to-hours of the win, be specific, and be one-click (The Growth Folks referral-timing
research). McKinsey's customer-delight work: delight is an amplifier — satisfaction is the
foundation, moments of unexpected delight are what converts satisfied customers into
advocates. Trades-specific reality: contractors trade recommendations at supply houses,
in Facebook groups, and at counter conversations — the referable unit is always a STORY,
never a feature list.

### The product's natural delight moments — and how to weaponize each

**W1 — The first booked job (the master moment).** This is the single most emotional moment
in the customer relationship: the system just provably put money in their pocket. What most
companies do: nothing. What we do:
- The owner already gets the congratulations text (payment trigger). ADD: a genuinely
  celebratory moment — not corporate, personal. Jacob personally texts or calls:
  "That's the first one. That's why I built this thing." Founders doing this personally at
  small scale is the exact behavior that generates "you won't believe what my software guy did" stories.
- Then, within hours — the referral ask, specific and one-click: "Who's one shop owner you
  know who's always slammed? Text me their name — I'll do the same 30-second demo thing with
  them, no pressure." Timing is everything: the research says this ask is 3-5x more effective
  in the hours after the win than weeks later.

**W2 — The 2am test.** Already engineered — it's a story by design ("text it at 2am, it
answers"). Every time a prospect or customer does this and it works, they tell someone.
This is the product's most viral loop already; protect it religiously (reliability work
above directly serves it).

**W3 — The emergency save.** When the system catches a genuine emergency (flooding, no heat
in freeze) and the owner books it — that job often involves a grateful end-customer AND a
relieved owner. These become legend stories in trade communities: "customer's pipe burst at
11pm, system caught it, I was there at 7am while my competitor's phone rang out."
HARDENING THE PIPELINE: during hypercare, identify these saves and write them down — with
permission, they become testimonials; even without marketing use, Jacob referencing them in
sales calls spreads them.

**W4 — The weekly report as a shareable artifact.** The Monday report already quantifies value.
Upgrade the framing: make the first line a money-counter — "This week the system caught X
opportunities worth roughly $Y at your average ticket." Owners SHOW this to other owners —
at the supply house, literally pulling out their phone. A number a man can brag about is a
referral engine that runs without being asked.

**W5 — Unexpected personal touches at small scale.** The founder-scale advantage: things that
don't scale are the point. Examples that generate stories:
- Remembering details ("how'd that big commercial job turn out?")
- A hand-written card after the first month (cost: $1, impact: enormous — nobody does this)
- Fixing something before they notice it broken and telling them
These can't survive 500 customers — they don't need to. They need to survive the first 50,
who become the referral seedbed.

### Structural mechanics

**W6 — The referral ask, systematized.** Build the ask into the moments, never as standalone
begging. Trades culture note: contractors refer tools that make THEM look smart for knowing
about — the ask should hand them status, not just a favor: "you're one of the first shops in
Louisiana running this." Early-access status is a referral motivator on its own.

**W7 — Make the demo self-spreading.** The demo line is inherently forwardable — a customer
can literally tell another owner "text this number, watch what happens" with zero involvement
from us. The personalized demo feature just shipped makes this STRONGER: when a referred
prospect texts "my business is X" the demo becomes theirs instantly. This is the closest thing
to viral mechanics a B2B trades product can have. Protect the demo line's reliability above
almost everything — it is the referral engine itself.

**W8 — Facebook groups as listening posts.** Already in the playbook as a slow burn. The WOM
connection: when members ask "what do you use for missed calls," customers answer for you —
but ONLY if they have a story. Everything above is about manufacturing those stories honestly.

### The measurement question

How we know it's working: ask every new customer "how did you hear about us" at signup — one
field, tracked in the plan pipeline. When the first customer answers "another shop owner told
me," the flywheel has started. Target honest expectation: first organic referral within
90 days of customer #5 if the delight moments are executed.

### What NOT to do

- No referral discount schemes yet — premature, cheapens the founding relationship, and
  tradesmen distrust MLM-flavored mechanics. Revisit at scale.
- No review-begging automation blasting their customers — the review-requests engine exists
  but must stay conservative; nothing kills trade WOM faster than a vendor that spams THEIR customers.
- Never manufacture fake stories — one fabricated testimonial discovered in a tight community
  is terminal.

### Priority order

1. W1 first-booked-job moment engineering (celebration + timed referral ask) — the master moment, partially built
2. W4 money-counter weekly report framing — small copy change, large shareability upgrade
3. W7 protect demo line reliability — the referral engine IS the demo
4. W3 emergency-save story capture during hypercare — process, not code
5. W5 founder personal touches — behavior, not code
6. Referral-source tracking field — trivial, enables measurement
