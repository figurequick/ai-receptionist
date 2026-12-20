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

### Gate 1 re-baseline (2026-12-17)

- **Gate:** 1 — Production stability.
- **Status:** **PASS**
- Owner decision 2026-12-17 05:07 UTC: legacy live suites `tools/full-qa/run.js`, `tools/full-qa/gap-tests.js` (live path), and `tools/brain-regression/chaos-test.js` are RETIRED and must not be run against production. They target +18556795203, which is no longer mapped to any line; they can send real SMS to non-reserved 555-99xx numbers, can trigger owner alert calls via alert-pending escalation, and do not fully clean up. Their coverage is replaced by the 78-test mocked AI receptionist suite, the 2026-12-16 live demo/outreach tests, and the Gate 5 controlled end-to-end tests.
- **What was tested:** Runtime identity verified — `git diff 7078a2b 4f1b6ea -- netlify netlify.toml site package.json package-lock.json tools/ai-receptionist tools/twilio-fallback` is empty. Production is on master sync merge `4f1b6ea`; Netlify listed published deploy `6b2363e4ad9e2afaf0d0cfd3` as ready/production. `npm ci`, `npm audit` (0 vulnerabilities), `tools/build.py` (23 pages), `check-js`, and AI receptionist tests (78/78) passed. Production GETs: homepage 200, health 200, monitor 200, combined board 302→200, wrong-token board 403. Jacob loaded the combined board with its valid token live at 04:35 UTC; it showed the Outreach test lead, confirming the production board API works. `public-stats` was skipped because it can write a cache blob. GET+OPTIONS on 22 safe functions (44 requests) all returned non-404.
- **What was fixed:** No runtime changes; the production sync is already merged as `4f1b6ea`. This entry records the re-baseline evidence only.
- **Evidence:** `/home/ubuntu/backups/gate1-rebaseline-npm-ci.txt`, `/home/ubuntu/backups/gate1-rebaseline-npm-audit.txt`, `/home/ubuntu/backups/gate1-rebaseline-build.txt`, `/home/ubuntu/backups/gate1-rebaseline-check-js.txt`, `/home/ubuntu/backups/gate1-rebaseline-ai-tests.txt`, `/home/ubuntu/backups/gate1-rebaseline-production-get.txt`, `/home/ubuntu/backups/gate1-rebaseline-function-probes.txt`, `/home/ubuntu/backups/gate1-rebaseline-netlify-deploys.txt`.
- **Remaining blocker:** None for Gate 1.
- **Next action:** Gate 2.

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

### Twilio compliance fixes + SMS dedup (2026-12-14) — PREPARED, NOT DEPLOYED
Release branch `release/compliance-fixes` = production `37e650c` + 2 commits: `d53ea4d` (compliance) and `70e0988` (dedup). Same commits on master: `6af1530`, `1b7fa11`. Runtime files changed: `call-reconcile.js`, `followup-sequence.js`, `submission-created.js`, `twilio-sms.js`, `twilio-voice-action.js`, `voice-texter-background.js`, `lib/store.js`, `lib/twilio.js`, plus 23 form pages (`index.html` + 22 trade pages) and `tools/full-qa/gap-tests.js`. Nothing else.
- **Consent (P0):** each form has an unchecked, optional SMS checkbox naming Trade Toolsmith, purpose, "Msg frequency varies", rates, HELP, STOP, "not a condition of purchase" and privacy/terms links. The step-1 notice now covers email/call only. `submission-created.js` texts a lead only when the box is checked.
- **Opt-out line (P1):** `withOptOut()` appends "Reply STOP to opt out." to the first successful outbound text of a conversation: voice opener, first SMS reply/fallback, voicemail reply/fallback, call-reconcile recovery, form text. A failed earlier send doesn't count. Never added to owner alerts or later texts.
- **Follow-up identity (P1):** follow-up #2 now names the business. #1 and #3 already did; the earlier audit wrongly listed #3. Timings, cap and eligibility are unchanged.
- **Tests (mocked, no SMS):** `check-js` pass. Gap suite **46/46** on the release branch and **48/48** on master. That includes G-consent-1..3 (23 pages), G-optout-1..5 (once only, retry after failure, length ≤425), G-followup-1, G-stop-1..3, G-failed-1..4 and G-dedup-1..9. Live STOP checks G4.1/G4.2 are skipped by design. Logs: `/home/ubuntu/gate2-backups/compliance-fixes-tests*.log`, `dedup-tests*.log`.
- **Deploy plan (awaiting approval):** `tools/deploy-prod.sh` from `release/compliance-fixes`. Smoke checks: site/monitor 200, unsigned SMS/voice webhooks 403, plus a form page render showing the checkbox. Rollback target = current production `6b2036a408453bfee6fc3914` (state `ready`).

### TWILIO WEBHOOK DEDUPLICATION CERTIFICATION — PASS (mocked + real Blobs atomicity), NOT DEPLOYED
- Existing protection: `twilio-sms.js` checked `sms-seen/<MessageSid>` (read) and then wrote it. That is **not concurrency-safe**. Against real Netlify Blobs (throwaway store `dedup-verify-20261214`), 25 concurrent read-then-write callers passed the duplicate check 25, 25, 12, 25 and 7 times.
- Code change required: yes. New `store.putJsonIfNew()` uses Blobs `setJSON(..., { onlyIfNew: true })`. On real Blobs, exactly 1 of 25 concurrent writers succeeded in 5/5 rounds, and a sequential second write was rejected (`/home/ubuntu/gate2-backups/blobs-atomicity-check.log`). Files: `netlify/lib/store.js`, `netlify/functions/twilio-sms.js`.
- Tests: G-dedup-1..9 pass (stubbed Twilio/AI/mail, atomic fake store).
  - Sequential: 1 inbound event, 1 AI call, 1 customer SMS, ≤1 lead update and alert; both deliveries acknowledged 200.
  - Concurrent and during AI processing: same counts.
  - Restart persistence: suppressed after module reload.
  - Different SIDs: both processed.
  - AI failure: fallback sent once, no resend.
  - SMS failure / unknown outcome: no automatic resend.
  - Dedup store error: message processed once (fails open, no loss).
  - Unsigned request: 403, nothing written.
  - Logs show only the MessageSid.
- Security: the signature is checked before dedup. The key is the signed MessageSid only and is write-only (`onlyIfNew` cannot overwrite or read other data).
- Remaining risks:
  1. If the function crashes after the dedup key is written, a Twilio retry is suppressed. The Twilio fallback URL (holding reply + alert to Jacob) covers 5xx/timeouts.
  2. A failed AI reply send in `twilio-sms.js` is not alerted to the owner (only the opener path is). Logged P2, not changed.
  3. Real Twilio duplicate delivery is unverified live (Gate 2 run).

### Onboarding model evaluation (Model B: one Twilio account per contractor) — NOT RECOMMENDED NOW
- Files that would change: `lib/twilio.js` (per-client credentials for sending and signature checks), every `sendSms` caller (pass the client), `click-to-call.js`, `alert-escalation.js`, `call-reconcile.js` (loop per account), `sms-status.js`, `outreach-sms.js`, `enrich.js`, `client-admin.js` (credential intake), `store.js`, `go-live.sh`, plus tests. About 12–15 files, mostly in Gate 2 code that is being certified.
- Credentials: the signature check needs each account's **auth token** (API keys can't validate webhooks). It would have to be stored encrypted (AES-256-GCM with a master key in a Netlify env var), never logged, rotated on offboarding.
- Webhook routing: already works. `getClientByNumber(To)` maps number → client. The signature check would look up the client by `To` first, then use that client's token.
- Registration checks: per account, read the brand/campaign/number status from that account's API before activation (manual checklist).
- Dashboard/leads: already keyed by client id and number. Works unchanged with any account model.
- Effort and risk: about 2–3 days of code and tests, plus per-contractor setup (their own Twilio account, Low-Volume Standard brand, 5–10 business-day vetting). Risk: credential storage, misrouted signature checks, regressions in Gate 2 code.
- **Simpler option:** keep one Trade Toolsmith account (the code is already multi-business) and register each contractor inside it. **Option C** (TT-owned toll-free number verified with the contractor's business details, about 3–5 business days, no code change) for the first customer. **Option A** (ISV: Primary Business Profile with an EIN, then a contractor brand + campaign + local number) long-term. Both need no code change. Confirm with Twilio whether a sole-proprietor EIN qualifies for a Primary Business Profile.

### Predeployment safety review (2026-12-14 13:50 CST) — DEPLOY HALTED, 2 checks failed
**1. Missed-call consent — FAIL (blocker; no workflow change made).**
- The registered campaign `QE2c6890…` lists 3 opt-in paths in its message flow: (1) the customer texts first, (2) verbal consent during a live call with the owner, (3) the website form. The automated missed-call text-back is a 4th path. The registration doesn't describe it: no conversation took place, and nobody agreed to texts. The description also says "no bulk or automated marketing".
- Path 3 quotes the homepage sentence "By continuing, you agree we may email, call, or text you…". Commit `d53ea4d` replaces it with the checkbox, so deploying would make the website contradict the registration.
- Resolution needs Jacob's approval. Option (a): update the campaign message flow and samples to describe the missed-call text-back and the checkbox. That may trigger Twilio re-review. Option (b): change the release and/or the workflow.

**2. Crash recovery — PARTIAL FAIL (pre-existing; the old read-then-write code claimed the MessageSid before processing too).**
- Simulation: `/home/ubuntu/gate2-backups/crash-recovery-sim.js` and `.log`. It injects crashes after the claim at client lookup, convo read, convo save and SMS send, using mocked Twilio, AI and store. Nothing was sent.
- PASS: the duplicate retry returns 200 empty TwiML with 0 extra AI calls and 0 extra texts.
- PASS: the real `sms-fallback.js` sends 1 holding reply and alerts `FALLBACK_ALERT_PHONE` with the customer's message. Production value ends in 0173 (Jacob's cell, verified via the Twilio Serverless API). All 4 numbers have `sms_fallback_url` set.
- FAIL: the customer message is not saved to the conversation or the board in any crash case. It survives only in Twilio's logs and the alert text to Jacob.
- FAIL: the contractor (`owner_phone`) gets no alert. Only Jacob does.
- FAIL: a crash at convo save, after the AI reply was sent, means the customer gets both the AI reply and the fallback holding text.
- Assumption, not tested live: an uncaught function error returns 5xx, so Twilio calls the fallback URL. The fallback alert also goes through the same Twilio account that has the 30002/90010 errors.

Not run, because the review stopped: final 46-test rerun, deploy, smoke tests. The last results (46/46, syntax pass) are listed above. Production is still `6b2036a408453bfee6fc3914`.

### Notes / not fixed (out of minimal scope, logged for decision)
- `sms-status.js` does not alert on 30002/90010; these account-level failures were found only by direct Twilio inspection.
- Answered-call suppression: the app has no answered/missed classification — every call that reaches the Twilio number is treated as missed. Suppression depends on the business's carrier conditional forwarding (forward on no-answer/busy). Live verification requires a real forwarded business line; not testable on the demo number.
- Twilio console health score 63 (Fair); toll-free verifications HHdd8d7f… and HH0c55b3… still IN_REVIEW; A2P brand + campaign approved/verified.

## Gate 3: AI and lead dashboard — NOT STARTED

## Gate 4: Sales funnel — NOT STARTED

- Owner pricing decision (2026-12-17): $197/month founding for the first 10 shops, locked while they stay; standard $297/month, no setup fee, 400 call minutes included. Deploy and deactivation of old payment link `plink_1UlB12D5K7qkLdipMUOYprqd` await Jacob's approval.

## Gate 5: Final certification — NOT STARTED

## Outstanding blockers

1. **Twilio account-level SMS rejections (90010/30002)** — historical Gate 2 blocker; cause unconfirmed.
   - No occurrence since 2026-12-15 17:44 UTC (~36h); the old blocker appears resolved, but ticket #30696624 is not confirmed closed.
2. Gate 2 fixes deployed (`6b2036a408453bfee6fc3914`) but not yet verified live.
3. **12 of 15 Gate 2 matrix runs outstanding**, incl. 2 answered-call runs that need a real forwarded business line.
4. **Twilio approval readiness:** compliance fixes + SMS dedup prepared on `release/compliance-fixes` (`70e0988`), deploy HALTED: missed-call consent not covered by registered campaign, and `d53ea4d` would contradict the registered homepage wording; crash recovery loses the message from the board and does not alert the contractor. Option C chosen as the first-customer model (checklist pending).
5. FOUNDING_PAYMENT_LINK unset — required before first customer payment step (payment processing DEFERRED).

## Final launch decision

**Gate 1: PASS. Gate 2: BLOCKED (Twilio account). Gates 3-5 not started. NO LAUNCH DECISION.**

## Emergency missed-call-off deploy (2026-12-14)

- **Authorization:** Jacob authorized the isolated fix at 14:21 CST ("STOP NOW"). Scope was emergency missed-call/voicemail text-back shutdown only.
- **Source:** branch `release/emergency-missed-call-off`, commit `9ecc7b0` based on `37e650c`. Changed `call-reconcile.js`, `followup-sequence.js`, `twilio-voice-action.js`, `twilio-voice.js`, `voice-texter-background.js`, `lib/twilio.js`, and `tools/full-qa/gap-tests.js`. `twilio-sms.js` was untouched.
- **Prechecks:** `check-js` passed; gap suite passed 37/37 (`/home/ubuntu/gate2-backups/emergency-tests.log`); brain regression passed 35/35; `deploy-prod.sh` gates passed. The 44 site files match the prior deploy. Only `_headers`, `_redirects`, and `netlify.toml` differ in the API listing because Netlify processes them.
- **Deployment:** deployed from the emergency worktree via `tools/deploy-prod.sh`. Production deploy `6b20521c052a9a28dbfbb4b6` was published at `2026-12-14T20:32:06Z`. Rollback target: `6b2036a408453bfee6fc3914` (state `ready`).
- **Switch state:** production clients `demo-ridgeline`, `tt-sales`, and `tt-support` have no `missed_call_sms` field. Automatic missed-call, voicemail, and recovery texts are therefore OFF on all four numbers.
- **Post-deploy non-sending checks:** site 200; monitor 200; unsigned `twilio-sms`, `twilio-voice`, and `twilio-voice-action` requests returned 403. Signed `twilio-voice-action` requests with no speech/digits to all four numbers returned `Thanks for calling — we'll make sure the team knows you called.` The demo number with `Digits=1` returned `The owner is tied up on a job right this minute — we've let him know you called.` Twilio Messages API showed no outbound messages since `18:30:55Z`.
- **Not verified live:** a real missed call was not tested; it would send a real owner-alert SMS. Live testing remains pending.
- **Status:** Gate 2 **BLOCKED**; live SMS **PAUSED**; Gate 3 **NOT AUTHORIZED**. The broader remediation on `release/compliance-fixes` (`fea42d0`) and `master` (`215785e`) is not deployed.

## Gate 2 evidence — SMS-disabled lines + Outreach board (2026-12-16)

- **Gate / Status:** Gate 2 SMS-disabled/Outreach scope **PASS**; Gate 3 **BLOCKED** (returning-customer reuse of an old SMS thread remains open).
- **What was tested:** `check-js` passed; AI receptionist tests passed 78/78 (`/home/ubuntu/backups/ai-tests-20261216-smsdisabled.txt`). Signed synthetic production `outreach-sms`, `outreach-voice`, Support `twilio-sms`, and Support `twilio-voice` webhooks all returned 200; the board showed Outreach and Support entries, Resend emails were delivered, and neither line sent outbound Twilio messages. Jacob's 04:32 UTC live test (text + call to (318) 768-8330) created one Outreach lead, rang his cell for 18 seconds, and delivered email.
- **What was fixed:** `ai-receptionist` commits `3fe766b` and `7078a2b` deployed 2026-12-17 04:2x UTC (deploy `6b2363e4ad9e2afaf0d0cfd3`). `sms_disabled: true` suppresses all SMS from that number; inbound texts go to the board and owner email. Outreach texts and calls are recorded as **Outreach** on the combined board (`tt-outreach` merged into `tt-support`), and the Outreach SMS forward was removed. Production: `tt-support` has `sms_disabled: true` and `missed_call_sms: false`; `tt-outreach` was created.
- **Evidence:** Support (318) 374-6366 and Outreach (318) 768-8330 failed SMS with Twilio 30034 because the Sole Proprietor A2P registration covers one number. The Outreach SMS forward to Jacob was undelivered at 01:28 and 01:30 UTC; replies had previously been recorded only in email.
- **Remaining blocker:** Neither line can text customers until A2P is upgraded; the Low-Volume Standard brand needs an EIN. `client-admin delete_convo` does not clear the board snapshot (a manual blob delete was used). The Gate 3 old-thread reuse blocker remains open.
- **Next action:** Upgrade A2P with an EIN before enabling customer texts; fix board-snapshot deletion and resolve returning-customer thread reuse.

## Gate 2 reconciliation (2026-12-17)

- **Gate:** 2 — Missed-call text-back.
- **Status:** **BLOCKED**.
- **What was tested:** Twilio Messages API outbound since 2026-12-14: the last 90010/30002 was 2026-12-15 17:44 UTC. The demo line (+13185158267) delivered 96 messages with 0 failures (90 on 12-16, 6 on 12-17). Live site form pages show the SMS consent checkbox (`sms_consent`), “Msg frequency varies,” and “not a condition of purchase”; the homepage notice reads “email or call” only.
- **What was fixed:** Around 2026-12-17 05:20 UTC, production `tt-sales` (+18443351865) was set to `sms_disabled: true` and `missed_call_sms: false`.
- **Evidence:** The `tt-sales` change is in backup `/home/ubuntu/backups/tt-sales-client-pre-sms-disable-*.json`. Every outbound SMS from +18443351865 since 2026-12-15 was undelivered with Twilio 30032 (toll-free unverified); toll-free verifications HHdd8d7f and HH0c55b3 have been IN_REVIEW since 2026-12-11. A 2026-12-16 00:07 UTC missed-call text to +15036884626 was undelivered (30032). Support and Outreach have 30034 failures because the Sole Proprietor A2P registration covers one number.
- **Remaining blocker:** Carrier registration for any customer number (EIN → Low-Volume Standard/ISV, or per-customer toll-free verification). The old 90010/30002 blocker appears resolved (no occurrences in ~36h), but ticket #30696624 is not confirmed closed.
- **Next action:** Owner decision on the registration path.

## Support/sales ring-owner-first deploy (2026-12-17)

- **Gate / Status:** Gate 4 support/sales routing **PASS** (approved by Jacob in-session).
- **What was tested:** before deploy, AI receptionist tests passed 83/83, `check-js` passed, and the `deploy-prod.sh` gates passed (brain regression 61/61, syntax). Deploy `6b241a10900ab6d0802afbdc` from PR #5 commit `ba35e19` (master `ec56c85` + 2 commits). The CDN diff changed 2 functions (`twilio-voice`, `voice-ai-bridge`) and 1 file. Site and monitor returned 200. `ring_owner_first: true` set on `tt-support` and `tt-sales`; no other client keys changed. Pre-change backup: `/home/ubuntu/backups/prod-backup-20261217T172016-pre-ring-owner-first.json`.
- **Evidence (live, caller = demo line +13185158267):** Support answered: `CA4b13a8…` dial leg completed 6s, no board entry. Support unanswered: `CAfe19ec…` dial leg no-answer, `[missed call]` on the support board, owner alert received (Jacob confirmed). Sales answered: `CA1e4a8b…` dial leg completed 5s, no board entry. Sales unanswered: `CA084b6e…` dial leg no-answer, `[missed call]` on the sales board. No outbound SMS sent.
- **Remaining limit:** if Jacob's phone is off or on Do Not Disturb, his carrier voicemail may answer first, and that message stays in his personal voicemail.
- **Rollback:** restore deploy `6b2363e4ad9e2afaf0d0cfd3`, or set `ring_owner_first: false`.

## Contractor subaccounts / voice-only deploy — PR #3 (2026-12-17)

- **Gate / Status:** Gate 2 voice-only contractor lines **PASS** (deploy approved by Jacob in-session). Not a launch certification.
- **What was fixed pre-deploy:** PR #3 activates `call-reconcile` for the first time (it previously read nonexistent `client.number`). Without a fix, every call the owner answered on a `ring_owner_first` line would be emailed as "NOT RECOVERED". Commit `3ef4865` skips calls whose child dial leg is `completed`. 5 new tests; checked against the four live PR #5 calls (answered ones have a `completed` child leg).
- **What was tested:** before deploy, AI receptionist tests passed 131/131, `check-js` passed, and the `deploy-prod.sh` gates passed (brain regression 61/61, syntax). Deploy `6b241f59ca212f1b559dc902` from commit `3ef4865`. Site and monitor returned 200. No env vars or client records changed. `OWNER_ALERT_FROM_NUMBER`, `FALLBACK_ALERT_FROM` and `RETELL_AGENT_VERSION` are unset, so the main-account behavior is unchanged. Pre-deploy backup: `/home/ubuntu/backups/prod-backup-20261217T174150-pre-pr3.json`.
- **Evidence (live):** Forged webhooks (main `AccountSid` and unknown `AccountSid`, no signature) returned 403. Support unanswered `CAf51a81…`: dial leg no-answer, `[missed call]` on the support board, alert email received (Jacob confirmed). Sales unanswered `CA32fc65…`: dial leg no-answer, `[missed call]` on the sales board, alert email received (Jacob confirmed). Demo AI call from Jacob's cell `CA615f9b…`: board entry with name, address and callback time; owner alert SMS delivered in the new short GSM format (2 segments; previously 3); demo confirmation text delivered. No SMS sent from support or sales.
- **Not tested live:** subaccount provisioning in production (no contractor yet); the signed Twilio usage-trigger callback to `usage-alert`.
- **Rollback:** restore deploy `6b241a10900ab6d0802afbdc` (PR #5).

## No caller confirmation-text offer — PR #6 (2026-12-17)

- **Gate / Status:** Gate 2 voice-only rescope **PASS** (deploy approved by Jacob in-session). Not a launch certification.
- **What was fixed:** customer texting is retired, but the demo line still asked callers for text consent. `twilio-voice.js` now registers every Retell call with `textOk: false`. Owner alerts, inbound SMS and `sms_disabled` are unchanged.
- **What was tested:** AI receptionist tests 132/132 and `check-js` passed. `deploy-prod.sh` gates: brain regression 60/61 (`demo-no-name-adoption` SMS-brain judge, "no regressions vs baseline"; SMS brain not touched by this change), syntax. Deploy `6b2423035f24317d2774f344` from commit `b0cff0e`; only `twilio-voice` was uploaded. Site and monitor returned 200. Pre-deploy backup: `/home/ubuntu/backups/prod-backup-20261217T175812-pre-pr6.json`.
- **Evidence (live):** demo AI call from Jacob's cell `CA0b6521…` / Retell `call_b9cec5…`: `text_ok=no`, no-text `text_step`, and the transcript has no mention of texting. Board entry with name, address (1795 Louisville Avenue), urgency and summary. Owner alert SMS delivered; owner alert email received (Jacob confirmed). No caller confirmation SMS was sent (the PR #3 demo call at 17:50 UTC sent one).
- **Rollback:** restore deploy `6b241f59ca212f1b559dc902` (PR #3).

## Site copy + $197 pricing — PR #4 + PR #7 (2026-12-17)

- **Gate / Status:** Gate 4 site copy/pricing deployed (approved by Jacob in-session). Not a launch certification. Copy describes the finished product (Jobber/Housecall Pro booking, owner text per lead) at Jacob's direction; contractor booking and contractor owner texts are not yet live.
- **What was tested:** build (3 pages), AI receptionist tests 133/133, `check-js`, `git diff --check`; `deploy-prod.sh` gates: brain regression 61/61, syntax. Deploy `6b243453133fb26be43ddb65` from commit `189eb6a`. Site and monitor 200.
- **Evidence (live):** `/`, `/plumbing.html`, `/hvac.html`, `/thanks.html`, `/privacy.html`, `/terms.html`, `/sitemap.xml` 200; 20 unsupported trade slugs × 2 forms redirect 301 to `/` (0/40 failures); unsigned voice/SMS webhooks 403; `/book` 302 to Calendly. Homepage: `$1,297` and "text-back" absent. Playwright: voice-call demo plays all 12 steps on `/`, `/hvac.html` (1280px) and `/plumbing.html`, `/` (390px, after scrolling to the demo); 0 page errors.
- **Payment link:** production `FOUNDING_PAYMENT_LINK` set to the $197/mo link `plink_1UngyXD5K7qkLdip6OfKiw3n` (active); redeployed same commit as `6b2435733e51fb025f9e6d56` so functions read it (site and monitor 200). Old $297 + $1,000 setup link `plink_1UlB12D5K7qkLdipMUOYprqd` deactivated (API `active=false`; checkout page shows "deactivated"). Not tested live: `lead-outcome` first-booking message with the link.
- **Rollback:** restore deploy `6b2423035f24317d2774f344` (PR #6); old payment link can be re-activated in Stripe.

## Signed terms + first-job billing — PR #8 + PR #9 (2026-12-17)

- **Gate / Status:** Gate 4 onboarding/billing deployed under Jacob's standing MVP deploy approval. Not a launch certification.
- **What was tested:** `deploy-prod.sh` gates: brain regression 61/61 (no regressions vs baseline), syntax. Deploy `6b2446f518fbb89120442f4a` from `b8bd033`. Site and monitor 200; `/terms` + `/privacy` show effective December 17, 2026 and AI receptionist copy, "Time-saved guarantee"/"custom tools" absent; terms-accept missing/invalid token 404. Demo call `CAa18ae2c27d7661703c4ed28be52f39c2` (50 s) produced a board lead with `qualified:true`, `outcome:null` (outcome buttons render).
- **Isolated contractor rehearsal (production, `tt-rehearsal-plumbing`, +13186071489, founding terms):** provisioned via `client-admin` (own subaccount, voice-only flags, fallback URL, $5 daily usage trigger) PASS; board 200 PASS; terms link: stale version 409 with nothing stored, valid acceptance stored name/time/version/IP, phone index intact, "Terms accepted" email delivered PASS; call `CA8c43b6f132258086d26367d83e4cc8c2` / Retell `call_4133b9300ebcdd9549ba872b6a8`: greeting in shop name, virtual-assistant + recording disclosures, address read back, board lead qualified, owner alert email delivered, 0 SMS in subaccount PASS; "Booked it": `payment_triggered_at` set, "PAYMENT TRIGGER: Rehearsal Plumbing" + owner "Your first booked job" emails delivered once each PASS; repeat call `CA97e56d5a8fb1ffab95efdc2bd60fb8db` reopened the lead with the booking in `outcome_history`, second "Booked it" sent no second payment email and left `payment_triggered_at` unchanged PASS; backup + verify PASS. Email delivery verified in Resend.
- **Not tested:** carrier call forwarding (needs a real carrier phone).
- **Rollback:** restore deploy `6b2435733e51fb025f9e6d56`.

## Production baseline update — 2026-12-20

- **Merged:** PR #27 `ff2b23f`, #28 `db98b93`, and #29 `45c5590`. `master` and deployed source are `45c5590` (new locked baseline).
- **Post-merge checks:** AI receptionist 176 passed/0 failed; demo-line-check passed; submission-created passed; terms acceptance 13 passed/0 failed; `check-js.sh` passed. Build: 3 pages; generated changes were only `?v=` cache-busters.
- **Deployment:** `6b28206d9fa3224ad3c1f0db`, published and `locked=true`.
- **Smoke:** `/`, `/plumbing.html`, and `/hvac.html` returned 200 and each contained `btn-setup` 5 times; monitor returned 200.
- **Live evidence:** `verifyAgentPin(null)` returned `[]`. Website-lead founder SMS `SM855387e3e27e68642c9f32a86b42441a`, delivered 2026-12-20 18:42:59 UTC, from `+13185158267` to `+13373290173`.
- **SMS failure isolation:** `tools/submission-created.test.js` covers the mocked SMS-failure path; it was not live-tested.
- This is deployment evidence only, not a launch-ready declaration; existing gate statuses and blockers remain.
