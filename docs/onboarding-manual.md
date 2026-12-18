# Customer Onboarding Operations Manual — Trade Toolsmith

Purpose: every customer gets an identical, professional, no-improvisation onboarding.
Jacob executes the human steps; Devin executes the technical steps. Nothing is done
from memory — this document IS the process. If a step is wrong or incomplete, fix the
document, not just the instance.

Time budget: ~15 minutes of the customer's time total. Everything else is ours.

---

## PHASE 0 — Sale closed (T-minus setup)

Trigger: customer says yes (any terms — standard or founding-deferred).

Within 1 hour of the yes, send this exact text/email (fill brackets):

> Welcome aboard, [first name] — genuinely glad to have [Business Name] as a founding
> shop. Here's what happens next: I need about 15 minutes of info from you (below),
> then we build and test everything within 1 business day. You change exactly one
> setting on your phone at the end, and you're live.
>
> 1. What's the best cell for lead alerts? (the phone you actually carry)
> 2. Best email for the weekly summary and your lead board link?
> 3. What counts as an emergency for you — what should make us escalate immediately?
>    (examples: burst pipe / no heat / no AC in extreme weather / sewage / gas smell)
> 4. Anything the system should NEVER say? (exact prices? specific services you don't do?)
> 5. Do you offer free estimates — and is there anything you always want mentioned?
> 6. What areas do you serve? (so it never books outside your range)
> 7. Send me your logo if you want it on your lead board (optional).
>
> Terms recap, in writing as promised: the first 10 shops pay $197/month, locked in as
> long as they stay; standard price after the founding 10 is $297/month. No setup fee.
> 400 call minutes are included each month; extra minutes are $0.35 each, and we'll tell
> you before any overage is billed. Nothing is charged until your first real job is booked.
> If no job is booked within 30 days of going live, you owe nothing. No contract, cancel anytime.

Record in the CRM column of the outreach CSV: CLOSE DATE, TERMS TYPE, and the
customer's answers when they arrive.

---

## PHASE 1 — Provisioning (Devin, same business day)

Checklist — execute in order, check each box:

- [ ] 1. Provision a local voice-only number in its own Twilio subaccount (see below).
- [ ] 2. Create the client record through the `client-admin` provision action with:
  - id: lowercase-dash business slug (e.g. `boudreaux-plumbing`)
  - business_name, trade, city exactly as the customer says them
  - owner_first_name, owner_phone (their carried cell), owner_email
  - notes: their emergency definitions, never-say rules, estimate policy, service
    area — written as explicit instructions, using their answers verbatim where possible
  - voice_greeting: natural spoken version of their business name — test how unusual
    names sound (respell phonetically if needed, e.g. "Boudreaux" → "Boo-dro")
  - booking_url if they use one (most won't)
- [ ] 3. Confirm voice-only settings: `sms_disabled: true`, `missed_call_sms: false`.
- [ ] 4. Do not enable customer texting; incoming texts are recorded on the board and emailed.
- [ ] 5. Generate their board link (returned by client-admin) — verify it loads.
- [ ] 6. Generate the terms link (`client-admin` `terms_link`) and send it to the owner.
- [ ] 7. Jobber connection: send the `client-admin` `jobber_link` URL to the owner.
  The owner clicks “Allow Access” as a Jobber admin; call `jobber_link` again and
  confirm `connected` is set.
- [ ] 8. Run a controlled test call. Confirm the AI answers, a test lead appears on the
  board, the owner alert/email arrives, and the Request appears in Jobber before enabling
  call forwarding.
- [ ] 9. Run backup snapshot after provisioning (tools/backup.py).

### Subaccount provisioning

Send `POST /.netlify/functions/client-admin` with `Content-Type: application/json`:

```json
{
  "secret": "$ADMIN_SECRET",
  "provision": {
    "client": {
      "id": "boudreaux-plumbing",
      "business_name": "Boudreaux Plumbing",
      "trade": "plumbing",
      "city": "Lafayette",
      "owner_phone": "+13375550123",
      "owner_email": "owner@example.com",
      "terms": "founding"
    },
    "area_code": "337",
    "near_number": "+13375550123"
  }
}
```

`lead-outcome.js` only sends the founding payment trigger when `client.terms === 'founding'`.

This creates a dedicated Twilio subaccount and local number with the voice/SMS webhook
URLs, then stores the subaccount SID, number/SID, voice-only flags, board token, and client
settings. A failed number purchase keeps the subaccount SID for retry. Do not enable
forwarding until a controlled test call creates a board lead and delivers the owner alert
or email.

Each contractor subaccount gets a daily Twilio usage alert at $5 (`SUBACCOUNT_DAILY_USAGE_ALERT_USD` can override the threshold). The assigned number also has an outage voice fallback; `TWILIO_VOICE_FALLBACK_URL` can override its default. `near_number` is optional and must be E.164; it is searched within 50 miles if the requested area code has no available numbers.

To pin the Retell AI version, publish the desired version in Retell, then set `RETELL_AGENT_VERSION` in the environment.

### Central alert number

Set `OWNER_ALERT_FROM_NUMBER` only after its A2P campaign is approved. Until then,
voice-only contractor alerts go to email and the board; do not send owner alert SMS from
the contractor's number.

Deploying the `tt-fallback` Twilio Serverless service requires `FALLBACK_ALERT_FROM` to be
a main-account SMS-capable number, such as the demo number `+13185158267`.

## PHASE 2 — Rehearsal with the customer (15-minute call, next business day)

Script for the call:

1. (2 min) "I'm going to call your new line right now and play a customer — watch what
   happens." Perform a live test call while they're on the phone.
   They watch their own system work before it's even live. This is the moment
   buyer's remorse dies — do not skip it.
2. (3 min) Tune in real time: "Did anything sound off? Should it say that differently?"
   Apply changes to notes immediately, retest one exchange.
**Do not enable forwarding until the client record shows `terms_acceptance` for the current `TERMS_VERSION`.**
3. (5 min) The contractor sets carrier conditional forwarding for busy/no-answer to the
   assigned number. Codes vary by carrier; confirm the correct codes with the carrier and
   test with a real call. Walk them through it live on the call:
   IMPORTANT: do NOT use the iPhone Settings → Call Forwarding toggle — that is
     UNCONDITIONAL forwarding (every call, even ones they'd answer). The correct method
     is carrier conditional forwarding star codes, which forward ONLY missed calls:

     - T-Mobile / AT&T / most GSM carriers (verified against carrier docs 2026-12):
       * No answer: **61*[their new number]# then Call
       * Busy: **67*[their new number]# then Call
       * Unreachable/off: **62*[their new number]# then Call
       * All three at once (fastest, preferred): **004*[their new number]# then Call
       * Turn OFF later: ##004# then Call
     - Verizon (different system, CDMA legacy — GSM star codes do NOT work):
       * Conditional (no-answer + busy together): *71 [their new number] then Call
       * Turn off: *73 then Call
       * Verizon has no unreachable-only forward; *71 covers what matters.
     - Confirmation for every code: they should hear a confirmation tone or see
       "forwarding enabled" — no tone means it didn't take; retry or call carrier.
     Practice the exact code sequence yourself BEFORE the rehearsal call — you will
     be reading it aloud digit by digit. Confirm which carrier they use at the START
     of the call, not when you're mid-step.
   - Landline/business line: same conditional codes exist at most landline carriers
     but vary — conference-call the carrier with them rather than guessing. This is
     a fine use of 10 minutes; the alternative is a broken install.
   - Google Voice / VOIP shops: forward in the provider dashboard — e.g. Google Voice:
     Settings → Calls → Call forwarding. No star codes.
4. (2 min) Live verification: they call their own business number from a second phone
   (or you call it), don't answer — confirm forward fires, greeting plays, a board lead
   appears, and the owner alert/email arrives.
   THIS IS THE GO/NO-GO MOMENT. Do not end the call without it passing.
5. (2 min) Home-screen the board: open their board link on their phone → Add to Home
   Screen → show them the icon. "That's your app."
6. (1 min) Set expectations: "Voice leads appear on your board and arrive by email.
   We won't text your customers from this line. I personally review your first week of
   conversations and tune anything that's off. You can text me anytime — you will never
   file a ticket."

## PHASE 3 — First week hypercare (the churn-prevention week)

- Day 1 evening: check their first real interactions. If the AI said anything even
  slightly off-brand, tune notes same-night. Text the owner ONE line: "saw your first
  conversations come through — looking good / tweaked X to sound more like you."
  Proactive contact on day 1 is worth more than any feature.
- Day 3: short check-in text: "How's it feeling? Anything sound wrong?" — even if
  everything is fine. Silence reads as indifference; attention reads as premium.
- Day 7: first weekly summary (manual at this stage): number of missed calls caught,
  conversations started, leads qualified, jobs they confirm booked. Ask the one
  question that matters: "Has it caught anything yet that would have been lost?"
  Their answer is either the retention lock or the earliest churn warning there is.
- If ZERO real conversations in week 1: their forwarding is wrong or they get few
  calls. Test-call their line yourself immediately; fix forwarding before anything else.

## PHASE 4 — Steady state (week 2+)

- **The referral machine — systematized, never hoped for.** Contractors talk to each other
  constantly, and a caught-lead story is the most naturally shareable thing in the trade —
  but referrals never happen by accident. The exact moment: **the first time a customer
  confirms the system caught a real job** (usually inside week 1-2). That's the emotional
  peak — send this text the same day:
  > "Love that it caught one for you. Quick ask — who's one other owner you know who's
  > always slammed? I'll set them up on the same terms you got, and you get a free month
  > for the intro. Even just a name and a number."
  Rules: ask ONCE per customer at the moment of maximum proof, never nag. A customer who
  doesn't respond in 3 days gets zero follow-up on it — the ask must never cost goodwill.
  Log every referral in the outreach CSV as its own source; referred owners close at
  multiples of the cold-call rate, so even one per customer halves acquisition cost forever.
  If a referral converts: confirm the free month credit in writing the same day — the
  reward must be instant and visible or the machine stops.
- Weekly summary every Monday (automate later; manual is fine at <10 customers).
- Monthly tune review: read 5 random transcripts per customer, tighten notes.
- Guarantee tracking: day 45 check-in — if no booked job is visible by day 45, escalate
  attention rather than waiting for day 30. The guarantee is a promise we intend to honor;
  the fix is upstream attention that helps the customer book a real job.
- Cancellation-save playbook: any cancel request → same-day personal call from Jacob.
  "What's not working?" — fix the thing within 48h or let them go gracefully.
  Graceful exits become referrals; trapped customers become enemies.

## Billing operations

- Standard: Stripe subscription created at signup.
- Founding: save a card at setup via the 30-day-trial $197/month Stripe link. When the
  first job books, end the trial in Stripe; if there's no job, cancel before day 30.
- Failed payment: retry logic in Stripe + personal text at day 3, not a dunning robot.

## Cancellation (hopefully never, but it's part of the manual)

- Same-day: pause the subscription in Stripe, forward their number gracefully,
  export their data (tools/backup.py) and offer it to them.
- Suspend the Twilio subaccount to pause service reversibly; the number is kept.
- Closing the subaccount is manual and irreversible and releases the number. Transfer the
  number to the main account first if it should be kept.
- Ask the exit question and log the answer in the outreach CSV — every churn reason
  is product gold.
- Remove their client record only after 30 days (regret window).

---

## The master per-customer template (copy for each new customer)

```
CUSTOMER: _______________  SLUG: _______________  CLOSE DATE: _______
TERMS: standard / founding-deferred (#_ of 3)
Owner cell: _______________  Email: _______________
Their number (provisioned): _______________  Board link delivered: Y/N
Emergencies defined as: _____________________________________________
Never-say rules: ____________________________________________________
Service area: _______________________________________________________
Free estimates? ____  Always-mention: _______________________________
[ ] provisioned  [ ] verified/A2P submitted  [ ] machine-tested
[ ] rehearsal call done  [ ] forwarding verified live  [ ] board on home screen
[ ] day-1 text sent  [ ] day-3 check-in  [ ] day-7 summary  [ ] first booked job
NOTES/TUNING LOG:
```

Print or copy this block per customer into the outreach CSV workbook. When every box
is checked without a single improvised decision, the process is working.
