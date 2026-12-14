# Twilio Approval Readiness — Trade Toolsmith

Audit date: 2026-12-14. Read-only audit: no live SMS, no deploy, no registration/campaign/routing changes. Not a legal opinion.

## 1. Current Twilio status: **BLOCKED**

| Item | State (live API, 2026-12-14) |
|---|---|
| Account `ACf0886…a555` | `active`, Full, ~$16 balance — but outbound SMS intermittently rejected with **30002 / 90010** |
| Support ticket #30696624 | **Open**, P2, no Twilio reply yet → root cause unconfirmed, restriction not confirmed removed, testing may **not** resume |
| A2P brand `BNdff3…bd99` | APPROVED, SOLE_PROPRIETOR, identity VERIFIED (brand = Trade Toolsmith / Jacob) |
| A2P campaign `QE2c68…ba0b` | VERIFIED, use case SOLE_PROPRIETOR |
| Messaging Service `MGa0a4…62e2` | A2P-registered; numbers attached: +13185158267 (demo), +13183746366 (support) |
| Toll-free verifications HHdd8d7f…, HH0c55b3… | IN_REVIEW (844 / 855 lines) |

## 2. Registration findings

- **Campaign covers Trade Toolsmith's own conversational texting** (inbound texters, callers, web-form contacts; "no bulk or automated marketing"). Missed-call text-back on Trade Toolsmith's own lines fits that description.
- **It does not cover a contractor's business.** The brand is Trade Toolsmith (sole proprietor). Texts sent on behalf of a separate plumbing/HVAC company need that company's own brand + campaign (Twilio ISV model). Sole Proprietor brands are also limited to 1 campaign and **1 phone number** — the service currently has 2 numbers attached.
- The demo line texts as a fictional plumbing business, not as "Trade Toolsmith". Acceptable only as a demo; it cannot be reused for a real contractor.
- Code sends with `From: <number>` (no Messaging Service SID). That works because the number sits in the registered service; each customer number must be added to that customer's own registered service.

## 3. Compliance findings (code + website)

| Safeguard | Result | Evidence |
|---|---|---|
| STOP honored / opted-out not messaged | PASS (mocked) | G-stop-1..3; Twilio also enforces STOP at carrier level |
| Duplicate SMS webhook | Code safeguard present (`sms-seen/<MessageSid>` in `twilio-sms.js`); **no test asserts it** | chaos Scenario 2 only checks no crash |
| Failed-message tracking | PASS (mocked) | G-failed-1..4 |
| AI-to-AI loops | Guard is in the live **test harness** (refuses app numbers); no product-level test | — |
| Follow-up frequency | Capped at 3, stops on outcome/owner-ack/handoff; quiet hours | code + 2026-12-14 dry run (0 sends) |
| Fictional recipients | None scheduled (2 suppressed, 1 test thread paused) | `LAUNCH_READINESS.md` |
| Business identity in texts | Opener, follow-ups #1 and #3 name the business; **follow-up #2 did not** (fix prepared) | `followup-sequence.js` `followupText` |
| Opt-out instructions in texts | **No message ever includes "Reply STOP"**; campaign/TFV descriptions say conversations include it | grep of `brain.js`, `voice-texter-background.js`, `followup-sequence.js`, `twilio-sms.js` |
| Web-form SMS consent | `index.html` discloses texting + rates + STOP. **`plumbing.html`, `hvac.html` and other trade pages say only "email or call"**, yet the same `tool-request` form triggers an SMS in `submission-created.js` | site files |
| Privacy policy | Has SMS section (own-request only, rates, STOP/HELP, no bulk/lists) | `site/privacy.html` |
| Terms | No SMS program terms; pricing/guarantee text outdated ($29/tool, no setup fee, time-saved guarantee) vs homepage ($1,000 + $297/mo, book-a-job guarantee) | `site/terms.html` |

## 4. First-customer onboarding requirements

The existing campaign **cannot** be used for a contractor. Choose one model (Jacob decision):

- **A. ISV under Trade Toolsmith's account (Twilio's documented model):** Trade Toolsmith needs a Primary Business Profile (requires an EIN; current profiles are sole-proprietor/starter). Then per contractor: Secondary Customer Profile → Low-Volume Standard brand → campaign → dedicated Messaging Service → dedicated local number.
- **B. Contractor's own Twilio account:** contractor registers its own brand/campaign; Trade Toolsmith operates it. No Trade Toolsmith EIN needed; more setup per customer.
- **C. Toll-free number verified with the contractor's business info:** no brand/campaign fee; 3–5 business day review; toll-free instead of local caller ID.

Official cost/time estimates (Twilio docs, may change): local number $1.15/mo; toll-free $2.15/mo; SMS $0.0083/segment + carrier fees; brand ~$4–4.50 one-time (Sole Prop) / higher for Standard; campaign vetting $15 + $1.50–$10/mo; A2P vetting up to 5–10 business days; toll-free 3–5 business days.

**Checklist per contractor (before SMS goes live):**
1. Legal business name, EIN, address, website, contact — must match public records.
2. Website with privacy policy containing SMS wording (or a Trade Toolsmith-hosted page for them).
3. Dedicated number registered to *their* brand/campaign (or verified toll-free).
4. Campaign/TFV description + samples that match actual texts (opener, AI replies, up to 3 follow-ups), naming their business.
5. Voice greeting that says the caller will be texted (current default does).
6. Carrier conditional forwarding (no-answer/busy only) to the Twilio number; verify an answered call does **not** trigger a text.
7. One live test from an authorized handset: missed call → text delivered → reply → AI reply → STOP.

## 5. Required corrections (genuine P0/P1 only)

Update 2026-12-14: #1–#3 prepared on `release/compliance-fixes`, not deployed (see `LAUNCH_READINESS.md`).

| # | Pri | Problem | Affected | Smallest safe correction | Approval | Verification |
|---|---|---|---|---|---|---|
| 1 | P0 | Trade pages collect phone with "email or call" consent only, then the form auto-texts the lead | `site/*.html` trade pages (incl. `plumbing.html`, `hvac.html`); `submission-created.js` | Replace that one sentence with the `index.html` sentence (wording below). No other page changes | Website edit + deploy | grep: every page with `name="tool-request"` + phone field contains "reply STOP"; render check |
| 2 | P1 | Texts never include opt-out instructions, though registrations claim they do | `voice-texter-background.js` (first text of a conversation) | Append ` Reply STOP to opt out.` to the first outbound text of each new conversation only (non-AI code; AI output untouched) | Code + deploy | New mocked test asserts first text ends with STOP line and later texts do not |
| 3 | P1 | Follow-up #2 doesn't name the business (#3 already does — corrected 2026-12-14) | `followup-sequence.js` `followupText` | Add business name to touch 2 | Code + deploy | Mocked test asserts all 3 touches contain `business_name` |
| 4 | P1 | No registration path for a real contractor | Twilio Trust Hub / A2P | Pick model A, B or C (section 4) and register the first contractor | Jacob decision + registration | Brand/campaign or TFV approved in API |
| 5 | P1 | Account-level 30002/90010 rejections | Twilio account | Wait for ticket #30696624; no retries/tests meanwhile | Twilio | Ticket confirms cause + removal; then live matrix |

Recommended wording for #1 (from `site/index.html`): "By continuing, you agree we may email, call, or text you about your request. Message and data rates may apply for texts; reply STOP to opt out anytime."

**P2 (not launch-blocking, logged):** +13183746366 attached to a 1-number Sole Prop campaign (support line SMS may be filtered — 30034 seen in history, per-number attribution unconfirmed); old test number +18556795203 still mapped to the demo client; terms page outdated pricing and no SMS terms; Twilio's form guidance prefers an unchecked SMS consent checkbox + HELP instructions; no automated tests for duplicate-SMS suppression, sender identity or loop prevention; `sms-status.js` does not alert on 30002/90010.

## 6. Jacob action items (max 5)

1. Watch jacob@tradetoolsmith.com for Twilio's reply on #30696624 and tell Devin.
2. Approve (or decline) corrections #1–#3 as one small deploy.
3. Choose the contractor onboarding model (A/B/C); for A, confirm whether Trade Toolsmith has or will get an EIN.
4. Provide a real business line with carrier conditional forwarding for the 2 answered-call tests.
5. Decide when to lift the temporary pause on the "Hot water heater out" test thread.

## 7. Exact remaining Gate 2 work

1. Twilio confirms restriction cause and removal (#30696624).
2. Verify account/sender status in API.
3. Rerun all 15 live scenarios on deployed code from authorized handsets (normal x5, repeat x2, after-hours x2, two-way x1, answered x2, duplicate x2, STOP x1), recording Call/Message SIDs, delivery status and latency.
4. Confirm the 3 deployed fixes with real Twilio events.
5. Update `LAUNCH_READINESS.md`. Gate 2 is **not certified**; Gate 3 not started.

Mocked verification (2026-12-14, `master`, no live sends): `check-js` pass; gap suite **30/30**; G4.1/G4.2 live-webhook STOP checks skipped by design. Raw log: `/home/ubuntu/gate2-backups/twilio-readiness-tests.log`.

## 8. DRAFT — A2P campaign update (NOT submitted; needs Jacob's authorization)
Campaign `QE2c6890da8086d771620e9b13fadeba0b` (Sole Proprietor, VERIFIED). Its current message flow quotes the implied-consent homepage sentence that release `d53ea4d` removes, and it does not describe automatic missed-call texts. Proposed replacement text:

**Description:** One-to-one conversational customer-service messaging for Trade Toolsmith. We reply to people who text our business number first, and we text people who explicitly asked us to (via an unchecked opt-in checkbox on our website form, or verbally during a live phone call with the owner). No bulk messaging, marketing blasts, or purchased/scraped lists. Automatic texts to callers who did not opt in are not sent.

**Message flow:** Recipients opt in through three paths.
(1) INBOUND FIRST TEXT: the recipient texts our business number first. We reply only within that conversation.
(2) WEBSITE CHECKBOX: the request form at https://tradetoolsmith.com/#start (and the same form on each trade page) collects a mobile number. Next to it is an optional checkbox that is unchecked by default: "Text me about my request. I agree Trade Toolsmith may send text messages about my request to the mobile number above. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Consent is not a condition of purchase." The checkbox links to https://tradetoolsmith.com/privacy.html and https://tradetoolsmith.com/terms.html. We send texts only if the box is checked; unchecked submissions receive email only. Each submission, including the checkbox value and timestamp, is retained in our form records.
(3) VERBAL CONSENT DURING A LIVE CALL: during a phone conversation with the owner, the recipient gives their mobile number and agrees to a follow-up text.
In all paths, the first message identifies Trade Toolsmith and ends with "Reply STOP to opt out." STOP, HELP and START are honored.

**Sample messages:**
1. "Hi Sam, it's Jacob from Trade Toolsmith — just read your note about missed calls. Your plan is already being drafted. Quick question: roughly what percentage of calls do you miss on a busy day? Reply STOP to opt out." (website checkbox path; matches `submission-created.js`)
2. "Hi, this is Jacob with Trade Toolsmith following up on our phone conversation — here is the info you asked for: tradetoolsmith.com Reply STOP to opt out." (verbal path; unchanged)

**Open before submitting:** whether automatic missed-call texts can ever be added, and with what opt-in (asked in ticket #30696624). Whether a Sole Proprietor campaign can be edited in place or needs re-vetting or a new campaign. The opt-in screenshot to attach (from the deployed page, after the release is approved).

## 9. Option C — first-customer toll-free verification checklist (NOT submitted; no number purchased)
Model: Trade Toolsmith buys a toll-free number in its account. A toll-free verification lists the **contractor's** business, and the number sends that contractor's customer-service texts. Ticket #30696624 asks Twilio to confirm this is allowed under our account. Do not submit until Twilio confirms and Jacob authorizes.

Collect from the contractor (actual records, not placeholders):
- [ ] Legal business name, exactly as registered (state filing or IRS)
- [ ] Business registration number (EIN) and its issuing country. Confirm with Twilio whether this is required for our submission type.
- [ ] Physical business address (no PO box)
- [ ] Business website URL showing the business name and services, with a privacy policy that states mobile numbers and opt-in data are not shared or sold for marketing
- [ ] Authorized contact: name, title, email, phone
- [ ] Written authorization from the contractor for Trade Toolsmith to register and send texts on its behalf
- [ ] How the contractor's customers opt in: (a) the customer texts first, and/or (b) a checkbox on the contractor's own form using the section 8 wording with the contractor's name. No missed-call texts unless Twilio confirms a basis.
- [ ] Opt-in proof: a public URL or screenshot of the contractor's form with the checkbox, or a description of the text-first flow
- [ ] Use case category: Customer Care / account notifications (conversational replies, scheduling follow-ups)
- [ ] Two production sample messages naming the contractor and ending with "Reply STOP to opt out."
- [ ] Estimated monthly message volume
- [ ] Confirmation that the contractor's business line forwards only unanswered calls (needed for the answered-call Gate 2 tests)

Trade Toolsmith side, after authorization:
- [ ] Buy a toll-free number (cost per Twilio pricing at the time)
- [ ] Create the client record with `twilio_number` set to the toll-free number, `missed_call_sms` absent (off), and the owner phone and email
- [ ] Submit the verification; review typically takes 3–5 business days
- [ ] Before any live message: verification status `TWILIO_APPROVED`, number on the account, and webhook URLs pointing at production
