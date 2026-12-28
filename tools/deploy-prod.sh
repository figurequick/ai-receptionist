#!/usr/bin/env bash
# Gated production deploy — the ONLY supported way to ship brain/system changes.
# MLOps & release discipline enforced structurally: build & pricing sync happen BEFORE
# certification, and every critical suite runs on the exact built artifact BEFORE deploy.
set -e
cd "$(dirname "$0")/.."

echo "== GATE 1: brain regression suite (9 scenarios, 35 judges) =="
if [ -n "$ANTHROPIC_API_KEY" ]; then
  node tools/brain-regression/run.js || { echo "DEPLOY BLOCKED: regression failures — fix or update baseline deliberately"; exit 1; }
else
  echo "WARNING: no ANTHROPIC_API_KEY in env — regression suite skipped."
  echo "For brain.js changes this gate is mandatory; for non-brain deploys it is advisory."
  BRAIN_CHANGED=0
  if git diff --cached --name-only HEAD 2>/dev/null | grep -q "brain\.js"; then BRAIN_CHANGED=1; fi
  if git rev-parse --verify origin/main >/dev/null 2>&1; then
    if git diff --name-only origin/main...HEAD 2>/dev/null | grep -q "brain\.js"; then BRAIN_CHANGED=1; fi
  elif git log -1 --name-only --format= 2>/dev/null | grep -q "brain\.js"; then
    BRAIN_CHANGED=1
  fi
  if [ "$BRAIN_CHANGED" -eq 1 ]; then
    echo "DEPLOY BLOCKED: brain.js changed but the suite cannot run without ANTHROPIC_API_KEY"; exit 1
  fi
fi

echo "== GATE 2: syntax & load check all functions =="
for f in netlify/functions/*.js netlify/lib/*.js; do
  node -e "require('./$f')" 2>/dev/null || node --check "$f" || { echo "DEPLOY BLOCKED: $f broken"; exit 1; }
done

echo "== GATE 3: build CSS and synchronize approved offer pricing =="
npm run build:home-css || { echo "DEPLOY BLOCKED: homepage CSS build failed"; exit 1; }
node tools/build-pricing.js || { echo "DEPLOY BLOCKED: pricing sync failed"; exit 1; }
node tools/build-pricing.js --check || { echo "DEPLOY BLOCKED: pricing verification failed"; exit 1; }

echo "== GATE 4: full certification, activation, billing, and unified suites (post-build) =="
npm run test:activation || { echo "DEPLOY BLOCKED: activation/billing/lead-board suites failed"; exit 1; }
npm run test:presentation || { echo "DEPLOY BLOCKED: account/setup presentation suites failed"; exit 1; }
npm run test:functions-modern || { echo "DEPLOY BLOCKED: modern function compatibility suite failed"; exit 1; }
npm run test:redesign || { echo "DEPLOY BLOCKED: homepage redesign certification failed"; exit 1; }
node tests/first-60-second-value.test.js || { echo "DEPLOY BLOCKED: first-60-second-value failed"; exit 1; }
node tests/personalized-demo.test.js || { echo "DEPLOY BLOCKED: personalized-demo suite failed"; exit 1; }
node tests/pricing-single-source.test.js || { echo "DEPLOY BLOCKED: pricing-single-source suite failed"; exit 1; }
node tests/customer-journey-copy.test.js || { echo "DEPLOY BLOCKED: customer-journey-copy suite failed"; exit 1; }
node tests/reliability-core.test.js || { echo "DEPLOY BLOCKED: reliability-core suite failed"; exit 1; }
node tests/sitewide-customer-pages.test.js || { echo "DEPLOY BLOCKED: sitewide-customer-pages suite failed"; exit 1; }

echo "== deploying =="
echo "NOTE: Using --build so Netlify parses netlify.toml and registers ALL 13 scheduled functions (including provision-sweep)."
echo "Do NOT use --dir/--functions bypass flags; verify 13 schedules + 47 functions before enabling SELF_SERVE_ENABLED/SELF_SERVE_RELEASE_APPROVED."
netlify deploy --prod --build

echo "== deployed. smoke check =="
sleep 5
curl -sf -o /dev/null -w "site: %{http_code}\n" https://tradetoolsmith.com/ || { echo "DEPLOY FAILED: site smoke check failed"; exit 1; }
curl -sf -o /dev/null -w "monitor: %{http_code}\n" "https://tradetoolsmith.com/.netlify/functions/monitor" || { echo "DEPLOY FAILED: monitor check failed"; exit 1; }
npm run test:redesign:live || { echo "DEPLOY FAILED: production redesign certification failed"; exit 1; }
