# Staged Modern Netlify Runtime Migration Runbook

## Purpose

Remove the Lambda compatibility 4 KB environment-variable limit without changing
production behavior, integrations, routes, schedules, or the approved homepage.

## Non-negotiable invariants

- Production remains on its known-good deploy until the modern preview passes.
- All 38 legacy endpoints remain available at the same URLs.
- All 9 existing schedules keep the same cadence.
- Jobber and Zoho credentials remain intact and scoped for future/current backend use.
- Twilio, Retell, Stripe, Resend, blobs, and owner alerts retain their existing behavior.
- No static-only deploy is promoted while functions are absent.
- Rollback target is the currently published deploy ID.

## Current evidence

- Function inventory: `FUNCTION_INVENTORY.json`
- Legacy function suite: `legacy-function-tests.log`
- Modern wrappers: 38 of 38
- Modern build bundles: 38 of 38
- Isolated modern draft: `6b2afc282a401cf5bbcf44bb`
- Isolated draft functions: 38
- Isolated draft schedules: 9
- Netlify Dev health smoke: HTTP 200, `{"ok":true}`
- Netlify Dev monitor smoke: HTTP 200, `ALL SYSTEMS NOMINAL`

## Architecture

The legacy CommonJS handlers remain the source of business behavior. Each modern
`.mjs` endpoint wraps its exact handler with `@netlify/aws-lambda-compat`, preserving
the existing event/response contract while running on the current Netlify runtime.
This is a compatibility migration, not a rewrite.

## Migration phases

### Phase 1 — static and compatibility verification

```bash
npm test -- modern
npx netlify-cli functions:build --src netlify/functions-modern
```

Required:

- Every modern wrapper imports.
- Legacy and modern function-name sets are identical.
- Health response is unchanged.
- All 78 legacy business tests pass.
- A separate Netlify draft shows 38 functions and 9 schedules.

### Phase 2 — integration replay

Run against isolated staging data and non-customer test identities:

1. Twilio voice webhook signatures, routing, and fallback.
2. Retell call analysis, persistence, alert, and deduplication.
3. SMS inbound, STOP, handoff, and delivery callback.
4. Form submission and owner alert.
5. Lead board read and outcome update.
6. Stripe webhook validation.
7. Scheduled function direct invocation.
8. Netlify Blobs backup/read/restore.

Do not use real customer numbers or live financial transactions.

### Phase 3 — shadow deploy

1. Deploy with `netlify.modern.toml` to a separate backend/site.
2. Keep production provider webhooks on the legacy site.
3. Replay captured/synthetic events to the modern endpoints.
4. Compare response status, body, stored state, alerts, and side effects.
5. Record mismatches and stop on any production-flow difference.

### Phase 4 — controlled cutover

1. Set a short maintenance/change window.
2. Record the current production deploy ID and export/backup state.
3. Move one provider at a time:
   - Forms first
   - Retell webhook
   - Twilio voice/SMS
   - Stripe
   - schedules
4. Verify each provider before moving the next.
5. Keep the legacy endpoints available for rollback.

### Phase 5 — homepage deploy

Only after the backend modern-runtime cutover passes:

1. Deploy the approved static homepage.
2. Verify form registration/POST behavior.
3. Verify the existing `tool-request` workflow and owner alerts.
4. Verify health, monitor, demo line, board, and analytics.
5. Run production smoke checks.

## Rollback

If any provider or function differs from the legacy baseline:

1. Restore the previous provider webhook URL.
2. Restore the prior production deploy.
3. Stop the cutover; do not modify data or customer records further.
4. Re-enable the previously published deploy's schedules.
5. Record the failure, request IDs, timestamps, and affected customer/test identity.

## Required production approval

Production traffic may not move until the owner approves:

- Final staging test report
- Provider webhook cutover
- Maintenance window
- Rollback target
- First production QA submission
- First production demo call

## Jobber and Zoho

Credentials remain present, reserved, and untouched. Current repository search shows
no executable Jobber or Zoho integration, so this migration does not claim those
integrations are live. A separate provider integration phase must implement OAuth,
tenant-scoped tokens, refresh, authorization, rate limits, and customer isolation
before any production Jobber/Zoho workflow is enabled.
