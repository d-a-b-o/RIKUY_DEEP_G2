#!/usr/bin/env bash
set -euo pipefail

curl --fail --silent --show-error --retry 12 --retry-all-errors --retry-delay 5 \
  --max-time 30 --output /dev/null --write-out 'Primera respuesta HTTP %{http_code} en %{time_total} s\n' \
  "$SITE_URL/api/health"
curl --fail --silent --show-error --max-time 30 -H "Origin: $SITE_URL" -D - "$MANIFEST_URL" |
  tr -d '\r' | awk -v origin="$SITE_URL" '
    tolower($1) == "access-control-allow-origin:" && $2 == origin { allowed = 1 }
    END { exit !allowed }
  '
directory=$(mktemp -d)
trap 'rm -f -- "$directory/cookies"; rmdir -- "$directory"' EXIT
python -c 'import json,os; print(json.dumps({"email":"inspector@demo.rikuydeep.test","password":os.environ["DEMO_PASSWORD"]}))' |
  curl --fail --silent --show-error --max-time 30 --output /dev/null \
    -H "Origin: $SITE_URL" -H 'Content-Type: application/json' --data-binary @- \
    --cookie-jar "$directory/cookies" "$SITE_URL/api/auth/sign-in/email"
curl --fail --silent --show-error --max-time 30 --cookie "$directory/cookies" "$SITE_URL/panel/inspeccion" |
  python -c 'import os, sys; sys.exit(os.environ["MANIFEST_URL"] not in sys.stdin.read())'
if (( DEMO_MINUTES > 0 )); then
  echo "Ventana máxima de demo: $DEMO_MINUTES min. $SITE_URL"
  sleep "$(( DEMO_MINUTES * 60 ))"
fi
