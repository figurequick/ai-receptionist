# Modern Runtime Migration Checklist

- [x] Inventoried 38 functions, endpoints, and 9 schedules.
- [x] Created exact modern compatibility wrappers for all 38 functions.
- [x] Built all 38 modern function bundles.
- [x] Verified all modern wrappers import.
- [x] Verified the health handler preserves HTTP 200 and response body.
- [x] Ran the 78-test business regression suite with 0 failures.
- [x] Created an isolated modern Netlify draft with 38 functions and 9 schedules.
- [x] Verified Netlify Dev health and monitor endpoints.
- [x] Restored production Netlify config and production project link.
- [x] Preserved all Jobber and Zoho variables.
- [ ] Run integration replay against isolated data.
- [ ] Verify all provider responses and persisted state.
- [ ] Obtain production webhook cutover approval.
- [ ] Execute controlled provider-by-provider cutover.
- [ ] Run production smoke tests.
- [ ] Lock and record the new production deploy.

No item above that is unchecked is a PASS.
