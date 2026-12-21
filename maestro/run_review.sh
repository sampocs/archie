#!/usr/bin/env bash
# The review flow: log in as the owner's user, seed a chat holding a three-card set without a model, then save it and
# review its cards from Today. Run from the repo root with the backend up (`make start-local`).
# Spends a few cents: one Haiku grade of a typed answer.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/newsletter_1_login.yaml

# The key stays in a variable and is never printed.
KEY=$(curl -fsS -X POST "$API/test/session" -H 'content-type: application/json' -d '{"apple_sub":"test-user"}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["session_key"])')

curl -fsS -X POST "$API/test/card-sets" \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  --data-binary @maestro/fixtures/chat_cards.json >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/review.yaml
