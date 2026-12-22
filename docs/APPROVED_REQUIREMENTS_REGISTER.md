# APPROVED REQUIREMENTS REGISTER
**Project:** Trade Toolsmith Website Redesign  
**Date:** 2024-12-22  
**Branch:** redesign/approved-pages-20241222  
**Status:** IMPLEMENTATION IN PROGRESS  

---

## SECTION 1: SCOPE AND AUTHORIZATION

### REQ-001: Approved Homepage Locked
- **Category:** Design Authorization
- **Requirement:** Approved homepage design is FINAL and LOCKED
- **Pages Affected:** index.html
- **Authorized Change:** NONE - DO NOT MODIFY
- **Status:** NOT STARTED (Protection Only)
- **Test Result:** PENDING
- **Evidence:** N/A

### REQ-002: Approved Design Source
- **Category:** Design System
- **Requirement:** Existing approved homepage implementation is source of truth
- **Pages Affected:** plumbing.html, hvac.html, guide.html, sms.html, terms.html, privacy.html, thanks.html, 404.html
- **Authorized Change:** Apply homepage design tokens to all pages
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** /site/index.html

---

## SECTION 2: PAGES IN SCOPE

### REQ-003: Plumbing Landing Page
- **Page:** /site/plumbing.html
- **Requirement:** Apply approved design system while preserving content, structure, and functionality
- **Preserve:** Hero section, demo calculator, guide content, stats, FAQ, form
- **Apply:** Color scheme, typography, spacing, components, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-004: HVAC Landing Page
- **Page:** /site/hvac.html
- **Requirement:** Apply approved design system while preserving content, structure, and functionality
- **Preserve:** Hero section, demo calculator, guide content, stats, FAQ, form
- **Apply:** Color scheme, typography, spacing, components, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-005: Quick Owner Guide
- **Page:** /site/guide.html
- **Requirement:** Apply approved design system to instructional content page
- **Preserve:** Guide structure, instructions, documentation content
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-006: Text Messaging Program
- **Page:** /site/sms.html
- **Requirement:** Apply approved design system to SMS feature page
- **Preserve:** Feature description, benefits, instructions
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-007: Terms of Use
- **Page:** /site/terms.html
- **Requirement:** Apply approved design system to legal page
- **Preserve:** Complete legal text, document structure
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-008: Privacy Policy
- **Page:** /site/privacy.html
- **Requirement:** Apply approved design system to legal page
- **Preserve:** Complete privacy text, disclosure structure
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-009: Signup Confirmation
- **Page:** /site/thanks.html
- **Requirement:** Apply approved design system to confirmation page
- **Preserve:** Simple confirmation message, next-step instructions
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

### REQ-010: 404 Not Found
- **Page:** /site/404.html
- **Requirement:** Apply approved design system to error page
- **Preserve:** Error message, navigation recovery options
- **Apply:** Color scheme, typography, navigation, footer
- **Status:** NOT STARTED
- **Test Result:** PENDING
- **Evidence:** TBD

---

## SECTION 3: DESIGN SYSTEM REQUIREMENTS (25 total)

All design elements derived from `/site/assets/site.css` and `/site/index.html`

### REQ-011 through REQ-025: Design System
See design tokens below:

**Color Palette:**
- `--ink: #0b1b2b` (primary navy)
- `--ink2: #13283d` (secondary navy)
- `--muted: #5b6b7b` (muted text)
- `--line: #e3e8ee` (borders)
- `--bg: #f6f8fa` (light bg)
- `--card: #fff` (card bg)
- `--brand: #c24e0c` (orange CTA)
- `--brand-d: #9f3f08` (dark orange)
- `--ok: #13795b` (success)
- `--err: #b42318` (error)

**Typography:**
- Font: ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif
- Base line-height: 1.55

**Spacing:**
- Section padding: 88px vertical
- Component radius: 14px (--r)
- Wrap max-width: 1160px

**Components:**
- Buttons, cards, forms, headers, footers - all defined in site.css

---

## SECTION 4: CONTENT AND FUNCTIONALITY PRESERVATION (13 total)

### REQ-026 through REQ-038
All page content and logic must remain unchanged.

---

## SECTION 5: BUSINESS LOGIC PRESERVATION (8 total)

### REQ-039 through REQ-046
All business logic, billing, and integrations must remain unchanged.

---

## SECTION 6: TESTING AND VERIFICATION (9 total)

### REQ-047 through REQ-055
Complete testing gates before production deployment.

---

## SECTION 7: FILES MODIFIED

**To be updated as implementation proceeds**

---

## SECTION 8: IMPLEMENTATION STATUS BY PAGE

| Page | Status | Test Result |
|------|--------|-------------|
| plumbing.html | NOT STARTED | PENDING |
| hvac.html | NOT STARTED | PENDING |
| guide.html | NOT STARTED | PENDING |
| sms.html | NOT STARTED | PENDING |
| terms.html | NOT STARTED | PENDING |
| privacy.html | NOT STARTED | PENDING |
| thanks.html | NOT STARTED | PENDING |
| 404.html | NOT STARTED | PENDING |

---

## SECTION 9: BLOCKERS

**None identified yet**

---

## SECTION 10: FINAL SIGN-OFF

**NOT READY FOR PRODUCTION**

- [ ] All 55 requirements accounted for and implemented
- [ ] All authorized changes implemented
- [ ] All applicable tests pass
- [ ] No unauthorized changes
- [ ] Approved homepage unchanged (REQ-001)
- [ ] Preview deployment succeeds (REQ-054)
- [ ] Production remains untouched (REQ-055)
- [ ] Go/No-Go recommendation provided

**Checklist Status:** 0/8 items complete

---

**Last Updated:** 2024-12-22 14:56 UTC  
**Prepared By:** Copilot  
**Status:** AWAITING APPROVAL TO PROCEED WITH IMPLEMENTATION
