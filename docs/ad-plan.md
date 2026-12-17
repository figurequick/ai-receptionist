# Trade Toolsmith: launch ad plan (no Google Ads)

Goal of the first 3 weeks: prove that contractors will **pay**, not just fill in a form.

## 1. Do these first (before spending $1)

| Step | Why | Cost |
|---|---|---|
| Buy `tradetoolsmith.com` and connect it to the Netlify site | Meta only lets you verify a domain you own; without it, Lead tracking and optimization are limited. A netlify.app address also looks less trustworthy in ads. | about $11/yr |
| Remove `X-Robots-Tag: noindex` from `site/_headers` | The preview is hidden from Google until the real domain is live. | free |
| Get a business email (for example hello@tradetoolsmith.com) | Leads reply to it; Meta and Reddit accounts should use it. | $0–6/mo |
| Create a Meta Business portfolio + ad account + Pixel, verify the domain | Paste the Pixel ID into `CFG.metaPixel` in `site/assets/app.js`. The "Lead" event already fires on every successful form. | free |
| Create a Reddit Ads account + pixel | Paste into `CFG.redditPixel`. | free |
| Decide on a paid step (see section 5) | A free form proves curiosity, not demand. | — |

## 2. Channels, in order

| Channel | Verification | Fit | Budget (3 weeks) |
|---|---|---|---|
| **Meta (Facebook + Instagram)** | Personal Facebook account with 2FA, a Business portfolio and a card. Business verification is only requested for some features or if Meta flags the account. | Best. Most US contractors use Facebook daily; targeting by interests (roofing, HVAC, contractor, small business owner) and job title "owner". | $20/day = **$420** |
| **Reddit Ads** | Email + card. No business documents for standard self-serve. | Good for problem-aware owners in r/Contractor, r/Roofing, r/HVAC, r/Plumbing, r/electricians, r/smallbusiness, r/sweatystartup. | $10/day x 14 = **$140** |
| **Nextdoor Ads** | Business page + card. | Only if you want local customers first (ZIP-code targeting). Good for "trusted local" angle. | optional $100 |
| **Microsoft Advertising (Bing)** | Advertiser identity verification is also required. | Search intent ("contractor quote software"), small volume. Apply now in parallel; use only if approved. | $0 until approved |
| **LinkedIn** | Easy | Too expensive for this audience (often $8–15 per click). | skip |

Total paid test: **about $560–660**.

## 3. Free channels (run in parallel, they often beat ads for this offer)

1. **Founder outreach to 50 local contractors.** Mystery-shop their quote request form first; if nobody replies in 24 hours, open with that.
2. **Contractor Facebook groups and trade subreddits.** Post helpful content ("the spreadsheet I'd replace first"), never spam; follow each group's promo rules.
3. **Supply-house counters and trade associations** (local Home Builders Association, ABC Supply, Ferguson). Leave a one-page flyer with a QR code to the form.
4. **Build 3 free sample tools** (roofing estimate, fence estimate, lawn-care quote) and post them as demos. Each is a reason to talk.

## 4. Meta campaign setup

- Objective: **Leads**, optimized for the website "Lead" event (switch from "Traffic" to "Leads" after the first 10–15 conversions if delivery is slow).
- Location: United States (or your state first if you want local proof). Age 25–64.
- Audience A: interests Roofing, HVAC, Plumbing, Electrician, General contractor, Landscaping + "Small business owners".
- Audience B: Advantage+ broad audience (let Meta find it), same creative.
- Placements: Facebook + Instagram feeds and Reels only.
- 3 ads per ad set, 1 ad set per audience. Don't edit for 4 days.
- Links must use UTMs, for example:
  `https://tradetoolsmith.com/?utm_source=meta&utm_medium=paid_social&utm_campaign=launch&utm_content=speed_to_lead`

### Creative (3 angles)

**A. Speed to lead**
> 40% of home-service companies take 5+ days to answer a quote request. The other 60% get the job.
> We build a custom instant-quote calculator for your website. Customers get a price range in 60 seconds, you get a text with the lead. $29/month, built in about 7 days.
> Button: Get my free tool plan

**B. Late-night quoting**
> Still writing estimates at the kitchen table at 10 PM?
> Tell us how you price a job. We'll turn it into a tool your customers (or your crew) can use in seconds. Free written plan first, $29/month if you like it.

**C. Spreadsheet**
> Your whole business runs on one spreadsheet only you understand.
> We turn it into a simple app your crew can use on their phone. No 6-month software rollout. No $20,000 agency quote.

Visuals: a phone showing the roofing calculator mockup from the landing page; a 15-second screen recording of a quote being calculated; a photo of a contractor at a truck with a phone.

### Reddit

- Ad format: promoted post, conversation-style, first person ("I build small custom tools for trades. What job eats your week?").
- Target communities above + interest "Business & Finance". $10/day, CPC bidding.

## 5. Proving willingness to pay

Add one of these before or during week 1 (needs a Stripe account for the new business):

- **Reserve a founding spot: $29 today, applied to your first month, full refund if we can't build it.** Best signal.
- Or: after sending the free plan, ask for the first month to start the build. Count only paid starts.

## 6. Measurement and rules (decide before spending)

| Metric | Target | Kill / change if |
|---|---|---|
| Cost per lead (form) | under $40 | over $80 after $200 spent on a channel |
| Leads choosing "Start right away" or "Probably start" | 30%+ | under 15% |
| Lead score (form adds it automatically, 0–100) | median 50+ | median under 30 |
| Calls booked from leads | 30%+ | — |
| **Paid customers or paid reservations** | **3+ in 3 weeks** | 0 after $600 spent = change the offer, not the budget |

Weekly review: export Netlify form submissions (CSV), group by `utm_source` / `utm_content`, and pause the weakest ad. Read every "problem" answer and tag the top 5 recurring problems; those become fixed products.

## 7. Timeline

- **Days 1–3:** domain, email, Meta + Reddit accounts, pixels, Stripe, reservation button.
- **Days 4–10:** Meta $20/day, Reddit $10/day, 50 outreach messages, 2 group posts.
- **Days 11–17:** cut the worst ad and audience, add 2 new ads from the best angle.
- **Days 18–21:** decide: scale (raise Meta 20% every 3 days), change the offer, or stop.
