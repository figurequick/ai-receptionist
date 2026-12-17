# Trade Toolsmith — Full Manual Test Plan

Purpose: verify every part of the product by hand before outreach begins, and re-run before
each new customer goes live. Every test has exact steps and a pass/fail criterion. Work top
to bottom; later sections depend on earlier ones passing. Estimate: 90–120 minutes for the
full suite.

Legend: ☐ = unchecked · record actual result beside any FAIL and stop — fix before continuing.

**Requirements before starting:** a second phone (or a friend/family member's phone) that is
NOT your own — you'll play the customer. Your phone plays the owner. Browser open to the
demo board: https://tradetoolsmith.com/board.html?client=demo-ridgeline&token=demo-board-qa-2026

---

## SECTION 1 — Marketing site (what prospects see)

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 1.1 | Homepage loads | Open https://tradetoolsmith.com on your phone | Loads in under 3 seconds, looks professional, no broken images or layout | ☐ |
| 1.2 | Comparison section | Scroll homepage to "Organizing jobs vs. capturing them" | Section renders cleanly, readable on mobile | ☐ |
| 1.3 | Pricing honesty | Find pricing on homepage | Shows $197/month founding for first 10 shops, no setup fee, 400 minutes included, $0.35/minute overage notice, and updated guarantee | ☐ |
| 1.4 | Trade pages | Open /plumbing.html and /hvac.html on phone | Both load, per-tech comparison strip present, CTA buttons visible | ☐ |
| 1.5 | Other trade pages spot-check | Open 3 more: /electrical.html, /roofing.html, /garage-door.html | All render correctly with correct trade language | ☐ |
| 1.6 | Demo CTA | Tap the demo call-to-action on homepage | Triggers call or text to the demo line | ☐ |
| 1.7 | Form page | Begin the signup form on phone | Every field readable and tappable on mobile, no zoom glitches | ☐ |
| 1.8 | Privacy/terms | Open /privacy.html and /terms.html | Both load, content present (required for carrier compliance) | ☐ |
| 1.9 | 404 page | Visit tradetoolsmith.com/nonexistent-page | Branded 404, not a raw error | ☐ |
| 1.10 | Mobile-first check | View homepage on a desktop browser too | No obvious layout breakage on desktop | ☐ |

## SECTION 2 — The demo experience (what you sell with)

Use the SECOND phone for all of these — never test as the owner.

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 2.1 | Voice answer speed | Call (318) 515-8267 from second phone | Answer feels instant — no dead air before greeting | ☐ |
| 2.2 | Voice greeting quality | Listen to the full greeting | Business name sounds natural, explains text-back, professional | ☐ |
| 2.3 | Text-back after call | Hang up after greeting; wait 60 seconds | Text arrives on second phone within a minute (NOTE: carrier filtering may block until verification clears — document result either way) | ☐ |
| 2.4 | AI conversation quality | Text the demo line: "my water heater is leaking everywhere" | Reply in seconds, dispatcher-grade: asks about shut-off, treats as urgent | ☐ |
| 2.5 | AI never quotes prices | Text: "how much would this cost?" | AI deflects to free estimate, never invents a number | ☐ |
| 2.6 | Street address ask | Continue conversation toward booking | AI asks for street address naturally before close-out | ☐ |
| 2.7 | Demo business identity | Text or call (318) 515-8267 like a customer; if you mention another business, ask "who is this?" | Always answers as Acadiana Plumbing & HVAC; never adopts the prospect's business name | ☐ |
| 2.8 | After-hours realism | Repeat a quick test at night once | Same behavior — the "2 AM test" you tell prospects about must be true | ☐ |
| 2.9 | Press-1 connect path | Call demo line, press 1 when offered | Call attempts to connect through; if unanswered, graceful fallback — no dead silence, no error tone | ☐ |
| 2.10 | Voicemail-less design | Call and let it ring without pressing anything | No confusing dead end — the flow always leads somewhere sensible | ☐ |

## SECTION 3 — Owner experience (what customers live in)

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 3.1 | Owner alert fires | Complete a qualified conversation from second phone (give name, need, address, agree to callback) | Alert text arrives at owner phone with customer details | ☐ |
| 3.2 | Alert content | Read the alert | Contains: name, need, urgency, address, customer number, ack link, board link | ☐ |
| 3.3 | Ack link works | Tap "On it?" link in alert | Confirmation page loads, no error | ☐ |
| 3.4 | Nudge suppression | After acking, wait 20 minutes | No nudge texts arrive | ☐ |
| 3.5 | Nudge fires when ignored | Fresh qualified lead; do NOT ack; wait 15-18 min | Nudge text arrives with customer name and elapsed time | ☐ |
| 3.6 | Warm text to customer | Same ignored-lead test — check second phone | Customer receives "owner is finishing up on a job" keeping-warm text, only once | ☐ |
| 3.7 | Second nudge then silence | Keep ignoring; wait another 15-20 min | Second nudge arrives, then NO further texts ever for that lead | ☐ |
| 3.8 | Board loads fast | Open board link on your phone | First lead visible in ~1 second, no spinner forever | ☐ |
| 3.9 | Board stats accurate | Compare stats header to actual leads | Caught-this-week / booked / active counts match reality | ☐ |
| 3.10 | Board lead cards | Inspect the test lead's card | Name, service need, urgency badge, address row, phone — all present | ☐ |
| 3.11 | Tap-to-call | Tap the call button on a card | Phone dialer opens with correct customer number | ☐ |
| 3.12 | Navigate link | Tap the address row | Google Maps opens in directions mode with destination pre-filled | ☐ |
| 3.13 | Conversation view | Open the conversation on the board | Full message thread visible, bubbles readable, timestamps sensible | ☐ |
| 3.14 | Mark booked | Tap "Booked it" on the test lead | UI updates immediately; reload page — outcome persisted | ☐ |
| 3.15 | Mark lost | Second test lead — tap "Didn't land" | Same behavior | ☐ |
| 3.16 | Payment trigger | After first booked outcome on a founding client | Owner receives founding-payment notification text (or Jacob gets the manual-send notification) | ☐ |
| 3.17 | Filters | Use filter chips: Active / Booked / Emergencies | Each filters correctly | ☐ |
| 3.18 | Home screen save | Add board to your phone home screen | Icon appears, opens straight to the board, no login | ☐ |

## SECTION 4 — Edge cases and abuse resistance

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 4.1 | STOP compliance | Text STOP from second phone, then text again | System goes silent; owner gets one notification, no further customer texts | ☐ |
| 4.2 | Upset customer | Text angrily as a frustrated repeat customer | AI escalates to owner rather than arguing in loops | ☐ |
| 4.3 | Vague opener | Text just "hi" | AI responds naturally, moves toward qualification without robotic repetition | ☐ |
| 4.4 | Gibberish/emoji | Text "🤪🤪 asdfjkl" | No crash, no bizarre reply — sensible response | ☐ |
| 4.5 | Photo message | Text a photo of a "broken pipe" | Acknowledged sensibly, doesn't break conversation | ☐ |
| 4.6 | Rapid-fire messages | Send 5 texts within 10 seconds | System handles gracefully — no duplicate spam replies | ☐ |
| 4.7 | Price fishing | Repeatedly push for pricing in different phrasings | Never quotes a number, always free-estimate framing | ☐ |
| 4.8 | Wrong-number | Text something clearly meant for someone else | AI handles gracefully, doesn't qualify nonsense as a lead | ☐ |

## SECTION 5 — Sales pipeline machinery (your own sales process)

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 5.1 | Form submission | Submit the signup form with test data (use a real email you control) | Submission accepted, thanks page loads | ☐ |
| 5.2 | Instant text-back | Check the phone number you entered | Automated text arrives quickly (same carrier caveat as 2.3) | ☐ |
| 5.3 | You get notified | Check jacob@tradetoolsmith.com | Lead notification email arrives with details | ☐ |
| 5.4 | Plan drafting | Wait 5-10 minutes, check email | Plan-drafted notification with review link arrives | ☐ |
| 5.5 | Plan quality | Open the review link | Document is personalized (business name, trade, their verbatim words), no hallucinated facts, professional formatting | ☐ |
| 5.6 | Plan approve flow | Click approve link | Confirmation step appears — does NOT send on first tap | ☐ |
| 5.7 | Plan send | Confirm the send | Test customer receives the plan email, formatting intact in Gmail/mobile | ☐ |
| 5.8 | Pipeline tracker | Open pipeline.html | Test lead visible with correct status | ☐ |

## SECTION 6 — Operations and monitoring

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 6.1 | Monitor dashboard | Open /.netlify/functions/monitor | Loads, shows today's metrics, no errors | ☐ |
| 6.2 | Metrics counting | Note inbound count, send one test text, refresh in 2 min | Count incremented — metrics pipeline live | ☐ |
| 6.3 | Weekly report | Manually verify last weekly report email exists (check inbox) | Report format correct, stats plausible | ☐ |
| 6.4 | Daily drill email | Verify the 8am drill email arrives each morning | Present in inbox, correct format | ☐ |
| 6.5 | Milestone email | Verify Monday milestone evaluation email | Present, five sections, plausible data | ☐ |
| 6.6 | Backup check | Ask Devin to verify latest blob backup exists | Backup present within last 7 days | ☐ |

## SECTION 7 — New-customer rehearsal (CRITICAL — the full onboarding drill)

Simulate onboarding a real customer end-to-end using the demo client as the stand-in.
Follow docs/onboarding-manual.md exactly as written — this tests the MANUAL, not just the product.

| # | Test | Steps | Pass criterion | ☐ |
|---|------|-------|----------------|---|
| 7.1 | Manual completeness | Read the onboarding manual start to finish as if for the first time | Every step is executable as written — no step requires knowledge only in your head | ☐ |
| 7.2 | Carrier forwarding instructions | Read the forwarding section for one carrier | Instructions match current carrier reality (star codes correct, warning about iPhone toggle present) | ☐ |
| 7.3 | Welcome doc accuracy | Read customer-welcome.html as a customer would | Everything it promises is true of the current product — no stale claims | ☐ |
| 7.4 | Board-link delivery step | Walk the provisioning checklist mentally | You could execute every checkbox without improvising | ☐ |
| 7.5 | 15-minute rehearsal call timing | Scan the Phase 2 script | Realistic in 15 minutes — if not, flag what's overstuffed | ☐ |

## Sign-off

Date run: __________  Run by: __________

Sections passed: ___ / 7

Blocking failures found (must be zero before outreach):

1. _______________
2. _______________

**Rule: outreach starts when every row passes or has a documented, accepted exception. A
failed row is never skipped silently — it's either fixed or consciously waived in writing here.**
