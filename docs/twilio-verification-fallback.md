# Toll-free verification contingency — decided in advance, never improvised

Submitted: demo line +1 (855) 679-5203 (verification HH0c55b3a9d5a75b9619070b46d0736f8d).
Until Twilio approves it, outbound texts from that number are filtered/blocked by carriers.
First submissions for small businesses get rejected a meaningful share of the time — that
is normal, not a crisis. This document is the pre-decided response so a rejection costs
one day, not a demoralizing week.

## If rejected — do these in order, same day

1. **Read the rejection reason** (`rejection_reasons` in the verification object). Most
   rejections are fixable paperwork: vague business description, missing opt-in language,
   or use-case mismatch. Fix the exact cited field and resubmit — resubmissions with the
   cited issue fixed have high approval rates.
2. **In parallel, pivot the demo and customer lines to local 10DLC numbers.** Toll-free is
   a preference, not a requirement. Local numbers with A2P 10DLC registration are often
   approved FASTER than toll-free verification, and a local area code arguably fits the
   trades better (a plumber's system texting from a local number reads as the shop itself,
   not a corporation).
   - Register an A2P Brand + Campaign for Trade Toolsmith (sole prop brand if no EIN —
     needs the Secondary Customer Profile that was the blocker before; use the business
     info already assembled for the toll-free submissions).
   - Buy one local number per line (demo + tt-sales + per-customer). Cost: ~$1.15/mo each
     plus small campaign fees — immaterial.
   - Point the existing webhooks at the new numbers (same config flow as before, minutes).
   - Update the demo number in the playbook, site, voicemail scripts, and tt-sales brain
     notes — the demo number is in enough places that this is a deliberate sweep, not a
     memory exercise. Grep the repo for the old number.
3. **Timeline expectation-setting**: tell Jacob the same day. The rule is: outreach starts
   when delivery is proven, not before — this fallback IS the fast path, not a delay.

## If approved

Nothing to do — the original plan proceeds. Keep this document anyway: future per-customer
numbers may hit their own verification friction, and the same decision tree applies.

## Standing rule for customer numbers

Per the onboarding manual: submit verification/registration the SAME HOUR a number is
bought, every time. Verification lead time is the only long pole in provisioning, and it
must never sit in a queue waiting for someone to remember it exists.
