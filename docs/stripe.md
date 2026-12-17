# Stripe setup

Hosted Stripe pages only (Payment Links, Customer Portal, hosted invoices). No card data touches this site.

## Approved founding offer

- First 10 shops: $197/month, locked in as long as they stay; standard price after the founding 10 is $297/month.
- No setup fee. 400 call minutes are included monthly; extra minutes are $0.35 each, with notice before any overage is billed.
- Price: `price_1UngyXD5K7qkLdipP66oxgHy`
- Payment Link: https://buy.stripe.com/00w28q4fI8KqctwfkWg3604
- Jacob created these Stripe objects. Do not change Stripe; legacy prices and links remain untouched until deployment and separate approval.

## Legacy Price A/B test (not the current lead-response offer)

| Variant | Site shows | Stripe price lookup key |
|---|---|---|
| a | $29/month, no setup fee | `plan_a_29` |
| b | $99/month + $299 one-time setup | `plan_b_99` + setup product |

- Assignment: inline script in `<head>` of every page, 50/50, saved in `localStorage.tt_pv`. `?pv=a` or `?pv=b` forces a variant (use one per Meta ad set).
- Markup: `<span class="pv-a">` / `<span class="pv-b">`; `templates` use the `pvp` filter to swap "$29/month" in content text.
- Tracking: every GA4 event carries `price_variant`; `generate_lead` value is 29 or 99. Both Netlify forms store `price_variant`, and the lead SMS alert shows it.
- After a plan is approved, send the customer the subscription link for **their** variant (shown in the lead record).
- Read the result per variant: leads per visitor, plans accepted, paid subscriptions, and revenue per visitor. Register `price_variant` as an event-scoped custom dimension in GA4 Admin to break reports down by it.

## Legacy catalog

| Item | Price | Tax code |
|---|---|---|
| Build Reservation | $49 one-time, refundable | `txcd_10103001` (SaaS, business use) |
| Tool Plan | $29/mo (a) or $99/mo (b) | `txcd_10103001` |
| Tool Setup | $299 one-time (variant b) | `txcd_10103001` |
| Coupon / promo code `RESERVED49` | $49 off once (reservation credit) | |

All prices are tax-exclusive; Payment Links have `automatic_tax` on. Stripe collects no tax in a state until a registration is added there (Dashboard, Tax, Registrations).

## Sandbox (acct_1UkquDD9YEu3DPgf, test mode)

- Reservation: https://buy.stripe.com/test_6oU28r5kCeFm1dTgTGgbm00 (returns to `/thanks?reserved=1`)
- Plan A: https://buy.stripe.com/test_00w14neVc68Q1dTfPCgbm01
- Plan B: https://buy.stripe.com/test_dRm9ATeVccxe09P1YMgbm02
- Customer portal login: https://billing.stripe.com/p/login/test_6oU28r5kCeFm1dTgTGgbm00

## Legacy live links (acct_1Ukt6iD5K7qkLdip, "Trade Toolsmith")

- Legacy reservation (not exposed on the current site): https://buy.stripe.com/cNi7sKh2ubWC5142yag3600 (price `price_1UktKSD5K7qkLdip9EpL3iWS`)
- Plan A $29/mo: https://buy.stripe.com/dRmdR85jM9Ou5142yag3601 (price `price_1UktKSD5K7qkLdipak2n0jmG`)
- Plan B $99/mo + $299 setup: https://buy.stripe.com/5kQ9AScMe2m26584Gig3602 (prices `price_1UktKSD5K7qkLdipOhNnTR28` + `price_1UktKTD5K7qkLdipHupBsneg`)
- Customer portal login: https://billing.stripe.com/p/login/cNi7sKh2ubWC5142yag3600 (config `bpc_1UktKUD5K7qkLdipOWYRqHvg`)
- Webhook endpoint `we_1UktKUD5K7qkLdipzsl0lpQG`; `STRIPE_API_KEY` and `STRIPE_WEBHOOK_SECRET` are set in Netlify (functions scope, production).
- Tax head office: 307 Rochelle Avenue, Monroe, LA 71201. No registrations yet.

## Webhook

`netlify/functions/stripe-webhook.js` at `/.netlify/functions/stripe-webhook`. Env vars: `STRIPE_API_KEY` (restricted live key: read Checkout Sessions, Subscriptions, Invoices), `STRIPE_WEBHOOK_SECRET`, optional `STRIPE_CONTEXT` for organization keys. Events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`, `invoice.payment_failed`, `charge.refunded`, `charge.dispute.created`.
