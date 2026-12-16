#!/usr/bin/env bash
# The newsletter flow: log in, deliver a newsletter through the ingest endpoint, then queue it, undo, and make review cards from it.
# Run from the repo root with the backend already up (`make start-local`); needs the owner's keys and INGEST_SECRET in .env.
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

# A fresh database knows no senders, so each newsletter waits for approval; allow the fixture's sender by display name
# (the test user has no email, which `archie-allow-sender` needs, so this inserts the same rows it would).
allow_sender() {
  $PSQL -v ON_ERROR_STOP=1 -v name="$1" <<'SQL'
WITH owner AS (SELECT id FROM users WHERE apple_sub = 'test-user'),
  created AS (
    INSERT INTO newsletter_senders (id, user_id, label, status, change_seq)
    SELECT gen_random_uuid(), id, :'name', 'allowed', nextval('change_seq') FROM owner
    RETURNING id, user_id
  )
INSERT INTO newsletter_sender_identifiers (sender_id, user_id, kind, value)
SELECT id, user_id, 'name', lower(btrim(regexp_replace(:'name', '[\t\n\v\f\r\x1c-\x1f \x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+', ' ', 'g'), ' ')) FROM created;
SQL
}

allow_sender "Morning Brew"

curl -fsS -X POST $API/ingest/email \
  -H "content-type: message/rfc822" \
  -H "x-ingest-secret: $SECRET" \
  -H "x-ingest-to: $TOKEN@local.test" \
  -H "x-ingest-from: crew@morningbrew.com" \
  --data-binary @services/api/tests/fixtures/newsletters/morning_brew.eml >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/newsletter_2_go_deeper.yaml
