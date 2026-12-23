# ai-receptionist

Trade Toolsmith AI receptionist MVP: answers missed calls by voice, captures leads, alerts the owner.

This repo holds everything for the AI receptionist: the code, spec, Retell agent config and tests.
It started as a copy of the Trade Toolsmith app (lead board, alerts, voice handlers), because the receptionist reuses them.
The live Trade Toolsmith product still runs from `figurequick/tradetoolsmith`; nothing here is deployed.

## Where things are

| Path | What |
|---|---|
| `docs/ai-receptionist/AI_RECEPTIONIST_MVP_SPEC.md` | MVP scope, call script, consent wording, 20-call test plan |
| `netlify/functions/twilio-voice.js` | Hands the call to Retell when `client.ai_receptionist` is true; otherwise press-2 |
| `netlify/functions/voice-ai-bridge.js` | Twilio callbacks: fallback, emergency transfer to the owner |
| `netlify/functions/retell-webhook.js` | Signed `call_analyzed` webhook: lead to board, owner alert, consented text |
| `netlify/functions/retell-transfer.js` | Signed Retell tool webhook: transfer the active call to the configured owner |
| `netlify/lib/retell.js`, `netlify/lib/voice-fallback.js` | Retell registration and signature check; shared press-2 TwiML |
| `retell/` | Retell LLM and agent config used to create the agent (no secrets) |
| `tools/ai-receptionist/test.js` | Mocked tests, no live calls or texts |

## Checks

```bash
bash tools/check-js.sh
node tools/ai-receptionist/test.js
```

## Rules

- No production deploys, Twilio changes or live texts without Jacob's explicit approval.
- Texts go only to callers who said a clear yes on the call; marketing needs written consent.
- Required env vars: `RETELL_API_KEY`, `RETELL_AGENT_ID` (plus the existing Trade Toolsmith ones). Optional: `RETELL_WEBHOOK_KEY` to verify webhooks with a separate Retell webhook key.
