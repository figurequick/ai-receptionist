# Targeting + Small Budget Test Plan

**No spend until proof gates pass:** live voice calls, real forwarding,
support inbox, jobs green, Netlify billing safe. Ads amplify what is true;
they cannot fix what is unproven.

## Audiences

**Meta prospecting (test):**
- US, 28–60, business owners / self-employed signals
- Interests stacked per trade: plumbing, HVAC, contracting, Jobber,
  Housecall Pro, ServiceTitan, trade associations, supply houses
- Separate ad sets: Plumbing / HVAC / Broad trades. Never mix trades in
  one ad set during the test — you need clean read per trade.
- Exclude: existing customers, signup completions, employees/competitors
  where identifiable, job-seeker signals

**Google search (test):** exact/phrase answering-service intent only,
US, business hours bid emphasis plus after-hours (pain peaks then).

**Retargeting:** site visitors 60d, signup starters 30d, video viewers 50%+.
Exclude activated shops.

## Test budget (small, capped)

| Phase | Channel | Budget | Duration | Question answered |
|---|---|---|---|---|
| 1 | Meta plumbing + HVAC | $20/day total | 7 days ($140) | Which hook earns test-call starts? |
| 1 | Google exact search | $15/day cap | 7 days ($105) | Does intent convert to signup starts? |
| 2 | Winner scale | +50% every 3 days | while CPA holds | Can it hold under ceiling? |
| 2 | Retargeting | $5/day | ongoing | Does founder ad close starters? |

Total phase-1 exposure: **$245 max.** Hard stop, review, then decide.

## Measurement (already instrumented)

First-party funnel + PostHog (consent-gated) + UTM/click IDs.
Track: ad click → signup start → setup done → test call heard →
card saved → forwarding on → **activated shop**.
Primary metric: **cost per activated shop.**
Secondary: cost per test-call-heard (the proof moment), signup completion %.

## Kill / scale rules

- Kill a creative after $30 spend with zero test-call starts.
- Kill an ad set after $75 with zero signup completions.
- Scale only if cost per activated shop ≤ **$150** in test (pays back
  inside month two at $197) and activation quality is real shops.
- If clicks are cheap but nobody hears a test call, the landing/funnel is
  the problem — fix that before more spend.
- Founding scarcity: when spots reach 0, founding ads stop same day and
  standard $297 creative (no trial claim) takes over. Never run founding
  copy past the last spot.

## Benchmarks to judge against (not promises)

Meta home-services CPL ~$28–$45, B2B SaaS CPL $55–$63; Google contractor
clicks $5–$12, leads $66–$166. Our bar is stricter and more honest:
activated shops, not leads. See `benchmarks.md`.
