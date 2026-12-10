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
| Setup | $1,000 one-time (founding; standard $1,500–2,500 later) |
| Monthly | $297/month (standard $397–497 later) |
| Guarantee | If the system doesn't recover or book at least one job you would have lost in the first 60 days, the setup fee is refunded |

Guarantee rationale: outcome-based, verifiable (lead board shows recovered leads), replaces the weaker "2 hours a week" guarantee for this offer.

## Per-client operating cost (our margin)

| Item | Cost/client/mo |
|---|---|
| Twilio toll-free number | ~$2 |
| SMS volume (~600 msgs in+out) | ~$8 |
| AI qualification (Claude/GPT API) | ~$3 |
| Hosting/infra share | ~$2 |
| **Total** | **~$15/month → 95% gross margin at $297** |

SMS compliance: toll-free verification (free, no A2P campaign fees) for low volume; upgrade to 10DLC local numbers ($4.50 brand + $15 campaign vetting one-time, client pays in setup) if volume grows.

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
- Monthly $297: price_1UlB0wD5K7qkLdipDhRa59sB
- Setup $1,000: price_1UlB0wD5K7qkLdipYhRiL39B
- Payment link (setup + subscription in one checkout): https://buy.stripe.com/14A4gydQi6Ci79cb4Gg3603
