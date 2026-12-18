# Trade Toolsmith repositioning — "Never lose another lead"

## The offer

**What the client buys:** a lead-response system for their business that makes sure no inbound lead ever waits.

1. **Missed-call text-back.** Any call their business doesn't answer gets a text within 30 seconds: friendly, branded, qualifies the job and books it or hands it to the owner warm.
2. **Instant web-form response.** Every website/form lead gets an immediate personal-feeling reply (text/email) and the owner gets a hot-lead alert.
3. **Instant quote calculator** on their website (the existing Trade Toolsmith product) — captures the lead at the moment of highest intent.
4. **A simple lead board:** every lead, its status, and the conversation in one place on their phone.

**The pitch sentence:** "You lose jobs every week to whoever answers first. We install a system that answers every lead in under a minute — and you only keep paying if it books you work."

## Pricing (founding)

| | |
|---|---|
| Founding monthly | $197/month for the first 10 shops, locked in as long as they stay |
| Standard monthly | $297/month after the founding 10 |
| Setup | $0 |
| Included calls | 400 call minutes per month; extra minutes are $0.35 each, with notice before any overage is billed |
| Guarantee | Nothing is charged until the first real job is booked; no job within 30 days of going live means nothing is owed |
| Contract | No contract, cancel anytime |

Guarantee rationale: outcome-based and verifiable on the lead board.

## Per-client operating cost (our margin)

| Item | Cost/client/mo |
|---|---|
| Twilio toll-free number | ~$2 |
| SMS volume (~600 msgs in+out) | ~$8 |
| AI qualification (Claude/GPT API) | ~$3 |
| Hosting/infra share | ~$2 |
| **Total** | **~$15/month baseline before included call-minute costs** |

SMS compliance: toll-free verification (free, no A2P campaign fees) for low volume; upgrade to 10DLC local numbers ($4.50 brand + $15 campaign vetting one-time) if volume grows, with any added costs agreed in advance.

## How calls get captured per client (technical)

- Client sets conditional call forwarding on their business line (no-answer/busy → our Twilio number). Supported on all US carriers, 5-minute setup, no number porting.
- Alternative for clients who won't touch their line: a tracking number that forwards to their phone first and falls through to the system on no-answer.
- Web forms: we host the instant-quote calculator + intake form; submissions hit our webhook directly.

## The delivery flow

1. Missed call or form lead → webhook fires.
2. Within ~10 seconds: personalized text to the lead ("Sorry we missed you — this is [Business]. What can we help with?") + alert to owner.
3. AI qualifies: job type, urgency, address, photos if offered. Tone matched to the business (proven to matter — generic AI tone converts ~30% worse).
4. Hot leads → instant transfer offer to owner's cell. Bookable jobs → calendar link (their Calendly/Google) or owner callback slot.
5. Everything logged on the lead board; weekly summary email of leads captured/recovered (proof of ROI, reduces churn).

## Sales assets needed

- Live demo on tradetoolsmith.com: visitor texts a number, experiences the system as a customer would.
- One-page ROI one-pager: "what a missed call costs" math per trade.
- The $40K/month and $84K/quarter verified case numbers (cited) in sales copy.

## What stays from current Trade Toolsmith

- Domain, site infra, pixel, GA, consent, lead capture, booking calendar, Stripe account
- The instant-quote calculator becomes a component of the package rather than the product
- Founder positioning (Jacob, direct phone) — trust asset for local business owners

## Stripe (live)

- Product: prod_VmkVzXzZYhSyZ2 "Trade Toolsmith Lead Response System"
- Founding monthly price ($197): `price_1UngyXD5K7qkLdipP66oxgHy`
- Founding payment link: https://buy.stripe.com/00w28q4fI8KqctwfkWg3604
- Retired-on-deploy IDs (leave untouched in Stripe until Jacob approves deployment): old monthly price `price_1UlB0wD5K7qkLdipDhRa59sB`, old setup price `price_1UlB0wD5K7qkLdipYhRiL39B`, and old payment link `plink_1UlB12D5K7qkLdipMUOYprqd`
