#!/usr/bin/env bash
# Gated production deploy — the ONLY supported way to ship brain/system changes.
# MLOps discipline enforced structurally: validation runs BEFORE deploy, not after.
# A failing gate means nothing ships. Fast rollback path: git revert + rerun this script.
set -e
cd "$(dirname "$0")/.."

echo "== GATE 1: brain regression suite (9 scenarios, 35 judges) =="
if [ -n "$ANTHROPIC_API_KEY" ]; then
  node tools/brain-regression/run.js || { echo "DEPLOY BLOCKED: regression failures — fix or update baseline deliberately"; exit 1; }
else
  echo "WARNING: no ANTHROPIC_API_KEY in env — regression suite skipped."
  echo "For brain.js changes this gate is mandatory; for non-brain deploys it is advisory."
  if git diff --cached --name-only HEAD 2>/dev/null | grep -q "brain.js" || git log -1 --name-only --format= 2>/dev/null | grep -q brain.js; then
    echo "DEPLOY BLOCKED: brain.js changed but the suite cannot run without the key"; exit 1
  fi
fi

echo "== GATE 2: syntax check all functions =="
for f in netlify/functions/*.js netlify/lib/*.js; do node -e "require('./$f')" 2>/dev/null || node --check "$f" || { echo "DEPLOY BLOCKED: $f broken"; exit 1; }; done

echo "== GATE 3: rebuild approved homepage assets =="
npm run build:home-css || { echo "DEPLOY BLOCKED: homepage CSS build failed"; exit 1; }

echo "== GATE 4: approved homepage redesign certification =="
npm run test:redesign || { echo "DEPLOY BLOCKED: homepage redesign certification failed"; exit 1; }

echo "== GATE 5: synchronize approved offer pricing =="
node tools/build-pricing.js || { echo "DEPLOY BLOCKED: pricing generation failed"; exit 1; }

echo "== deploying =="
netlify deploy --prod --dir=site --functions=netlify/functions
echo "== deployed. smoke check =="
sleep 5
curl -sf -o /dev/null -w "site: %{http_code}\n" https://tradetoolsmith.com/ || { echo "DEPLOY FAILED: site smoke check failed"; exit 1; }
curl -sf -o /dev/null -w "monitor: %{http_code}\n" "https://tradetoolsmith.com/.netlify/functions/monitor" || { echo "DEPLOY FAILED: monitor check failed"; exit 1; }
npm run test:redesign:live || { echo "DEPLOY FAILED: production redesign certification failed"; exit 1; }
