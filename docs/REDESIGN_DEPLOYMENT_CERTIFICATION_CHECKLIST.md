# Approved Homepage Redesign — Deployment Certification Checklist

**Certification status:** AUTOMATED PREVIEW CERTIFICATION PASSED; MANUAL/PRODUCTION GATES REMAIN  
**Release candidate:** `redesign/approved-pages-20241222`  
**Scope:** approved homepage in `templates/home.html.j2` and generated `site/index.html`  
**Prepared:** 2026-12-22

Do not certify the redesign until every **REQUIRED** item is checked. Record the date,
tester, URL, and evidence for each deployment-specific check. Evidence can be a
Netlify deploy ID, screenshot, browser trace, submission ID, call SID, or board entry.

## Automated release commands

```bash
# Local release gate, including the CSP, two forms, calculator, FAQ,
# reenactment, responsive layout, and browser console.
npm run test:redesign

# Netlify preview gate. This fails when PREVIEW_URL is missing or the preview
# still serves the previous homepage.
PREVIEW_URL=https://deploy-preview.example npm run test:redesign:preview

# Post-deploy production gate. tools/deploy-prod.sh runs this automatically.
npm run test:redesign:live
```

`tools/deploy-prod.sh` now blocks deployment on the local gate and treats the
post-deploy production certification as a failure instead of a warning.

## 1. Release blockers

### Deployment and production routing

- [x] Approved source and generated page are byte-identical after removing Jinja's
  trailing newline: `templates/home.html.j2` and `site/index.html`.
- [x] Inline JavaScript parses successfully.
- [x] Isolated full-site build completes and preserves the approved homepage.
- [x] Automated local browser certification passes from `npm run test:redesign`.
- [x] Browser form tests intercept both submissions, enforce required fields, and
  verify the complete `tool-request` payload without sending synthetic leads.
- [x] **Build and commit the release candidate.** Commit:
  `ef72f875890e0ba14f3465564801a9596c63274a`.
- [x] **Deploy to an isolated Netlify preview.**
  Deploy: `6b2ad45beb28c420a19529a1`;
  preview: `https://redesign-approved-pages-20241222--tradetoolsmith-previews.netlify.app`.
- [x] **Verify the preview serves the approved hero, reenactment, pricing, FAQ,
  and final CTA.** `npm run test:redesign:preview` passed against the Netlify
  branch preview on 2026-12-22.
- [ ] **REQUIRED — Verify the production deploy serves the same generated homepage.**
  Compare the visible title and a SHA-256 of the fetched HTML with the release
  candidate after CDN/cache propagation.

### Content Security Policy and approved assets

- [x] A CSP mismatch was found and corrected in `site/_headers`.
- [x] A browser test using the production CSP confirms Tailwind loads, Inter is
  applied, all 47 Font Awesome icons render, founder images load, and no CSP or
  console errors occur.
- [x] The narrow allow-list covers only the approved origins:
  `cdn.tailwindcss.com`, `cdnjs.cloudflare.com`, `fonts.googleapis.com`,
  `fonts.gstatic.com`, and `tradetoolsmith.com`.
- [x] **Repeat the CSP/browser test on the Netlify preview.** Passed with assets
  loaded and no runtime, console, or CSP errors.
- [ ] **REQUIRED — Repeat the CSP/browser test on production and confirm a clean
  browser console on first load and hard refresh.**

## 2. Approved page behavior

### Navigation and links

- [x] All 23 links have destinations; no dead local anchor targets were found.
- [x] `/privacy.html`, `/terms.html`, and `/thanks.html` return 200 locally and in
  production.
- [x] Header, pricing, CTA, sticky-mobile, and footer telephone controls resolve to
  the intended number.
- [x] The reenactment “Try it live” and all other demo CTAs use
  `tel:3185158267`.
- [ ] **REQUIRED — On the preview, keyboard through the page and activate header,
  calculator, pricing, FAQ, legal, demo-call, and final CTA controls.**
- [ ] **REQUIRED — On one iPhone/Safari handset and one Android/Chrome handset,
  tap the demo and sales telephone links. Confirm the system dialer opens with the
  correct E.164 interpretation and complete number.**

### Hero reenactment

- [x] The 7 reenactment messages are present in the approved sequence.
- [x] The reenactment shows all expected detail: unanswered call, company greeting,
  customer problem, qualification, address, urgent flag, and booked result.
- [x] Desktop and 390 px mobile browser tests show all messages, no horizontal
  overflow, and no console/runtime errors.
- [x] The demo number is linked to the live backend.
- [x] Automated preview layout verification passed at 390 and 1440 px with no
  horizontal overflow; the reenactment and CTA were visible.
- [ ] **REQUIRED — Complete visual review at 768 and 1920 px widths.**

### FAQ, calculator, and responsive UI

- [x] All 7 FAQ disclosures exist and the first approved item starts open.
- [x] Calculator inputs produce the approved initial `$1,732` result and update to
  the expected output when values change.
- [x] Calculator ratio updates from the same values using the $197 founding rate.
- [ ] **REQUIRED — Test native FAQ open/close and keyboard behavior in preview Safari
  and Chrome.**
- [ ] **REQUIRED — Move every calculator control to its minimum, midpoint, and
  maximum. Confirm labels, output, ratio text, currency formatting, and CTA remain
  valid.**
- [ ] **REQUIRED — Verify the sticky mobile CTA does not cover the final form's
  inputs or submit button at small viewport heights.**

## 3. Lead-capture certification

- [x] Both homepage forms are valid Netlify Forms named `tool-request`.
- [x] Both forms POST to `/thanks.html`, contain `form-name=tool-request`, and require
  name and mobile number.
- [x] The isolated `submission-created` handler accepts the new homepage payload.
- [ ] **REQUIRED — In the preview deploy, confirm Netlify Forms detected the
  `tool-request` definition with `name` and `phone` fields.**
- [ ] **REQUIRED — Submit one uniquely tagged synthetic lead from each preview form.**
  Confirm a valid thank-you redirect, exactly one Netlify submission for each test,
  and no duplicate form event.
- [ ] **REQUIRED — Confirm the production `submission-created` workflow receives the
  synthetic lead and routes the owner alert/review workflow without waiting on an
  email address that the redesigned form does not collect.**
- [x] Browser test verifies blank forms are invalid and completed approved fields
  become valid before intercepted submission.
- [ ] **REQUIRED — Test short, invalid, and overlong phone values against the final
  browser validation policy.**
- [ ] **REQUIRED — Confirm the user sees a clear browser error when the submit request
  fails; do not report a workflow pass if the network can fail silently.**
- [ ] **REQUIRED — Record whether Netlify's built-in spam filtering is sufficient for
  these two forms. The approved forms do not currently include a honeypot field.**

## 4. Live demo end-to-end certification

### Backend and deployment evidence

- [x] Production health endpoint returns `200 {"ok":true}`.
- [x] Production monitor reports `ALL SYSTEMS NOMINAL`.
- [x] The demo board resolves as `Acadiana Plumbing & HVAC`.
- [x] The live board currently contains 5 demo leads with AI-call activity and 41
  voice markers.
- [x] All 78 isolated AI receptionist end-to-end tests pass.
- [x] Covered by those tests: Twilio signature checks, Retell registration, analyzed
  call storage, deduplication, owner alerts, emergency transfer, SMS confirmation,
  fallback TwiML, and board updates.
- [ ] **REQUIRED — Repeat health and monitor checks after the production deployment.**

### Real-call manual certification

Use a second handset whose number is not the owner phone. Use a unique QA name and
address, and record the call SID/test time. This is the only step that proves carrier,
audio, latency, and physical dialer behavior.

- [ ] **REQUIRED — Tap “Try it live” from the deployed redesigned page.**
- [ ] **REQUIRED — Confirm immediate dial and AI greeting without dead air.**
- [ ] **REQUIRED — Confirm the assistant identifies the business as
  Acadiana Plumbing & HVAC and does not adopt a test prospect's company name.**
- [ ] **REQUIRED — Describe an AC failure or plumbing problem and provide name,
  callback number if requested, full address, and callback time.**
- [ ] **REQUIRED — Confirm urgency classification and emergency safety/transfer
  behavior where applicable.**
- [ ] **REQUIRED — If text consent is given, confirm the confirmation SMS arrives
  promptly and contains the approved terms/STOP/HELP language.**
- [ ] **REQUIRED — Confirm the analyzed call appears in the demo board within two
  minutes with name, service, urgency, address, callback details, and transcript.**
- [ ] **REQUIRED — Confirm the owner alert contains the lead details and a working
  board link.**
- [ ] **REQUIRED — Verify duplicate webhook delivery cannot create a duplicate lead,
  duplicate customer SMS, or duplicate owner alert.**

## 5. Browser, accessibility, and performance

- [x] Desktop at 1440 px: no horizontal overflow.
- [x] Mobile at 390 px: no horizontal overflow.
- [x] Browser test found no page runtime or console errors with the corrected CSP.
- [ ] **REQUIRED — Preview visual check on Safari iOS, Chrome Android, Safari macOS,
  and Chromium or Chrome desktop.**
- [ ] **REQUIRED — Keyboard-only check: visible focus, logical order, usable native
  details controls, and no focus trap.**
- [ ] **REQUIRED — Accessibility audit at WCAG 2.1 AA level. At minimum verify color
  contrast, semantic headings, form labels, accessible names for icon-only controls,
  200% zoom, and reduced-motion behavior.**
- [ ] **REQUIRED — Performance check on the deployed preview. Record mobile LCP,
  CLS, TBT, and total page weight; page must feel usable under a normal 4G profile.**
- [ ] **REQUIRED — Confirm CDN failure does not result in unstyled sensitive actions
  becoming misleading. Decide whether approved external-CDN dependence is an
  accepted launch risk.**

## 6. Analytics, SEO, and compliance decisions

These are gaps in the approved HTML, not unreviewed visual defects. An owner must
either accept the limitation or approve a nonvisual code change before certification.

- [ ] **REQUIRED DECISION — Analytics:** the approved page does not load
  `site/assets/app.js`, so GA4/Meta pixel/page events, UTM attribution, CTA events,
  and browser-to-server lead deduplication from that script are absent.
- [ ] **REQUIRED DECISION — Conversion tracking:** preview and production must either
  demonstrate Lead tracking with an approved implementation or document that this
  page intentionally launches without it.
- [ ] **REQUIRED DECISION — SEO metadata:** the approved HTML has a title but omits
  the prior canonical URL, description, Open Graph/Twitter metadata, favicon, and
  structured data. Accept this or approve metadata-only changes.
- [ ] **REQUIRED — Confirm pricing, founding-offer limits, phone numbers, 30-day
  language, and guarantee wording match current approved business terms.**
- [ ] **REQUIRED — Verify privacy and terms pages accurately cover form collection,
  calls, SMS, analytics decisions, and the redesigned page's external providers.**

## 7. Release sign-off

Automated preview certification is now passed. Final certification is granted only when:

1. Every required checkbox is checked.
2. Every required decision has a named owner and evidence.
3. No open P1/P0 defect exists.
4. The production page matches the committed/generated artifact.

| Role | Name | Date | Evidence / approval |
|---|---|---|---|
| Engineering |  |  |  |
| Business owner |  |  |  |
| Conversion/analytics owner |  |  |  |
| QA/live-call tester |  |  |  |

**Certification result:** `PASS` / `FAIL`  
**Production deploy ID:**  
**Rollback commit/deploy ID:**  
**Exceptions accepted:**  
