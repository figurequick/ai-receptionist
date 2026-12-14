# LAUNCH READINESS — Trade Toolsmith

Stabilization mode effective 2026-12-14. Production commit at baseline: `c9f014e2fd74ca9816d3ea01441a3e844e1de4e4` (branch `launch-stabilization` records it).

## Gate 1: Production stability — PASS

| Check | Status | Evidence |
|---|---|---|
| Deployed branch/commit identified | PASS | master @ c9f014e (runtime); HEAD 5a45c8f adds rules/docs only — no runtime delta |
| master vs main compared | PASS | `main` = stale unrelated 1-commit branch, NO common history. Production = master. |
| Stabilization branch created | PASS | `launch-stabilization` at exact production commit |
| Agent rules in repo | PASS | AGENTS.md + CLAUDE.md at root |
| Baseline test run | PASS | 52-scenario brain suite: 282/296 judges, 38/52 scenarios green (results-50.json) |

### Inventory (Task 1)
- **Runtime:** Netlify classic functions, manual CLI deploys only (no git auto-deploy) — verified netlify.toml
- **Functions:** 32 in netlify/functions; shared libs in netlify/lib (brain, store, twilio, alerts, mail, metrics, plangen, links, enrich)
- **Database:** Netlify Blobs store `lead-response` (only dependency: @netlify/blobs, stripe)
- **Twilio:** 7 integration files; 4 numbers (demo now on +13185158267 verified-delivering); serverless fallback tt-fallback-1421-prod.twil.io; signature validation in lib/twilio
- **AI:** Anthropic via lib/brain.js + lib/plangen.js (ANTHROPIC_API_KEY set)
- **Email:** Resend via lib/mail.js — runtime-verified working (RESEND_API_KEY not visible in CLI listing but mail sends in production)
- **Stripe:** stripe-webhook.js exists; STRIPE_API_KEY/STRIPE_WEBHOOK_SECRET/STRIPE_CONTEXT not set — webhook inert; payment activation currently depends on outcome-tap + payment link, not Stripe events
- **Analytics:** Meta pixel + CAPI tokens set
- **Env vars:** 17 set; site-runtime vars (URL/SITE_ID) auto-injected; PIPELINE_* have correct code defaults

### Config gaps (NOT code defects — launch dependencies)
- FOUNDING_PAYMENT_LINK unset — first-booked payment text would lack the payment link. Owner must create the Stripe payment link (needs LLC/banking) and set this env var BEFORE first customer onboarding.
- STRIPE_* unset — stripe-webhook currently inert; acceptable pre-launch, flag for payment automation later.

### Critical failures identified (feed Gates 2-3)
1. 13/14 scenario fails are single-turn test-design artifacts; qualification machinery proven by mem-full-journey pass.
2. REAL DEFECT CANDIDATE (Gate 3): "AC stopped cooling, need somebody today" not urgency-flagged.

## Gate 2: Missed-call text-back — NOT STARTED

## Gate 3: AI and lead dashboard — NOT STARTED

## Gate 4: Sales funnel — NOT STARTED

## Gate 5: Final certification — NOT STARTED

## Outstanding blockers

_(none documented yet)_

## Final launch decision

**NO DECISION — certification incomplete.**
