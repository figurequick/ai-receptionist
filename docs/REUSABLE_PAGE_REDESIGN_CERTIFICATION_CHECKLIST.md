# Reusable Page Redesign Certification Checklist

Use this process for every future page redesign. Copy this file to the release
evidence directory, replace bracketed fields, and preserve all evidence. The page is
not certifiable merely because it looks correct.

## 0. Release identity

- Page:
- Approved design reference:
- Release branch:
- Base branch:
- Source commit:
- Generated artifact:
- Preview URL:
- Netlify deploy ID:
- Deployment timestamp:
- Tester:
- Independent automated recheck:

## 1. Design and scope lock

- [ ] Approved appearance, copy, layout, colors, typography, images, and icons match
  the signed-off reference.
- [ ] Only documented nonvisual technical corrections were made.
- [ ] Every requested correction has an owner and approval record.
- [ ] No unrelated files or business decisions changed.
- [ ] No production deployment, merge, DNS change, routing change, or ad activation
  occurred during certification.

## 2. Repository and artifact integrity

- [ ] Working tree state is recorded; unrelated changes are preserved.
- [ ] Source template and generated page are compared with the actual build process.
- [ ] Full site build passes.
- [ ] JavaScript and function syntax checks pass.
- [ ] The release candidate is committed and pushed.
- [ ] Preview is built from the exact release commit.
- [ ] Preview title/content/hash identifies the expected artifact.
- [ ] Build, CSP, headers, redirects, and form definitions produce no deployment error.

Evidence: commit SHA, build log, deploy ID, HTTP headers, source/generated hashes.

## 3. Required automation

Commands for this repository:

```bash
npm run test:redesign
PREVIEW_URL=https://<preview-host> npm run test:redesign:preview
```

For each new page, extend the automated page suite before using it as evidence.

- [ ] Desktop and mobile page identity is correct.
- [ ] Required external and local assets load.
- [ ] No browser runtime, CSP, or console errors occur.
- [ ] Required links and in-page anchors resolve.
- [ ] Page-specific interactions are tested.
- [ ] Required form payloads are intercepted and validated without external sends.
- [ ] Keyboard interactions are automated where possible.
- [ ] Responsive layout is tested at 390, 768, 1440, and 1920 px.
- [ ] 320 px reflow is tested.
- [ ] Reduced-motion behavior is tested.
- [ ] Sticky/fixed controls do not obscure content or forms.

## 4. Forms and lead processing

Test each form independently.

- [ ] Netlify recognizes the expected form name and fields.
- [ ] Method, action, honeypot, and hidden attribution fields are correct.
- [ ] Blank, invalid, short, long, and valid values behave correctly.
- [ ] Failed network submissions show a clear retry state.
- [ ] A uniquely tagged QA submission is made only in an approved preview.
- [ ] Exactly one Netlify submission is created.
- [ ] The thank-you redirect is correct.
- [ ] Submission processing receives exactly one workflow event.
- [ ] Owner alerts route correctly.
- [ ] Duplicate processing is prevented and rechecked.
- [ ] No unwanted real-customer SMS, email, plan, or sales automation fires.
- [ ] Real submission IDs and redacted webhook/alert evidence are recorded.

Record per form:

```text
FORM LOCATION:
QA IDENTIFIER:
SUBMISSION TIME:
NETLIFY SUBMISSION ID:
HTTP RESULT:
REDIRECT RESULT:
WEBHOOK RESULT:
OWNER ALERT RESULT:
DUPLICATE CHECK:
STATUS:
```

## 5. Functional behavior

- [ ] Every navigation, CTA, phone, legal, demo, pricing, and form control is exercised.
- [ ] Calculators, tabs, accordions, filters, media, and other page-specific
  interactions are tested at minimum, representative, and maximum values.
- [ ] Empty, error, loading, duplicate, and success states are tested.
- [ ] Integration destinations use the approved production or preview system.
- [ ] Existing routing and backend behavior remains unchanged.
- [ ] Backend regression tests relevant to the page pass.

## 6. Analytics and conversions

Use approved providers only.

- [ ] Consent behavior is verified.
- [ ] Page-view behavior is verified in a safe test mode.
- [ ] Every important CTA has a stable `data-cta` value.
- [ ] CTA click event and attribution fields are observed.
- [ ] Demo/sales phone clicks are measured separately.
- [ ] Calculator use, FAQ use, form start, validation failure, submit attempt,
  submit failure, and successful lead are measured.
- [ ] UTM and click identifiers are copied into the submission.
- [ ] Browser/server conversion deduplication uses the same event ID.
- [ ] No synthetic production conversion is sent.

Record each event:

```text
EVENT:
TRIGGER:
DESTINATION:
PARAMETERS:
DEDUP KEY:
SAFE TEST RESULT:
EVIDENCE:
STATUS:
```

## 7. SEO

- [ ] Title is unique and approved.
- [ ] Meta description exists and matches actual claims.
- [ ] Canonical URL is correct.
- [ ] Favicon and touch icon exist.
- [ ] Open Graph and Twitter metadata are correct.
- [ ] Structured data is valid and contains only approved facts.
- [ ] Robots/indexing behavior is intended.
- [ ] Internal links, legal pages, sitemap, and 404 behavior remain valid.

## 8. Accessibility

- [ ] Automated WCAG 2.1 A/AA scan is run and saved.
- [ ] Every failure is fixed or recorded as an approval/design blocker.
- [ ] Automated results are not described as full WCAG certification.
- [ ] Manual keyboard test confirms focus visibility, order, dialogs/menus, and
  native controls.
- [ ] Labels and accessible names are verified.
- [ ] Heading structure and landmarks are logical.
- [ ] Text and non-text contrast meet requirements or have owner-approved exceptions.
- [ ] 200% zoom is manually checked on a supported browser.
- [ ] Reduced motion is verified.

## 9. Performance

- [ ] Lighthouse or equivalent is run against the actual preview.
- [ ] Test timestamp, tool version, viewport, and throttling method are recorded.
- [ ] LCP, CLS, TBT, performance score, accessibility score, SEO score, and total
  bytes are recorded.
- [ ] The critical visual layout is not changed to improve a metric.
- [ ] Main assets are local or have an explicit owner-approved CDN dependency risk.
- [ ] Main images have intrinsic dimensions; fonts do not cause avoidable shifts.
- [ ] The report is saved in the evidence directory.

## 10. Security and privacy

- [ ] CSP permits only required origins and creates no preview console violations.
- [ ] Form action, authentication, webhook signatures, and secrets remain protected.
- [ ] No token, password, personal phone, customer data, or private response is
  committed.
- [ ] Dependencies have no unresolved production high/critical vulnerability.
- [ ] Privacy and terms pages accurately describe collection, calls, SMS, cookies,
  analytics, and external processors.
- [ ] Spam protection is verified or explicitly accepted by the owner.

## 11. Integration-specific verification

Complete when applicable:

- [ ] AI/voice/SMS/webhook registration, analysis, storage, alerts, and deduplication.
- [ ] Calendar/CRM/booking provider behavior.
- [ ] Payment, reservation, or subscription behavior.
- [ ] Demo-board/lead-board visibility and owner actions.
- [ ] Physical handset verification is performed separately from browser emulation.

For a real call:

```text
TESTER:
DEVICE:
DATE/TIME:
CALL SID:
RETELL/PROVIDER ID:
BOARD ENTRY:
OWNER ALERT:
CUSTOMER SMS:
RESULT:
```

## 12. Independent recheck

For every PASS:

- [ ] Evidence exists and opens.
- [ ] Evidence belongs to the final commit and deploy.
- [ ] Expected behavior was actually observed, not inferred.
- [ ] The result is not contradicted by another test.
- [ ] Automated and simulated results are labeled accurately.
- [ ] No blocked/not-tested item is labeled PASS.
- [ ] Production-only work remains separate from preview certification.

## 13. Evidence directory

Use:

```text
docs/release-certification/
  FINAL_CERTIFICATION_REPORT.md
  EVIDENCE_REGISTER.md
  REMAINING_BLOCKERS.md
  evidence/
    logs/
    screenshots/
    accessibility/
    performance/
    forms/
```

Never store secrets or unredacted personal/customer data.

## 14. Stop conditions

Stop implementation and report the blocker when:

- Approved design/copy requires alteration.
- A real external action requires authorization.
- A physical handset/browser is required.
- A provider/account owner decision is required.
- Evidence cannot be produced.
- A P0/P1 defect remains unresolved.
- The preview does not match the final commit.

## 15. Final verdict format

Choose exactly one:

- `ENGINEERING/PREVIEW VERIFIED`
- `ENGINEERING/PREVIEW NOT VERIFIED`

Always state separately:

- `PRODUCTION CERTIFICATION: NOT PERFORMED`
- `PRODUCTION DEPLOYMENT NOT PERFORMED.`

until a separately authorized production release completes all post-deploy tests.

## Evidence rule

Every checked box must reference real evidence using this minimum record:

```text
REQUIREMENT ID:
DESCRIPTION:
STATUS: PASS | FAIL | BLOCKED | NOT TESTED
TEST DATE:
TESTER:
ENVIRONMENT:
SOURCE COMMIT:
DEPLOYMENT ID:
COMMAND OR PROCEDURE:
EXPECTED:
ACTUAL:
EVIDENCE LOCATION:
INDEPENDENT RECHECK:
```
