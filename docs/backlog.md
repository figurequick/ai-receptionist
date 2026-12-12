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
9. Reply-window optimization + per-client learning (tier 3)
10. Case-study capture after first customer volume
