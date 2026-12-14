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


### Task 2 baseline health — all checks executed

| Check | Result |
|---|---|
| Dependency install (npm ci) | PASS — 0 vulnerabilities |
| npm audit | PASS — 0 vulnerabilities |
| Production build (tools/build.py) | PASS — 23 pages |
| Lint/static analysis | PASS — node --check syntax validation all functions+site JS (no eslint config in repo) |
| API health | PASS — health/monitor/public-stats/board all 200 |
| Database connectivity (read-only) | PASS — clients/convos/leads/board snapshot all readable |
| Function deployment validation | PASS — all 31 functions respond (zero 404s) |
| full-qa suite | PASS — 30/30 against live production |
| gap-tests suite | PASS — 22/22 (incl. new G2.5/G2.6 payment-link regression) |
| chaos suite | PASS — 11/11 failure-injection checks |
| brain certification (52 scenarios) | 282/296 judges, 38/52 scenarios — 13 single-turn test-design artifacts, 1 real defect candidate (urgency flag) carried to Gate 3 |

**Failures recorded: none in baseline infrastructure. All suites executable and green except noted brain-scenario analysis.**

### Config gaps (NOT code defects — launch dependencies)
- FOUNDING_PAYMENT_LINK unset — first-booked payment text would lack the payment link. Owner must create the Stripe payment link (needs LLC/banking) and set this env var BEFORE first customer onboarding.
- STRIPE_* unset — stripe-webhook currently inert; acceptable pre-launch, flag for payment automation later.

### Critical failures identified (feed Gates 2-3)
1. 13/14 scenario fails are single-turn test-design artifacts; qualification machinery proven by mem-full-journey pass.
2. REAL DEFECT CANDIDATE (Gate 3): "AC stopped cooling, need somebody today" not urgency-flagged.

## Gate 2: Missed-call text-back — BLOCKED

**GATE 2: MISSED-CALL RECOVERY**
- Status: **BLOCKED** — Twilio is intermittently rejecting outbound SMS at the account level (errors 90010 "account not active" and 30002 "account suspended") while the REST API reports the account `active` with a positive balance. Cause unconfirmed; Twilio support ticket **#30696624** opened 2026-12-14 (P2). All live messaging tests paused 2026-12-14 ~17:45 UTC; regression testing uses mocked Twilio only. Gate 2 stays BLOCKED until live delivery is reliable.
- Tests executed: 8 live runs. Against the 15-run matrix: 6 matrix attempts (runs 1-4, 6, 7), 2 supplemental (run 5 rapid-redial check, run 8 defect repro).
- Tests passed: **3 of 15 certified** — repeat-caller recovery 2/2 (runs 4, 6), duplicate voice webhook 1/2 (run 2). Run 1 delivered but is **not credited**: its "customer" (+18556795203) is an app number mapped to the demo, so it is not a valid test customer.
- Tests failed: 2 — both Twilio account-level rejections, not application logic (normal run 3: 90010; two-way SMS run 7: 30002).
- Remaining matrix runs: **12** — normal missed call x5, after-hours x2, complete two-way SMS x1, answered-call suppression x2, duplicate SMS webhook x1, SMS opt-out x1. All 15 must be rerun on the deployed fixes to certify.
- Defects discovered: 3 application defects + 1 test-setup error (below).
- Defects repaired: 3, prepared on `release/gate2-fixes` (production `c9f014e` + only these fixes and their tests). Mocked regression on the release branch: `check-js` pass, gap QA 28/28 (incl. G-stop-1..3 opt-out, G-failed-1..4 retry, G-closed-1..3) with live sends disabled. **DEPLOYED 2026-12-14 18:34:46 UTC** (authorized by Jacob) — see Gate 2 deployment record below.
- Live Twilio evidence: table below; raw JSONL in `tools/live-fire/gate2-evidence.jsonl`.
- Remaining blockers: (1) Twilio account-level rejections — awaiting ticket #30696624; (2) 12 matrix runs; (3) answered-call suppression needs a real conditional-forwarding business line.
- Next recommended action: get Twilio's answer on #30696624; once Twilio confirms no restriction, rerun the full 15-run matrix from Jacob's handset (no app numbers as customers). Do not start Gate 3.

### Live-testing controls (in force)
- No live calls/SMS until Twilio responds and delivery is reliable. Rejected messages are not retried.
- `tools/live-fire/gate2.js` refuses all live commands unless `G2_ALLOW_LIVE=1` and an explicit `G2_CUSTOMER` is set, and rejects every app number (+13185158267, +18556795203, +18443351865, +13183746366) as the customer — this prevents AI-to-AI loops.
- `tools/full-qa/gap-tests.js` live STOP check (G4) runs only with `G2_ALLOW_LIVE=1`; default runs use stubbed Twilio and mail.

### Which tests need a real forwarded business line
| Test | Demo number OK? | Why |
|---|---|---|
| Answered-call suppression x2 | **No — needs forwarded line** | The app has no answered/missed classification; suppression is done by the business carrier forwarding only unanswered calls. |
| Normal missed call x5 | Yes (1 extra run via a forwarded line recommended) | Direct dial proves the app path; only a forwarded line proves carrier no-answer forwarding. |
| After-hours x2 | Yes | No time-of-day logic exists in `netlify/` — after-hours uses the same path; runs confirm no time gating. |
| Repeat caller, two-way SMS, duplicate webhook, opt-out | Yes | Pure app/Twilio paths. |

### Gate 2 deployment record (2026-12-14)
- Authorized by Jacob for the 3 Gate 2 fixes only. Deployed commit: `37e650c4d2cf27d816d58e4cdf8e91df018ea7a2` (`release/gate2-fixes` = production `c9f014e` + D2-1..D2-3 + tests).
- Netlify deploy ID: **`6b2036a408453bfee6fc3914`**, published 18:34:46 UTC, state `ready`. Previous production deploy: `6b2019a213054980fbc9472c`.
- Pre-deploy: runtime diff vs `c9f014e` = only `twilio-voice.js`, `twilio-voice-action.js`, `voice-texter-background.js`; `check-js` pass; gap QA 28/28 with mocked Twilio (live checks disabled); deploy script gates: brain regression 35/35, syntax check pass.
- Deploy-vs-previous comparison (Netlify API): changed functions exactly `twilio-voice`, `twilio-voice-action`, `voice-texter-background`; scheduled-function config unchanged; only changed static file is Netlify's processed `netlify.toml` (absolute build paths differ because the deploy ran from the release worktree; source `netlify.toml` identical).
- Smoke (no messaging): site 200, monitor 200, unsigned POST `twilio-sms` 403, unsigned POST `twilio-voice` 403.
- Rollback (ready, not needed): `netlify api restoreSiteDeploy --data '{"site_id":"a6a81c7a-2928-4384-b042-0887792c4905","deploy_id":"6b2019a213054980fbc9472c"}'` — previous deploy is `ready` and restorable.
- No live SMS sent; Twilio routing/account, Stripe and Resend untouched. Live behavior of the fixes is NOT yet verified on real Twilio — pending the matrix rerun.

### Live run log (2026-12-14, demo line +13185158267)
| # | Test | Call SID | Message SID | Classification | Trigger → submit | Delivery | Result |
|---|---|---|---|---|---|---|---|
| 1 | Normal missed call (test number +18556795203) | CAc38411d93ab10f97596657159a497f1a | SM6ce4baae1df67acd1dafb947cd29e24e | missed → opener | ~3 s | delivered | PASS |
| 2 | Duplicate voice webhook replay | CA28b560041d0de81ab5166c939f658b6f (replayed) | none | duplicate → `<Hangup/>` | n/a | no new SMS | PASS |
| 3 | Normal missed call (Jacob +13373290173) | CAe45b72bef11a45f01810f3f12aeb8830 | SM56bee774c03ae980fb92441ebab7e86b | missed → opener | ~1 s | **failed 90010** | FAIL (Twilio) — owner FAILED alert delivered |
| 4 | Repeat caller, thread quiet >5 min (+13379182074) | CA8b854c0… (17:36:55) | SMddf788ad972c40f6e9041d5c1a3f932c | missed → opener | ~2 s | delivered | PASS |
| 5 | Redial within 5 min (+13379182074) | CAb317b55… (17:38:32) | none | suppressed (opener 97 s earlier) | n/a | no duplicate | PASS |
| 6 | Repeat caller, thread quiet >5 min (+13373290173) | CA7fd7a02… (17:40:57) | SM27295e6… | missed → opener | ~2 s | delivered | PASS |
| 7 | Two-way SMS: inbound "Hot water heater out" | n/a | in SM4e68cdcf74324af1f20242bbf260a450 / out SM31f62ec65acadb2c6cfed83110da3844 | inbound reached AI; AI replied in 2 s ("Sorry about the no hot water! Is the heater leaking anywhere, or is it just not heating? …") | 2 s | **failed 30002** | FAIL (Twilio) |
| 8 | Closed-thread call (defect repro) | CAfa4d6ecb64ea0b45cda71bba3fa8a344 | SM4bb849ac02ee1373eb37a7cabdd6a363 | closed thread still texted | ~4 s | delivered | FAIL → defect D2-1 |

Excluded as contaminated: RP1 (CA43953c9f70116615cd2b67628043b1e6 / SM40f1df6aec2ac3951b5030f221b4e1be) — sent during the AI-to-AI loop window, cannot be attributed to the opener path.

Response time: every submitted opener was 1-4 s from call classification to Twilio submission (target 30 s, max 60 s) — PASS on all measured runs.

Reliability checks so far: correct recipient ✓, correct business identity ✓ (demo greeting/opener), no duplicates within 5 min ✓, inbound SMS reaches AI ✓, AI reply correct ✓, state persists ✓, failures logged + owner alerted ✓. Not yet verified live: opt-out, after-hours, answered-call suppression, duplicate SMS webhook, cross-business isolation. Opt-out and failed-send retry are covered by mocked regression tests (G-stop-*, G-failed-*).

### Defects (Gate 2)
- **D2-1 Closed/opted-out thread re-texted on a voice call** — reproduced live (run 8). Root cause: closed-status check existed only in `twilio-sms.js`. Fix `f5f60c4`: background opener and voice-message action stay silent on closed threads and email the owner. Tests G-closed-1..3.
- **D2-2 Failed text-back blocks the retry** — reproduced live (run 3: failed opener stored as a normal outbound, starting the 5-min suppression window). Fix `aca4565`: failed openers stored with `failed: true` and ignored by both quiet-window checks. Tests G-failed-1..4.
- **D2-3 Undefined `from` in voice-message AI-error owner alert** — found by code inspection on the same path; would throw instead of alerting the owner. Fix `f5f60c4` (uses `caller`).
- **Test-setup error (not a product defect):** old test number +18556795203 is still mapped to the demo client, so using it as a "customer" created an AI-to-AI loop (~12 messages, 17:28 UTC). Contained by closing both threads. Number unmapping is a routing change — not done without authorization.

### Test-data follow-up suppression (2026-12-14, data-only, no code change)
Scheduled job `followup-sequence` (every 30 min) stops texting a conversation once `followup_count >= 3`. Suppression was done by editing only these records in the Blobs store `lead-response`. Backups are in `/home/ubuntu/gate2-backups/`.

| Conversation key | Who | Change | Kind |
|---|---|---|---|
| `convos/demo-ridgeline/+13185550103` | "Priya", fictional demo seed lead (undeliverable, 30006) | `followup_count` 2 → 3, note in `followup_disabled` | Permanent (fake number) |
| `convos/demo-ridgeline/+13185559901` | old QA "Boudreaux Plumbing" fictional test thread | `followup_count` → 3, note in `followup_disabled` | Permanent (fake number) |
| `convos/demo-ridgeline/+13373290173` | Jacob's handset, "Hot water heater out" test thread | `followup_count` 0 → 3, `followup_count_before_pause: 0`, note in `followup_paused` | **TEMPORARY test pause** |

**To reset the temporary pause** (before live Gate 2 testing resumes): set `followup_count` back to `followup_count_before_pause` (0), then delete `followup_paused` and `followup_count_before_pause`. Note that touch 1 will fire on the next 30-min run if the last inbound is older than the delay, so reset only when a follow-up text to the handset is acceptable, or close the thread instead.

Verified without sending SMS: the real job was run locally with a fake `sendSms` and no writes, and the clock set to 2026-12-31 18:00 UTC. Result: `sent 0, skipped 42`, with no recipients.

### Twilio approval readiness audit (2026-12-14, read-only)
- Status: **BLOCKED** (ticket #30696624 open, no reply). Full report: `TWILIO_APPROVAL_READINESS.md`.
- A2P brand APPROVED + campaign VERIFIED, but both are Trade Toolsmith's sole-proprietor registration — they **do not cover a contractor's business**; first customer needs its own registration (model A/B/C in report). Toll-free verifications still IN_REVIEW.
- Blockers found (not implemented, approval needed): P0 trade-page forms lack SMS consent but trigger a text; P1 no text includes "Reply STOP"; P1 follow-ups #2/#3 omit business name; P1 no contractor registration path; P1 Twilio account rejections.
- Mocked verification: `check-js` pass, gap suite 30/30, no live sends. No automated tests yet for duplicate-SMS suppression, sender identity or loop prevention (code safeguard for duplicates exists).

### Notes / not fixed (out of minimal scope, logged for decision)
- `sms-status.js` does not alert on 30002/90010; these account-level failures were found only by direct Twilio inspection.
- Answered-call suppression: the app has no answered/missed classification — every call that reaches the Twilio number is treated as missed. Suppression depends on the business's carrier conditional forwarding (forward on no-answer/busy). Live verification requires a real forwarded business line; not testable on the demo number.
- Twilio console health score 63 (Fair); toll-free verifications HHdd8d7f… and HH0c55b3… still IN_REVIEW; A2P brand + campaign approved/verified.

## Gate 3: AI and lead dashboard — NOT STARTED

## Gate 4: Sales funnel — NOT STARTED

## Gate 5: Final certification — NOT STARTED

## Outstanding blockers

1. **Twilio account-level SMS rejections (90010/30002)** — blocks Gate 2. Support ticket #30696624 open; cause unconfirmed.
2. Gate 2 fixes deployed (`6b2036a408453bfee6fc3914`) but not yet verified live.
3. **12 of 15 Gate 2 matrix runs outstanding**, incl. 2 answered-call runs that need a real forwarded business line.
4. **Twilio approval readiness:** P0/P1 corrections in `TWILIO_APPROVAL_READINESS.md` §5 await approval; contractor registration model undecided.
5. FOUNDING_PAYMENT_LINK unset — required before first customer payment step (payment processing DEFERRED).

## Final launch decision

**Gate 1: PASS. Gate 2: BLOCKED (Twilio account). Gates 3-5 not started. NO LAUNCH DECISION.**
