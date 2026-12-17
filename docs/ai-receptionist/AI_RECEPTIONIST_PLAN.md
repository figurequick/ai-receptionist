# Trade Toolsmith — AI Receptionist Execution Plan

**Goal:** every missed call to a contractor is answered by an AI voice receptionist that collects the job details and address, flags emergencies, puts the lead on the board, alerts the owner, and asks "Can I text you a confirmation?" (verbal consent recorded).

**Status:** plan only. Nothing is built or deployed until Jacob approves. Building this lifts two standing rules for this project only: stabilization mode's "no new features" and "leave the AI code alone."

---

## 1. Summary

| Item | Value |
|---|---|
| Build | 10 working days (2 weeks) |
| Paid pilot | weeks 3–4, 3–5 local contractors |
| Launch | week 5 |
| One-time cash cost | about $50–150 (test minutes, numbers, demo assets) |
| Running cost per client | about $8–30/mo (80–300 AI minutes) |
| Proposed price | $149 / $249 / $349 per month |
| Gross margin | about 85–95% |
| 60-day target | 10 paying clients, about $1,500–2,500 MRR |

## 2. Product definition

**Call flow (forwarded missed call):**
1. "Hi, thanks for calling {Business}. This is {Business}'s virtual assistant. This call may be recorded." (AI and recording disclosure)
2. Asks what's going on and classifies it: emergency / service request / quote / existing job / spam / wrong number.
3. Emergency (gas smell, active flooding, no heat in freezing weather, sparking, sewage backup): safety line first ("If you smell gas, leave the house and call 911 or the gas company"), then transfers to the owner's cell. If the owner doesn't answer, the owner gets a voice call, a text and an email right away.
4. Non-emergency: collects name, job, address (read back to confirm), best callback time and preferred contact.
5. Consent: "Can I text you a confirmation from {Business}? Reply STOP anytime." Yes → consent saved (call ID, timestamp, script version, transcript excerpt) → confirmation text with business name and STOP.
6. Close: "I've sent this to {Owner}. They'll call you back shortly."

**After the call (within 60 s):** lead card on the board (name, phone, job, address, urgency, summary, recording link, transcript), owner alert (text + email; voice call for emergencies), consent record, and the existing reminder/escalation if the owner doesn't acknowledge.

**Not in v1:** calendar booking, payments, Spanish, outbound calling. These are v2 candidates after the pilot.

## 3. Architecture (Option A, recommended)

| Layer | Choice | Why |
|---|---|---|
| Phone numbers | Existing Twilio numbers | Already owned and registered |
| Voice AI | Retell AI (Vapi as backup vendor) | Natural turn-taking, sub-second responses, no server for us to run |
| Model | Claude Haiku (same family as the current text AI) | Same tone as texts; low cost |
| Lead intake | New Netlify function `voice-agent-webhook.js` | Writes to the existing board, alerts and consent store |
| Fallback | Twilio fallback URL → today's press-2 / voicemail flow | If the AI vendor is down, calls are still captured |
| Monitoring | Existing health check, UptimeRobot, ops-watchdog | Already running |

Vendor details to confirm on day 1 (from Retell's documentation, not yet tested by us): Twilio number connection method (SIP trunk), signed post-call webhook with extracted fields, live transfer, recording storage and retention settings.

Rejected for v1: Twilio ConversationRelay (needs a new always-on WebSocket server; 1–2 weeks longer) and a multi-turn press/Gather loop (2–4 s pauses per turn sound robotic).

## 4. Timeline

| Day | Work | Exit criteria |
|---|---|---|
| 0 | Approvals: plan, pricing, Retell account in Jacob's name, budget cap | Written go from Jacob |
| 1 | Retell staging agent; connect demo line 318-515-8267 only; confirm vendor capabilities | Test call reaches the AI |
| 2–3 | Call script and prompt v1; emergency rules; field extraction schema; disclosures | 10 scripted calls complete correctly |
| 3–4 | `voice-agent-webhook.js`: signature check, idempotency on call ID, board write, owner alerts, consent record, confirmation text | Unit + mocked tests pass |
| 5 | Fallback URL, emergency transfer, owner-not-answering escalation, spam/wrong-number handling | Failover test passes with the vendor disabled |
| 6–7 | QA: 50-scenario call matrix (below), latency and accuracy measurement, fixes | All exit thresholds met |
| 8 | Security and compliance review; regression of the existing suite (97 checks) | No open critical issues |
| 9 | Demo line live on staging; homepage and pricing copy; 60-second demo video; one-pager; onboarding checklist (carrier forwarding codes) | Demo call works end to end on video |
| 10 | Production deploy (only with Jacob's explicit go); rollback rehearsed | Post-deploy smoke calls pass |
| Weeks 3–4 | Paid pilot with 3–5 local contractors at founding price | Weekly metrics report |
| Week 5 | Go/no-go on broad launch from pilot data | Decision recorded |

## 5. QA matrix (50 scenarios, run by phone on the demo line)

- Emergencies: gas, flooding, no heat in freezing weather, sparking panel, sewage, "it's not urgent but…" (10)
- Normal requests across plumbing, HVAC, electrical, roofing; quotes; existing customers (12)
- Hard audio: speakerphone, background noise, heavy accent, mumbled address, unit numbers (8)
- Behavior: hangs up mid-call, asks for a human, asks price, asks if it's a robot, gives a fake address, silence (10)
- Consent: yes, no, "maybe," STOP-listed caller, landline caller (5)
- Abuse: spam/robocall, telemarketer, prompt-injection attempts (5)

**Exit thresholds:** 100% of emergencies transferred or escalated; ≥90% of complete leads (name + job + address) correct; owner alert ≤60 s after hang-up; median AI response ≤1.2 s; 0 texts sent without a recorded yes; 0 duplicate leads; fallback captures 100% of calls with the vendor disabled.

## 6. Costs

**One-time**

| Item | Cost |
|---|---|
| QA and demo test minutes (about 500 min at about $0.10) | about $50 |
| Extra test number (optional) | $1.15/mo |
| Demo video, one-pager | $0 (built in-house) |
| Engineering | Devin build time for about 2 weeks; no outside contractors |
| **Total cash** | **about $50–150** |

**Per client per month**

| Item | Light (40 calls × 2 min) | Heavy (150 calls × 2 min) |
|---|---|---|
| AI voice (about $0.07–0.12/min: Retell infra $0.055, model, voice) | $6–10 | $21–36 |
| Twilio inbound ($0.0085/min local) | $0.70 | $2.55 |
| Number | $1.15 | $1.15 |
| Confirmation and alert texts | $1–2 | $3–5 |
| **Total** | **about $9–14** | **about $28–45** |

## 7. Pricing (proposal)

| Plan | Price | Included |
|---|---|---|
| Starter | $149/mo | AI answers missed calls (up to 150 min), lead board, owner alerts, confirmation texts |
| Pro | $249/mo | Up to 400 min, emergency live transfer, instant form response, quote calculator |
| Pro Plus | $349/mo | Up to 800 min, multiple numbers or locations, weekly lead report |

Setup: $0–299 (waived for pilot clients). Guarantee: cancel anytime in the first 30 days if it doesn't capture a job. Overage: $0.25/min. Market range for comparison: $109–347/mo for AI receptionists, $49–129/mo for self-serve text-back apps.

## 8. Compliance and security gates

- **AI and recording disclosure** in the first sentence (covers all-party-consent states).
- **Text consent:** verbal yes recorded with call ID, timestamp and script version; first text names the business and includes STOP; STOP list checked before any text.
- **Twilio registration:** confirmation texts described in the A2P campaign and toll-free records (the press-2 verbal consent wording already covers this; confirm with ticket #30696624).
- **No marketing on the call or in texts.** Service only.
- **Webhook security:** signature verification, idempotency on call ID, secrets only in Netlify env.
- **Data:** recordings and transcripts retained 90 days (configurable), owner-only board access, client can request deletion.
- **Emergency safety:** fixed safety script; the AI never tells a caller a dangerous situation is safe.

## 9. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Twilio account-level SMS blocking (errors 90010/30002) continues | Confirmation texts and owner text alerts fail | Owner alerts also go by email and voice call; push ticket #30696624; voice answering is unaffected |
| AI vendor outage | Calls not answered by AI | Twilio fallback URL to today's press-2/voicemail flow |
| AI mishandles an emergency | Safety and liability | Hard-coded emergency rules, transfer first, 10 emergency QA cases at 100% |
| Wrong address captured | Wasted trip | Read-back confirmation, recording link on the lead card |
| Contractor's carrier forwarding misconfigured | Calls never reach the AI | Onboarding test call during setup; daily call-volume check |
| Low willingness to pay at these prices | Slow sales | Pilot at founding price, measure booked jobs, adjust in week 5 |

## 10. Sales and launch plan

1. **Weeks 2–3:** 10 local contacts a day (Monroe/West Monroe trades), in person or by phone, using the live demo line: "Call this number and pretend you have a leak."
2. **Pilot offer:** first 5 clients at $99/mo for 3 months, no setup fee, in exchange for weekly feedback and a testimonial.
3. **Week 5:** move to standard pricing; add case-study numbers (calls answered, leads, jobs booked) to the homepage.

## 11. KPIs (weekly)

Calls answered by AI · complete-lead rate · emergencies flagged and owner reached · owner callback time · text consent yes-rate · jobs booked per client (reported by owner) · AI cost per client · churn · MRR.

## 12. Decisions needed from Jacob

1. Approve this plan and lift the two rules (no new features, leave AI code alone) for this project.
2. Approve Retell as the vendor and create the account in your name (card on file; set a monthly spend cap, e.g. $50 during build).
3. Approve the pricing in section 7 or give your numbers.
4. Production deploy stays gated on your explicit go (day 10).
