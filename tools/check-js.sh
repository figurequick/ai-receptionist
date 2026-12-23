#!/bin/bash
# Syntax-check all site JS and Netlify functions before deploying. Fail hard on any error.
set -e
FAILED=0
for f in site/assets/*.js netlify/functions/*.js netlify/lib/*.js; do
  [ -f "$f" ] || continue
  if ! node --check "$f" 2>/tmp/jscheck-err; then
    echo "SYNTAX ERROR in $f:"
    cat /tmp/jscheck-err
    FAILED=1
  fi
done
if [ "$FAILED" = "1" ]; then echo "JS check FAILED — do not deploy"; exit 1; fi
echo "JS check passed"
