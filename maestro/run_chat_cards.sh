#!/usr/bin/env bash
# The chat-cards flow: log in, seed a chat holding a card-set proposal without a model, then save it with one card
# unticked and one take ticked, and open the Library item it made; then browse and practice those cards on the Review tab, and open the take. Last, a second
# chat whose set is followed by one more exchange, saved from the Save beside Update cards at the end of the chat. Run from the repo root with the backend up (`make start-local`).
# Spends nothing on models (the save queues one embedding of the item).
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/newsletter_1_login.yaml

# The key stays in a variable and is never printed.
KEY=$(curl -fsS -X POST "$API/test/session" -H 'content-type: application/json' -d '{"apple_sub":"test-user"}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["session_key"])')

# A new chat whose answer proposes the fixture's cheat sheet and three cards; the phone pulls it on its next sync.
curl -fsS -X POST "$API/test/card-sets" \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  --data-binary @maestro/fixtures/chat_cards.json >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/chat_cards.yaml maestro/review_browse.yaml

# The facts the worker would have looked up for the take that flow saved.
curl -fsS -X POST "$API/test/take-facts" \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  --data-binary @maestro/fixtures/take_facts.json >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/chat_takes.yaml

# The same cards under another title, with a follow-up exchange after them, so the set is open above the last answer.
python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); d.update(title="Cookie flags", follow_up="Does SameSite matter here?"); print(json.dumps(d))' \
  maestro/fixtures/chat_cards.json \
  | curl -fsS -X POST "$API/test/card-sets" \
    -H "Authorization: Bearer $KEY" \
    -H 'content-type: application/json' \
    --data-binary @- >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/chat_cards_update.yaml
