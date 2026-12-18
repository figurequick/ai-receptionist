# Launch phases — controlled rollout plan (2026-12-12)

Per reliability best practice: never launch all at once. Good news — the architecture makes
big-bang launches impossible: every client is their own phone number, forwarded individually,
onboarded one at a time. Rollout is gradual by construction. What this document adds is the
formal phase structure with explicit PROMOTION GATES — the criteria that must hold before
moving to the next phase.

## PHASE 1 — Internal testing ✅ COMPLETE
- Demo line (+1 855 679-5203) runs the full production brain on real carrier traffic
- 9-scenario QA matrix passed live (qa-audit-plan.md evidence)
- Brain regression suite: 35/35 judges passing, baseline locked
- Reliability layers deployed: dedup, fallbacks, reconciliation, monitoring, watchdog
Gate to exit Phase 1: PASSED — all evidence in qa-audit-plan.md.

## PHASE 2 — Closed beta (first 1–2 friendly customers) — CURRENT TARGET
Friendly = relationship-based, forgiving, feedback-willing (the founding customers from
outreach-playbook.md). Terms already aligned: deferred setup, founding pricing.
Operating procedure per beta customer:
- Hypercare week per onboarding-manual.md (day 0 install, daily checks)
- Jacob manually reviews the ops dashboard EVERY morning during beta (not just alerts)
- Every conversation transcript read end-to-end for the first 2 weeks — the brain's real-world
  behavior is the feedback source for prompt iterations (verified through the regression suite before shipping)
- Weekly 15-min feedback call with the owner: what felt off, what impressed
PROMOTION GATE to Phase 3 — all must hold for 2 consecutive weeks:
  1. Zero carrier-filtering alerts (30032/30034/30035) for their traffic
  2. No missed-event gaps found by the reconcile cron
  3. At least 1 real booked job attributable to the system (the core promise, proven once)
  4. Owner would be willing to be a reference (asked directly)

## PHASE 3 — Open beta (customers 3–10)
- Standard onboarding, hypercare week still mandatory
- Dashboard review drops to alert-driven + weekly scan
- Per-client expected-volume baselines activate here (backlog item #1 — enough data exists)
- Prompt iterations continue but ship only via regression-suite verification
PROMOTION GATE to Phase 4:
  1. Churn < 1 in first 5 customers through 30 days (the guarantee window)
  2. Booked-job attribution working across majority of clients
  3. Ops burden sustainable: alerts actionable, no daily manual review needed

## PHASE 4 — General availability
- Self-serve-ish onboarding (documented playbook executable by a hire)
- Volume scaling review: Twilio spend, Anthropic costs per client, margin check
- Reconsider deferred architectural items (multi-carrier, backlog #4–7)

## Rollback plan (every phase)
Any severe failure mode (filtering, brain misbehavior, complaint): the client-side kill switch
is trivially simple — customer stops forwarding missed calls, system goes inert instantly,
no uninstall, no residual behavior. Documented in onboarding-manual.md.
