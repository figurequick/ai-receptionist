# Production Cutover Checklist — Modern Backend

**Status:** STAGING VERIFIED; CUTOVER NOT AUTHORIZED

## Must pass before cutover

- [x] Isolated API staging project exists.
- [x] Modern deploy contains 38 functions.
- [x] Modern deploy contains 9 schedules.
- [x] Health endpoint returns 200 and `{"ok":true}`.
- [x] Monitor returns 200 and `ALL SYSTEMS NOMINAL`.
- [x] Public stats returns 200.
- [x] 38/38 modern compatibility wrappers import.
- [x] 78/78 backend regression tests pass.
- [x] JavaScript syntax check passes.
- [x] Unsigned Twilio requests return 403.
- [x] Unsigned Retell requests return 401.
- [x] Invalid board token returns 403.
- [x] Invalid activation method returns 405.
- [x] Signed isolated Twilio voice, SMS, and Retell tests execute.
- [x] Production project link and config remain unchanged.
- [x] Production deploy remains `6b2965c9e84e19efb5af526d` until cutover.
- [ ] Owner authorizes a maintenance window.
- [ ] Provider endpoints are changed one at a time.
- [ ] Synthetic provider replay passes with real provider staging accounts.
- [ ] Physical phone/SMS test passes.
- [ ] Production form test passes.
- [ ] Jobber OAuth integration is implemented and tested.
- [ ] Zoho workflow integration is implemented and tested.
- [ ] Rollback drill is completed.

## Controlled cutover order

1. Record production deploy ID and export/backup state.
2. Route only Netlify form submission to the new API; verify one QA lead.
3. Route Retell analyzed-call webhook; verify one signed staging-style event.
4. Route Twilio SMS and voice webhooks; verify one physical call/text.
5. Route Stripe webhook; verify a test-mode event.
6. Enable schedules one by one; verify each execution.
7. Keep old production endpoints available for rollback.
8. Deploy the approved static homepage only after backend parity is accepted.

## Rollback trigger

Rollback immediately if any of the following occurs:

- Health or monitor is non-200.
- A signed webhook receives 5xx or fails authentication unexpectedly.
- Lead persistence, owner alert, SMS, or board state differs from baseline.
- A duplicate event is processed.
- Schedules fail or double-run.
- Real customer notification is sent unexpectedly.

## Rollback procedure

1. Restore the previous provider webhook URL.
2. Restore production deploy `6b2965c9e84e19efb5af526d`.
3. Stop the cutover.
4. Keep all records and logs.
5. Disable any newly enabled schedule.
6. Record affected request IDs, timestamps, and redacted customer references.

## Current verdict

**STAGING VERIFIED; PRODUCTION CUTOVER NOT PERFORMED**
