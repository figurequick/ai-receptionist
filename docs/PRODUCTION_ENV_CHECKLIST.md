# Production Environment Variable Matrix (`tradetoolsmith.com`)

Audited against every `process.env.*` reference in `netlify/functions/*` and `netlify/lib/*` (41 variables total).

## 1. Required for Core Self-Serve Product & Rollout
| Variable | Purpose | Go-Live Timing |
|---|---|---|
| `URL` / `SITE_URL` | Canonical base URL (`https://tradetoolsmith.com`) for magic links, Stripe returns, Twilio callbacks | Set before preview/prod |
| `DEPLOY_URL` / `SITE_ID` | Netlify deploy & Blobs context (auto-injected by Netlify runtime; set explicitly only off-Netlify) | Auto in Netlify |
| `ADMIN_SECRET` | Bearer/header auth for admin endpoints (`activate-customer`, `client-admin`, `pipeline`, `provision-background`) | Set before preview/prod |
| `INTERNAL_WEBHOOK_SECRET` | Auth between internal workers (`provision-sweep`, `provision-background`, `plan-draft-background`) | Set before preview/prod |
| `STRIPE_API_KEY` (or `STRIPE_BILLING_KEY`) | Live Stripe secret/restricted key for Checkout Sessions, Subscriptions, Invoices, Customer Portal | Set before preview/prod |
| `STRIPE_WEBHOOK_SECRET` | Live Stripe webhook signing secret (`we_...` -> `/.netlify/functions/stripe-webhook`) | Set before preview/prod |
| `TWILIO_ACCOUNT_SID` | Master Twilio Account SID for voice/SMS webhooks and tenant subaccount provisioning | Set before preview/prod |
| `TWILIO_AUTH_TOKEN` | Master Twilio Auth Token for `X-Twilio-Signature` verification & REST API calls | Set before preview/prod |
| `TWILIO_VOICE_FALLBACK_URL` | Backup TwiML fallback URL registered on Twilio numbers | Set before preview/prod |
| `RETELL_API_KEY` | Retell AI API key for inbound call registration and spend monitoring | Set before preview/prod |
| `RETELL_AGENT_ID` | Default Retell AI receptionist agent ID | Set before preview/prod |
| `RETELL_WEBHOOK_KEY` | Retell webhook signature/auth verification key | Set before preview/prod |
| `RESEND_API_KEY` | Resend email API key (`netlify/lib/mail.js`) — magic sign-in links, lead alerts, weekly ROI reports | Set before preview/prod |
| `LEAD_FROM` | Verified Resend sender email (`From:` address); email sending is skipped if unset | Set before preview/prod |
| `SELF_SERVE_ENABLED` | Master switch for `/signup.html`, `/setup.html`, `/account.html` (`false` during testing) | Flip `true` **only after** preview + smoke test pass |
| `SELF_SERVE_RELEASE_APPROVED` | Second release lock paired with `SELF_SERVE_ENABLED` (`http.js` requires BOTH `=== "true"`) | Flip `true` **only after** preview + smoke test pass |

## 2. Required for Founder Alerts, Monitoring & Live Demo Line
*Note: Missing `OWNER_*` or `DEMO_*` vars do not crash endpoints; they cause alerts or demo-line checks to skip/no-op silently.*
| Variable | Purpose | Failure Mode if Omitted |
|---|---|---|
| `OWNER_EMAIL` | Default reply-to + admin alert recipient (provisioning failures, account errors) | Admin failure emails skipped |
| `OWNER_ALERT_EMAIL` | Hourly watchdog (`ops-watchdog.js`) recipient | Watchdog alerts fall back/miss target |
| `OWNER_PHONE` | Founder escalation voice/SMS fallback number (`alert-escalation.js`) | Escalation call/SMS skipped |
| `OWNER_SMS_NUMBER` | Lead alert SMS destination for internal marketing/pipeline leads | Lead SMS not texted to founder |
| `OWNER_SMS_EMAIL` | Carrier SMS-gateway email backup for founder alerts | Gateway backup skipped |
| `OWNER_ALERT_FROM_NUMBER` | Dedicated Twilio number used to send owner lead/escalation alerts | Owner alert SMS skipped |
| `TT_DEMO_NUMBER` | Shared live personalized demo line (`+13185158267` / E.164) | `demo-personalize` returns HTTP 503 (`demo_unavailable`) |
| `DEMO_CHECK_FROM_NUMBER` | Outbound Twilio test caller ID used by `demo-line-check.js` cron | Scheduled demo-line health probe skipped |
| `TT_MARKETING_NUMBER` | Public sales/marketing number displayed/routed for trade inquiries | Marketing inbound fallback skipped |

## 3. Optional Integrations, AI Brain, Outreach & Cost Thresholds
| Variable | Required? | Purpose | Default / Behavior if Unset |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | Required for SMS AI brain + `tools/brain-regression/run.js` | Powers AI SMS reply engine & paid regression suite | SMS brain falls back; `deploy-prod.sh` Gate 1 skips unless `brain.js` changed |
| `ANTHROPIC_MODEL` | Optional | Overrides default Claude model slug in `brain.js` / `plangen.js` | Uses built-in model default |
| `RETELL_AGENT_VERSION` | Optional | Pins a specific Retell agent version | Uses active Retell version |
| `RETELL_DAILY_ALERT_USD` | Optional | Daily Retell spend alert threshold (`ops-watchdog.js`) | Defaults to `10` ($10/day) |
| `SUBACCOUNT_DAILY_USAGE_ALERT_USD` | Optional | Per-tenant Twilio subaccount daily spend trigger (`provision.js`) | Defaults to `5` ($5/day) |
| `STRIPE_CONTEXT` | Optional | Stripe Organization / Connect context header when using org keys | Omitted |
| `BOOKING_URL` | Optional | External scheduling URL used in legacy/thanks links | Defaults to `/book` |
| `BUSINESS_ADDRESS` | Optional | Physical footer address appended to plain-text emails (`mail.js`) | Footer omitted |
| `OUTREACH_NUMBER` | Optional | Dedicated founder cold-outreach caller ID (`outreach-voice.js` / `outreach-sms.js`) | Outreach endpoints return unconfigured |
| `PIPELINE_CALLER_ID` | Optional | Click-to-call bridge caller ID (`click-to-call.js`) | Pipeline bridge unavailable |
| `PIPELINE_OWNER_CELL` | Optional | Founder handset bridged by `click-to-call` | Pipeline bridge unavailable |
| `META_PIXEL_ID` / `META_CAPI_TOKEN` | Optional | Meta Conversions API server-side lead tracking (`submission-created.js`) | CAPI events skipped |
| `JOBBER_CLIENT_ID` / `JOBBER_CLIENT_SECRET` | Optional | Jobber OAuth integration (`jobber-oauth.js`) | Jobber connect disabled |
| `NETLIFY` / `NETLIFY_API_TOKEN` / `NETLIFY_SITE_ID` | Optional | Deploy/CI tooling only | Not needed inside Netlify Functions runtime |

## 4. Removed / Legacy Keys (Do Not Provision)
- **`POSTMARK_API_KEY`:** Unused in runtime (`netlify/lib/mail.js` uses `RESEND_API_KEY` + `LEAD_FROM`).
- **`FOUNDING_PAYMENT_LINK`:** Referenced only by legacy QA test scripts (`tools/full-qa/gap-tests.js`, `tools/ai-receptionist/test.js`); live self-serve billing generates Checkout Sessions directly via `STRIPE_API_KEY` in `netlify/lib/billing.js`.
