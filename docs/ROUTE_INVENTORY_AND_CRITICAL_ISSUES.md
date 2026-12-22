# ROUTE INVENTORY AND CRITICAL FINDINGS
**Project:** Trade Toolsmith Website Redesign  
**Date:** 2024-12-22  
**Branch:** redesign/approved-pages-20241222  

---

## SECTION 1: COMPLETE PUBLIC-FACING ROUTE INVENTORY

### Marketing/Landing Pages (8 pages - IN SCOPE)
| Route | File | Purpose | Redesign Required |
|-------|------|---------|-------------------|
| / | index.html | Homepage - Lead Gen | **NO** (LOCKED) |
| /plumbing.html | plumbing.html | Plumbing landing | **YES** |
| /hvac.html | hvac.html | HVAC landing | **YES** |
| /guide.html | guide.html | Quick Owner Guide | **YES** |
| /sms.html | sms.html | SMS Features | **YES** |
| /terms.html | terms.html | Terms of Service | **YES** |
| /privacy.html | privacy.html | Privacy Policy | **YES** |
| /thanks.html | thanks.html | Signup Confirmation | **YES** |

### Error Handling (1 page - IN SCOPE)
| Route | File | Purpose | Redesign Required |
|-------|------|---------|-------------------|
| /* (404) | 404.html | Not Found | **YES** |

### Additional Service Landing Pages (13+ pages)
**DISCOVERED BUT NOT LISTED IN REQUIREMENTS:**

| Route | File | Purpose | Redesign Required |
|-------|------|---------|-------------------|
| /appliance-repair.html | appliance-repair.html | Appliance Repair | **UNDECIDED** |
| /board.html | board.html | Lead Board | **UNDECIDED** |
| /cleaning.html | cleaning.html | Cleaning Services | **UNDECIDED** |
| /concrete.html | concrete.html | Concrete Work | **UNDECIDED** |
| /electrical.html | electrical.html | Electrical Work | **UNDECIDED** |
| /fencing.html | fencing.html | Fencing | **UNDECIDED** |
| /flooring.html | flooring.html | Flooring | **UNDECIDED** |
| /garage-door.html | garage-door.html | Garage Door | **UNDECIDED** |
| /gutters.html | gutters.html | Gutter Services | **UNDECIDED** |
| /handyman.html | handyman.html | Handyman | **UNDECIDED** |
| /junk-removal.html | junk-removal.html | Junk Removal | **UNDECIDED** |
| /lawn-care.html | lawn-care.html | Lawn Care | **UNDECIDED** |
| /moving.html | moving.html | Moving Services | **UNDECIDED** |
| /painting.html | painting.html | Painting | **UNDECIDED** |
| /pest-control.html | pest-control.html | Pest Control | **UNDECIDED** |
| /pool-service.html | pool-service.html | Pool Service | **UNDECIDED** |
| /pressure-washing.html | pressure-washing.html | Pressure Washing | **UNDECIDED** |
| /remodeling.html | remodeling.html | Remodeling | **UNDECIDED** |
| /roofing.html | roofing.html | Roofing | **UNDECIDED** |
| /tree-service.html | tree-service.html | Tree Service | **UNDECIDED** |
| /windows.html | windows.html | Window Services | **UNDECIDED** |

### Technical/Content Pages (5 pages)
| Route | File | Purpose | Redesign Required |
|-------|------|---------|-------------------|
| /google5ddd210b682a07c1.html | google5ddd210b682a07c1.html | Google verification | **NO** |
| /0e3b5f04a74fe76a095600e0c7cd4765.txt | 0e3b5f04a74fe76a095600e0c7cd4765.txt | SEO verification | **NO** |
| /robots.txt | robots.txt | Robots config | **NO** |
| /sitemap.xml | sitemap.xml | Sitemap | **NO** |
| _headers | _headers | Netlify headers | **NO** |
| _redirects | _redirects | Netlify redirects | **NO** |

---

## SECTION 2: CRITICAL MISSING ISSUES DISCOVERED

### **ISSUE-001: INCOMPLETE REQUIREMENTS SPECIFICATION** 🚨 CRITICAL

**Discovery:** The requirements specify only 8 service pages to redesign, but the site contains 21 total service pages.

**Current Status:**
- ✅ Approved pages: plumbing, hvac, guide, sms, terms, privacy, thanks, 404 (8 pages)
- ⚠️ Unapproved pages: appliance-repair, board, cleaning, concrete, electrical, fencing, flooring, garage-door, gutters, handyman, junk-removal, lawn-care, moving, painting, pest-control, pool-service, pressure-washing, remodeling, roofing, tree-service, windows (21 pages)

**Risk:**
- Inconsistent user experience if approved pages get new design while unapproved pages keep old design
- Conversion drop if users navigate between redesigned and non-redesigned pages
- SEO implications for consistency

**Recommendation:**
- Clarify: Should ALL service pages be redesigned, or only the 8 specified?
- Decision needed BEFORE proceeding

### **ISSUE-002: DESIGN MOCKUP FILES NOT READABLE** 🚨 CRITICAL

**Discovery:** The three PNG design files provided cannot be meaningfully analyzed:
- `/newdesign` - 1440x1100px PNG image
- `/newdesign1` - 1440x1100px PNG image  
- `/newdesign2` - 1440x1100px PNG image

**Current Status:**
- ❌ Cannot extract design specifications from image files
- ❌ Cannot identify new colors, typography, components
- ❌ Cannot determine layout changes
- ⚠️ Working only from approved homepage implementation

**Risk:**
- Design changes may not match intended mockups
- Cannot verify visual consistency
- Cannot guarantee conversion optimization

**Recommendation:**
- Provide design specifications as:
  - Figma/Adobe XD links, OR
  - HTML/CSS reference pages, OR
  - Detailed design system documentation
- Current approach relies on homepage as "source of truth" but mockups suggest something different

### **ISSUE-003: DESIGN REUSABILITY LIMITATION** ⚠️ MEDIUM

**Discovery:** The approved homepage has specific layouts and patterns that may not cleanly apply to all 8 target pages.

**Examples:**
- **plumbing.html / hvac.html**: Have their own demo calculators - compatible ✅
- **guide.html**: Educational content - needs flexible layout
- **sms.html**: Feature description page - different structure
- **terms.html / privacy.html**: Legal documents - need form-friendly layout
- **thanks.html**: Simple confirmation - minimal design needs
- **404.html**: Error recovery - minimal design needs

**Current Status:**
- ✅ Design system (colors, typography, components) reusable
- ⚠️ Layout patterns may need case-by-case adaptation

**Recommendation:**
- Treat design system (tokens) and layout patterns separately
- Keep section order but adapt spacing/grid as needed for content
- Maintain approval requirement that "structure not reorganized"

### **ISSUE-004: FORM FIELD COUNT DISCREPANCY** ⚠️ MEDIUM

**Discovery:** Requirements state "Keep Business Name + Mobile Number only" but inspection of app.js reveals more fields:

```javascript
// Fields found in signup form:
- name (required)
- phone (required)
- email (required)
- trade (select, auto-filled)
- problem (text, auto-filled)
- submitted_at (hidden)
- lead_score (hidden)
- page (hidden)
- headline_variant (hidden)
- price_variant (hidden)
- utm_source, utm_medium, utm_campaign, utm_content, utm_term (hidden)
- click_id (hidden)
- landing_page (hidden)
- source_referrer (hidden)
- fbp, fbc, ua (hidden, Conversion API)
```

**Current Status:**
- ✅ Visible fields: name, phone, email (3 fields)
- ✅ Auto-filled: trade, problem
- ✅ Hidden: Everything else

**Risk:**
- If requirements mean "visible fields" = 2, then current form violates spec
- Email field is prominently required

**Recommendation:**
- Clarify: Does "two-field signup" mean:
  - Only two visible fields? (Current form has 3+ visible)
  - Only two required fields? (Currently 3+)
  - Or preserve current form unchanged?
- Current implementation shows 3-step form with progressive fields
- Should this be preserved as-is?

### **ISSUE-005: DESIGN SOURCE AMBIGUITY** ⚠️ MEDIUM

**Discovery:** Requirements say "use approved homepage as source of truth" but three PNG mockups suggest a different design.

**Current Status:**
- ✅ Approved homepage: index.html (locked, cannot modify)
- ❓ Design mockups: 3 PNG files (unreadable, unclear purpose)
- ⚠️ Specification unclear on whether mockups represent:
  - Inspiration only?
  - Exact design requirements?
  - Alternative layouts?
  - Homepage redesign (blocked)?
  - Service page specific designs?

**Risk:**
- Might implement wrong design
- Mockups might show homepage changes (which are blocked)

**Recommendation:**
- Clarify the purpose of the three PNG mockups
- If mockups are for service pages, extract design specifications
- If mockups show homepage improvements, those are blocked

---

## SECTION 3: MISSING INFORMATION REQUIRED TO PROCEED

### **Decision Required #1: Service Page Scope**
**Question:** Should ALL 21 service pages receive the redesign, or only the 8 specified?

**Options:**
1. **Option A:** Redesign only 8 specified pages (plumbing, hvac, guide, sms, terms, privacy, thanks, 404)
   - Pros: Smaller scope, faster delivery, controlled testing
   - Cons: Inconsistent user experience across service pages
   
2. **Option B:** Redesign ALL 21 service pages + 8 specified pages (29 pages total)
   - Pros: Consistent experience, better conversion, single implementation
   - Cons: Larger scope, longer delivery timeline, more testing required

3. **Option C:** Redesign core 8, plan Phase 2 for remaining 21
   - Pros: Staged delivery, faster initial launch, learning before scaling
   - Cons: Temporary inconsistency, requires coordination

### **Decision Required #2: Design Mockup Specifications**
**Question:** How should the three PNG mockup files be interpreted?

**Options:**
1. **Option A:** Ignore mockups, use approved homepage as sole source
   - Pros: Clear authority, faster implementation
   - Cons: Mockups might show better design
   
2. **Option B:** Extract specifications from mockups manually
   - Pros: Honor original design intent
   - Cons: Slow, error-prone
   
3. **Option C:** Provide mockup specifications in another format
   - Pros: Clear and accurate
   - Cons: Requires additional work

### **Decision Required #3: Form Field Preservation**
**Question:** Current form shows 3+ visible fields, but requirements say "two-field signup". Clarify intent.

**Options:**
1. **Option A:** Keep current 3-field form unchanged (name, phone, email)
   - Current behavior preserved
   
2. **Option B:** Reduce to 2 visible fields (remove email field)
   - Cleaner signup, might hurt conversion
   
3. **Option C:** Keep 3 fields but clarify they're "approved"
   - New requirement documentation

---

## SECTION 4: RECOMMENDATION

### **CANNOT PROCEED TO IMPLEMENTATION UNTIL:**

✋ **Decision 1:** Confirm which 8+ pages need redesign

✋ **Decision 2:** Clarify design mockup specifications (what exactly should change from homepage?)

✋ **Decision 3:** Confirm form field requirement (2 vs 3 visible fields)

### **CURRENT STATUS:**
- ✅ Approved Homepage: LOCKED, NO CHANGES
- ✅ Requirements Register: CREATED AND READY
- ✅ Route Inventory: COMPLETE
- ❌ Design Specifications: INCOMPLETE (PNG files not readable)
- ❌ Scope Clarity: INCOMPLETE (21 vs 8 service pages)
- ❌ Form Specification: UNCLEAR (2 vs 3 visible fields)

### **NEXT STEPS:**

1. **User provides clarification on above 3 decisions**
2. **Update requirements register with final decisions**
3. **Begin implementation with approval**
4. **Deploy to staging with full testing**
5. **Wait for final GO for production**

---

**Last Updated:** 2024-12-22 15:00 UTC  
**Status:** BLOCKED - AWAITING CLARIFICATION ON 3 CRITICAL DECISIONS
