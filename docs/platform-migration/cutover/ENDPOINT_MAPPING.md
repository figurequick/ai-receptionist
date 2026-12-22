# Controlled Endpoint Mapping

Production remains active until founder/manual approval.

| Flow | Current production endpoint | Staging modern endpoint |
|---|---|---|
| Health | https://tradetoolsmith.com/.netlify/functions/health | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/health |
| Monitor | https://tradetoolsmith.com/.netlify/functions/monitor | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/monitor |
| Forms event | https://tradetoolsmith.com/.netlify/functions/submission-created | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/submission-created |
| Retell analysis | https://tradetoolsmith.com/.netlify/functions/retell-webhook | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/retell-webhook |
| Retell transfer | https://tradetoolsmith.com/.netlify/functions/retell-transfer | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/retell-transfer |
| Twilio voice | https://tradetoolsmith.com/.netlify/functions/twilio-voice | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/twilio-voice |
| Twilio SMS | https://tradetoolsmith.com/.netlify/functions/twilio-sms | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/twilio-sms |
| SMS status | https://tradetoolsmith.com/.netlify/functions/sms-status | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/sms-status |
| Stripe | https://tradetoolsmith.com/.netlify/functions/stripe-webhook | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/stripe-webhook |
| Lead board | https://tradetoolsmith.com/.netlify/functions/board | https://tradetoolsmith-api-staging.netlify.app/.netlify/functions/board |

## Not changed

- Production provider webhook URLs
- Production DNS
- Production schedules
- Production environment values
- Production static homepage
- Customer-facing Twilio/Retell/Stripe routing
