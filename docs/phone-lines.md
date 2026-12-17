# Trade Toolsmith phone lines

All numbers are in the same Twilio account. Their calls and texts are handled by tradetoolsmith.com (Netlify functions).
Last verified: 2026-12-17.

Only the Demo line is SMS-capable.

| Number | Job | Calls go to | Texts go to | Give it to |
|---|---|---|---|---|
| **(318) 515-8267** | **Demo line.** AI receptionist answers as "Acadiana Plumbing & HVAC" (client `demo-ridgeline`) | AI receptionist (Retell). Emergencies transfer to Jacob's cell. Falls back to press-2 if the AI is down | Demo AI texting | Prospects: "call this number and try it" |
| **(318) 768-8330** | **Outreach line.** Caller ID on pipeline click-to-call | Forwards straight to Jacob's cell (`outreach-voice`), showing the caller's number | Voice + board/email only — no texts sent (carrier-blocked, `sms_disabled: true`) | Nobody directly. Prospects see it when Jacob calls them |
| **(318) 374-6366** | **Trade Toolsmith support line** (client `tt-support`). Listed on the website | Rings Jacob's cell about 15 seconds first (`ring_owner_first: true`), then the existing missed-call flow: greeting, no-text voice prompt, and owner alert | Voice + board/email only — no texts sent (carrier-blocked, `sms_disabled: true`) | Website visitors and customers |
| **(844) 335-1865** | **Trade Toolsmith sales line** (client `tt-sales`) | Rings Jacob's cell about 15 seconds first (`ring_owner_first: true`), then the existing missed-call flow, same as support | Voice + board/email only — no texts sent (carrier-blocked, Twilio 30032 toll-free unverified; `sms_disabled: true`) | Spare. Not published right now |
| **(855) 679-5203** | **Unused** toll-free number (no client) | "Please try again in a moment," then hang up | Not handled | Nobody. Don't give it out |

Jacob's cell: (337) 329-0173. It receives owner alerts, emergency transfers and outreach callbacks.

## Rules
- Never give prospects the outreach line as the demo. The demo is always **(318) 515-8267**.
- Never cold call from Jacob's personal cell. Use pipeline click-to-call, which shows (318) 768-8330.
- Each paying customer gets their own new number at onboarding, mapped to their client record.

## Where each is configured
- **Twilio number webhooks** (Console → Phone Numbers): (318) 768-8330 uses `/.netlify/functions/outreach-voice` and `/.netlify/functions/outreach-sms`. All other numbers use `twilio-voice` and `twilio-sms`.
- **Netlify production env:** `PIPELINE_CALLER_ID` and `OUTREACH_NUMBER` are `+13187688330`. `PIPELINE_OWNER_CELL` is unset (defaults to Jacob's cell). Env changes need a production redeploy.
- **Client records** (number → business, AI on/off): `client-admin` function, `{secret, list:true}`.
- **A2P messaging service** `trade-toolsmith-messaging`: includes (318) 515-8267, (318) 374-6366 and (318) 768-8330.

## Combined lead board

- One board for all Trade Toolsmith lines: https://tradetoolsmith.com/b/trade-2d2mxz (keep private; the link is the password).
- Each lead is tagged with the line it came in on: **Support** (318) 374-6366, **Sales** (844) 335-1865, **Demo** (318) 515-8267, **Outreach** (318) 768-8330.
- Owner alerts from all four lines link to this board.
- Config (client records, set via `client-admin`): after creating `tt-outreach`, add it to `tt-support.board_merge` and set `board_label: "Outreach"`; `tt-sales` and `demo-ridgeline` have `board_label` plus `board_link` set to the URL above.
- Repeatable for any customer with several numbers: set `board_merge` on the main client and `board_label`/`board_link` on the others. No code change.
