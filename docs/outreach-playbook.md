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
| First 10 shops pay $197/month, locked in as long as they stay; standard price after that is $297/month. No setup fee, no contract, cancel anytime. 400 call minutes included; extra minutes are $0.35 each, and we tell them before any overage is billed. Nothing is charged until the first real job; no job within 60 days means nothing is owed. | Live (website terms) | — |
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

## Cold call script v4 (short version — printable: docs/outreach-call-sheet.html)

Built from published cold-call research, not guesses (sources at the bottom of this section):
own the cold call with a permission opener, say the reason for the call, pitch the *problem*
in their words, give a one-sentence solution, then an interest question, then let the demo do
the selling. Never more than two sentences before they talk again.

1. **Opener:** "Hey [Name], Jacob Levy, local in Monroe, with Trade Toolsmith. This is a cold
   call — want to hang up, or give me 30 seconds and then decide?"
2. **Reason + problem:** "Reason I'm calling: you're on a job, the phone rings, it goes to
   voicemail — and they call the next shop. Does that happen to you?" *(Stop. Let them talk.)*
3. **One-sentence solution:** "I built an AI receptionist that answers those calls as
   [Business], gets the job details, puts the lead on your board and emails it to you right
   away." *(Don't promise Jobber/Housecall Pro booking or owner text alerts yet — see the Ships
   table.)*
4. **Demo (merged into the call):** "Don't take my word for it. Hang on — I'll patch it in right
   now. Talk to it like a customer with a real job." *(Add Call → 318-515-8267 → Merge, then go
   quiet. The demo sees Jacob's cell as the caller, so the lead and alert come to Jacob. Use a
   routine job, not an emergency, because an emergency tries to ring Jacob's cell, which is busy
   on the call. Can't merge? "I'll hang up. Call it, I'll call you back in 5." Check the board for
   their demo call before calling back.)*
5. **Bridge:** "What'd you think? ... For you it answers as [Business], and you keep your number."
6. **Close:** "197 a month for the first ten shops, locked in. No setup fee, no contract, cancel anytime. You
   pay nothing until it books you a real job — no job in 60 days, you owe nothing. Want me to set
   yours up? Takes 15 minutes."
7. **Referral (every yes and every friendly no):** "Who else do you know that's always slammed?"

## Objections v4 — one line, then back to the demo

- **"How much?"** → "197 flat for founding shops, 400 minutes included. Extra minutes are 35 cents each, and we tell you before billing. Nothing due till it books you a job. Call the demo first."
- **"I don't miss calls."** → "Then you're ahead. Save the number — call it tonight at 10 and see what your customers could get."
- **"Too busy."** → "That's who it's for. Save 318-515-8267, call it tonight."
- **"I hate AI robots."** → "Me too, when they're dumb. Call it, talk sloppy. Not impressed, I'm gone."
- **"Does it book the job?"** → "Not yet. It gets the job, the address, how urgent it is and the best time to call back, puts it on your lead board and emails you, so you book it with one call."
- **"I use ServiceTitan."** → "It puts every lead on your board and emails you; your team books it in ServiceTitan." (No direct ServiceTitan booking until certification.)
- **"I have an answering service."** → "Do they take a message, or book the job? What do you pay? This is $197 for founding shops, with 400 minutes included. Compare it to the demo." (Don't quote competitor prices.)
- **"How'd you get my number?"** → "Louisiana licensing board list — it's public. I'm local, it's just me. Want off it? Done." Mark Lost + do not call.

## Gatekeeper (office manager / spouse)

> "I'm Jacob with Trade Toolsmith. It's a 30-second demo [owner] can try himself — can I give
> you the number? 318-515-8267."

## Voicemail — only on the last try

> "[Name], Jacob Levy, Trade Toolsmith. Instead of listening to me, call 318-515-8267 like a
> customer — that's what your callers get when you can't pick up. 318-515-8267."

No follow-up texts — the outreach line can't send them.

## Research behind v4

These are averages across other sellers and markets, not predictions for this script. Track our
own numbers (below).

- Permission-based opener: 11.18% got past the opener; "Did I catch you at a bad time?": 2.15%
  (Gong Labs × 30MPC, 300M+ calls). "Heard the name tossed around" scored 11.24% but needs real
  peer customers — don't use it until we have them.
  https://www.gong.io/blog/the-best-and-worst-cold-call-openers-backed-by-data-from-300m-calls
- Stating the reason for the call: 2.1× success rate; full name + company up front
  (Gong, 90,380 cold calls). https://www.gong.io/blog/cold-calling-tips
- Problem language 16% vs buzzwords 5.5%; pitch = triggering problem → one-sentence solution →
  interest-based question (30MPC). https://tactics.30mpc.com/the-perfect-cold-call-pitch-formula-book-1-in-4-connects
- Voicemails lower future connect rates (5.17% vs 7.18%), so leave one only on the last touch
  (Gong Labs).
  https://www.gong.io/blog/should-you-leave-voicemails-when-cold-calling-heres-what-the-data-says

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
