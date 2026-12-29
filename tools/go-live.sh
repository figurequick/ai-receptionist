# Orchestrates everything once Twilio+Anthropic keys are provided.
# Run with env: TWILIO_ACCOUNT_SID TWILIO_AUTH_TOKEN ANTHROPIC_API_KEY NETLIFY_AUTH_TOKEN ADMIN_SECRET
set -e
SITE=a6a81c7a-2928-4384-b042-0887792c4905
echo "1. setting Netlify env vars..."
for KV in "TWILIO_ACCOUNT_SID=$TWILIO_ACCOUNT_SID" "TWILIO_AUTH_TOKEN=$TWILIO_AUTH_TOKEN" "ANTHROPIC_API_KEY=$ANTHROPIC_API_KEY" "ADMIN_SECRET=$ADMIN_SECRET"; do
  K="${KV%%=*}"; V="${KV#*=}"
  curl -s -X PATCH -H "Authorization: Bearer $NETLIFY_AUTH_TOKEN" -H "Content-Type: application/json" \
    "https://api.netlify.com/api/v1/sites/$SITE/env" \
    -d "[{\"key\":\"$K\",\"scopes\":[\"functions\"],\"values\":[{\"value\":\"$V\",\"context\":\"all\"}]}]" > /dev/null
  echo "  set $K"
done
echo "2. done — next: production deploy, then provision-demo.py"
