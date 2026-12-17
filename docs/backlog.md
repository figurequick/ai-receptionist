# Product backlog — prioritized, not urgent

## Monitoring & alerting (from reliability guide audit, 2026-12-12)

1. **Per-client expected-volume alerting** — learn each client's normal inbound event baseline from real traffic; alert when a client-specific day deviates sharply (vs. the current day-over-day canary). BLOCKED ON: real traffic existing — there is no normal to learn yet. Trigger: after first paying client has 2+ weeks of live volume.
2. **AI timeout-count alert** — distinct counter for think() calls that specifically time out (vs. other API errors), with its own watchdog threshold. Current coverage is indirect (latency avg >8s + error rate >25%). Low priority at current volume.
3. **True carrier drop-rate alerting** — watchdog rule on delivered/(delivered+undelivered) ratio once delivery-receipt data accumulates; today only filtering error codes alert. Trigger: after ~1 week of real delivery data shows what a healthy ratio looks like.

## Deferred architectural items (documented decisions)

4. **Multi-carrier redundancy** — second provider with failover. Revisit at ~$3k MRR. See product-manual reliability section.
5. **Sub-100ms convo race residual** — distributed lock impossible (blobs have no CAS, verified). Revisit only if a real incident traces here.
6. **Hypercare-week automation** — onboarding checklist is manual; automate day-1/3/7 check-ins once onboarding volume justifies.
7. **Per-client alert routing** — ops alerts currently all go to Jacob. When clients mature, split: client-facing alerts (their leads) vs ops alerts (system health) — client-facing already exists per-conversation; this is about digest/configurability.

## Growth backlog (carried)

8. AI-written follow-ups (tier 2 followup optimization)
9. Reply-window optimization + per-client learning (tier 3) — EXTENDED: conversation-outcome
   feedback loop (correlate brain behavior with owner-marked booked/lost outcomes — the ground
   truth quality signal). Trigger: ~50+ marked outcomes exist.
10. Case-study capture after first customer volume

## MLOps scale upgrades (deferred 2026-12-12, triggers explicit)

11. **Per-client prompt pinning with staged rollout** — true canary: new PROMPT_VERSION activates
    on demo line + one client, promotes fleet-wide after clean days. Trigger: 3+ paying clients live.
12. **LLM-as-judge production sampling** — weekly automation reads random sample of real convos,
    scores helpfulness/qualification/tone with a strong model, trends over time. Catches quality rot
    heuristics miss. Trigger: real conversation volume exists (10+ convos/week).
13. **Eval-before-finetune pipeline** — regression suite becomes eval harness, conversation corpus
    becomes training data. Trigger: fine-tuning ever seriously considered (volume + cost pressure).
14. **GitHub Actions CI** — full push-to-deploy pipeline. Trigger: second engineer/operator joins.
15. **Calendar/availability booking automation** — real-time availability, automatic calendar
    booking from text conversation, optionally deposit collection via SMS (Stripe infra exists).
    Trigger: a live client explicitly asks for calendar booking during onboarding/hypercare,
    or maintains a real digital calendar. NOT before — most beachhead shops run on memory,
    and booking into a nonexistent calendar books nothing.
17. **Ecosystem integrations** — the "layer on top" play: QuickBooks/Square job export,
    Google Business Profile deep-link (review flow exists; direct GBP messaging integration
    is the upgrade), CallRail passthrough formalization. Trigger: first client asks "does it
    connect to X" during onboarding — capture the specific X, build only that. Integration
    breadth before demand is how startups die of a thousand API maintenance cuts.
16. **Smart routing / multi-tech dispatch** — closest-tech assignment. Trigger: a client with
    20+ trucks or multiple dedicated techs signs on. Above beachhead segment by design.

## Completed (remove on next review)
- Automated weekly blob backup — DONE 2026-12-12 (data-backup cron, 4-week retention)

18. **Per-customer heartbeat monitoring** — TRIGGER: after customer 1 onboarding completes.
   Each paying customer's line gets individual health tracking (activity detection or test ping);
   Jacob is alerted if a paying customer's number goes dark — aggregate system metrics cannot
   catch a single customer's misconfiguration or carrier breakage. Sized small.
