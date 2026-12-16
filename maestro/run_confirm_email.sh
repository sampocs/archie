#!/usr/bin/env bash
# The signup-confirmation flow: log in, deliver TLDR's "confirm your signup" email through the ingest endpoint, then confirm it from Library.
# Run from the repo root with the backend already up (`make start-local`); needs INGEST_SECRET in .env or the environment. Spends nothing.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"
PSQL="${ARCHIE_PSQL:-docker compose exec -T postgres psql -q -U archie archie}"

if [ -z "${INGEST_SECRET:-}" ] && ! grep -qs '^INGEST_SECRET=' .env; then
  echo "INGEST_SECRET is not set in .env; the ingest endpoint needs it to accept the email"
  exit 1
fi

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/newsletter_1_login.yaml

TOKEN=$($PSQL -tAc "SELECT ingest_token FROM users WHERE apple_sub = 'test-user'" | tr -d '[:space:]')
SECRET="${INGEST_SECRET:-$(grep '^INGEST_SECRET=' .env | cut -d= -f2-)}"

curl -fsS -X POST $API/ingest/email \
  -H "content-type: message/rfc822" \
  -H "x-ingest-secret: $SECRET" \
  -H "x-ingest-to: $TOKEN@local.test" \
  -H "x-ingest-from: dan@tldrnewsletter.com" \
  --data-binary @services/api/tests/fixtures/newsletters/tldr_confirm.eml >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/confirm_email.yaml
