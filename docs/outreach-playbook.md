# Direct Outreach Playbook — Louisiana plumbing/HVAC

Written for the finished product. Last checked against the build plan: 2026-12-17.
Before each calling day, check the **Ships** column: a claim whose feature hasn't shipped yet
must be skipped on the call (use the fallback line instead). Never promise something that
isn't live yet as if it were.

## What we sell

| Claim | Ships | Fallback line until it ships |
|---|---|---|
| An AI receptionist answers calls the shop can't pick up, as the shop's business | Live | — |
| It talks like a person, gets name, callback number, address and the job | Live | — |
| Real emergencies (flooding, burst pipe, sewage backup) try to connect the caller to the owner live | Live | — |
| Every lead lands on a private lead board, plus an email to the owner | Live | — |
| The shop keeps its own number — unanswered calls forward to their Trade Toolsmith line, live the same day | Subaccount build (deploy pending) | "We set your line up during onboarding" |
| The owner gets a **text** with the lead the moment the call ends | After the alert number is registered (LLC → EIN → carrier approval) | "It emails you the lead and puts it on your lead board right away" |
| It **books the job right into Jobber or Housecall Pro** | After launch readiness (scheduler integrations). Housecall Pro needs the shop on its MAX plan until we sign Housecall Pro's partner agreement | "It gets the details and you call them back" |
| No Jobber or Housecall Pro? Every lead goes on their lead board and they book it | Live (lead board) | — |
| ServiceTitan booking | **Don't claim.** Needs ServiceTitan App Marketplace certification | ServiceTitan shops get the lead board + alert |
| Flat $297/month, $1,000 setup, no contract; nothing due until it books your first real job; setup fee refunded if no job in 60 days | Live (website terms) | — |
| It texts the customer back | **Never** — customer lines are voice-only by design | Don't say it |

Never quote statistics we can't source ("most shops lose 5–15 calls a week", "80% won't leave a
voicemail"). Ask the prospect for *their* numbers instead — their numbers convert better anyway.

## The asset: docs/outreach-louisiana-hvac-plumbing.csv

897 active licensed HVAC/plumbing/mechanical contractors from the Louisiana licensing board
roster, ranked Monroe/Ouachita first, then north LA, Alexandria, Shreveport, Lafayette, Lake
Charles, Baton Rouge. 480 include the licensed business phone. Work it from the pipeline page.

## The pitch is the demo, not persuasion

Every contact drives to one action: **call (318) 515-8267 and talk to it like a customer.**
It answers as "Acadiana Plumbing & HVAC" from any phone number. The demo sells; you close.

## Rules

- **Call only through pipeline click-to-call** — it shows the outreach line (318) 768-8330, never
  Jacob's cell. Callbacks to that line ring Jacob's cell and land on the combined board.
- **The outreach line cannot send texts** (carrier-blocked, turned off). Never promise "I'll text you
  the number." Give the demo number out loud and have them save it while you're on the line.
- **Compliance:** these are business phone numbers from the licensing roster, but some are cell
  phones. Call business hours only (8 AM–8 PM their time), say who you are up front, and honor
  "don't call me" immediately: mark the prospect **Lost** with a "do not call" note.
- **Volume:** 20–25 dials a day max. Five real conversations beat fifty rushed ones.
- **Goal of call 1 is never the sale.** It's getting them to call the demo.

## Cold call script v3

Principles: use their name, ask permission, get them talking within 10 seconds, never more
than two sentences before they speak again, and let the demo make the claim.

> **You:** "Hey, is this [first name], with [Business Name]?"
>
> **You:** "[Name], this is Jacob Levy — I'm local, in Monroe. I'll be straight with you, this is a
> cold call. Give me 30 seconds, and if it's not for you, hang up on me. Fair?"

> **You:** "When you're on a job and the phone rings, what happens to that call right now?"
>
> *(Let them answer. Voicemail / wife / call back later / "I always answer".)*

> **You (if voicemail / call back later):** "And when you call them back, how often have they
> already gotten somebody else?"
>
> *(Let them answer. Their answer is the pain — don't supply a statistic.)*

> **You:** "That's what I built this for. When you can't pick up, an AI receptionist answers as
> [Business Name], gets their name, address and what's wrong, books it on your calendar, and texts
> you the lead — so they're not calling the next shop. I don't want you to take my word for it.
> Got a pen? Call this number like you're a customer: 318-515-8267."

If they're willing — this is the moment:
> "Call it right now, I'll hang on. Tell it something real, like 'my water heater's leaking'."
> *(If they can't call from that phone, give the number twice and ask them to save it as "AI
> receptionist demo".)*

Stay quiet while they try it. When they come back:
> "What'd you think? ... It said Acadiana Plumbing — for you it says [Business Name], and you
> keep your number. Unanswered calls just forward to it. You use Jobber or Housecall
> Pro? ... It books right into that. If not, every lead lands on your lead board."

The close:
> "It's 297 a month flat and a thousand to set up, no contract. You don't pay anything until it
> books you a real job, and if it doesn't book one in 60 days the setup fee comes back. Want me to
> set yours up? It takes about 15 minutes of your time."

The line that keeps working after you hang up:
> "Call it tonight at 10. It answers. That's the whole point."

**Referral ask — on every yes and every warm no:**
> "Who else do you know who's always slammed? Another shop owner, a buddy in the trade? I'd rather
> meet people through you than through cold calls."

## Objection handling v3

- **"How much?"** → Answer immediately: "297 a month flat, a thousand setup, no contract — and
  nothing's due until it books you a real job. Call the demo first, then decide if it's even worth
  talking about."
- **"I don't miss calls."** → "Then you're ahead of most. Quick test: tomorrow mid-job, have
  somebody call your line and see what happens. If it's covered, you don't need me. The demo
  number's yours either way."
- **"Too busy."** → "That's exactly who this is for. Save 318-515-8267, call it tonight when it
  slows down. If it's not impressive, forget I called."
- **"How'd you get my number?"** → "The Louisiana licensing board list — it's public. I'm local,
  it's just me, no call center." If they want off the list: "Done, you won't hear from me again."
  Mark Lost + do not call.
- **"Not interested."** → "No problem. If a week ever gets away from you, the demo's 318-515-8267.
  Good luck out there."
- **"I hate those AI robot things."** → "So do I when they're dumb. Don't believe me — call it,
  talk to it sloppy like a real customer. If it doesn't impress you, I'm gone."
- **"Does it book the job?"** → "Yes — right into Jobber or Housecall Pro. Don't use either? It
  goes on your lead board and texts you, and you book the time."
- **"I use ServiceTitan."** → "Then it puts every lead on your lead board and texts you, and your
  team books it in ServiceTitan. Direct ServiceTitan booking isn't available yet."
- **"I use Jobber / Housecall Pro."** → "Perfect, keep it. Jobber organizes jobs
  you've already won. This answers the call you'd have missed and puts the job straight into
  Jobber for you."
- **"What if it books something I can't do?"** → "It books from your open slots and texts you every
  job the moment it's booked. You can call the customer back and change it anytime."
- **"My office girl answers."** → "Then 9 to 5 is covered. This is for after-hours, weekends, and
  when she's already on the other line. Call the demo tonight — that's the shift it works."
- **"I pay an answering service."** → See the displacement pitch below.

## The displacement pitch — shops already paying for an answering service

A shop paying an answering service already believes missed calls cost money. Don't trash the
vendor, ask questions:
> "What does the service do with the call — take a message, or get the job details? ... And how
> are you charged — per call, per minute, or flat? ... This gets the name, address and the job,
> books it on your calendar, texts you right away, and it's 297 flat whether it's a slow month or
> a slammed one. Call the demo and compare it to what your service does."

Don't quote competitor prices — ask what *they* pay.

## Gatekeeper (office manager / spouse answers)

> "Maybe you can help me. I'm Jacob, local in Monroe. I built something that answers [Business
> Name]'s calls when nobody can get to the phone. It's not a pitch — it's a demo [owner] can try
> himself in 30 seconds. Can I give you the number to pass along? 318-515-8267. Fair enough if not."

## Voicemail (15 seconds)

Most owners won't call back a voicemail — the goal is to make them curious enough to call the demo:
> "Hey [name], Jacob in Monroe. Thirty-second thing you can try instead of listening to me: call
> 318-515-8267 like you're a customer. That's what your callers would get when you can't pick up.
> Again, 318-515-8267. Thanks."

No follow-up texts — the outreach line can't send them. Follow up by calling.

## Follow-up (call, not text)

- **Day 2–3, they tried the demo:** "What'd you think? If that had been answering your line last
  month, how many calls would it have caught? I can set yours up this week."
- **Day 5–7, no answer (last touch):** short voicemail with the demo number again. Then stop.
  Never more than 3 touches.

## Daily rhythm (30 minutes)

- Dial 8–9 AM or 4–6 PM (owners answer between jobs).
- Log every outcome in the pipeline (Called / Demoed / Follow-up / Won / Lost + note).
- Check the combined board for Outreach callbacks and Demo calls — a demo call from a prospect's
  number is your warmest follow-up.

## Facebook groups (parallel, slow burn)

Join as Jacob-the-founder in plumbing/HVAC owner groups. Never pitch. Answer questions about
missed calls and after-hours leads honestly for 2–4 weeks. When someone asks "what do you use",
that's the opening.

## Measure, don't guess

We have no conversion data yet. Track these in the pipeline from day 1 and revise this script
after every 20 owner conversations:

- dials → owner reached
- owner reached → called the demo
- called the demo → serious conversation
- serious conversation → signed

Change one line at a time (the opener, the pain question, or the close) so you know what moved
the number.
