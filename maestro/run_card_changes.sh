#!/usr/bin/env bash
# The card-changes flow: log in, give the user a card (a seeded card set saved through the route), seed a chat about
# that card holding a card-changes proposal (the card edited, one card added) without a model, then apply and undo it
# on the card's page. Run from the repo root with the backend up (`make start-local`).
# Spends nothing on models (the card-set save queues one embedding of its item).
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/newsletter_1_login.yaml

# The key stays in a variable and is never printed.
KEY=$(curl -fsS -X POST "$API/test/session" -H 'content-type: application/json' -d '{"apple_sub":"test-user"}' \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["session_key"])')

# The user's cards: the chat-cards fixture's set, saved whole into a Chat item.
SET_ID=$(curl -fsS -X POST "$API/test/card-sets" \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  --data-binary @maestro/fixtures/chat_cards.json \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["id"])')
curl -fsS -X POST "$API/ask/card-sets/$SET_ID/save" \
  -H "Authorization: Bearer $KEY" \
  -H 'content-type: application/json' \
  -d '{"kept": [0, 1, 2]}' >/dev/null

# The revoke card's id, read from the user's synced rows the way the phone pulls them.
CARD_ID=$(ARCHIE_KEY="$KEY" python3 - "$API" <<'PY'
import json, os, sys, urllib.request

api = sys.argv[1]
question = "Why is a JWT hard to revoke before it expires?"
since = 0
while True:
    request = urllib.request.Request(f"{api}/sync/pull?since={since}", headers={"Authorization": f"Bearer {os.environ['ARCHIE_KEY']}"})
    page = json.load(urllib.request.urlopen(request))
    card = next((card for card in page["rows"]["cards"] if card["question"] == question and card["deleted_at"] is None), None)
    if card is not None:
        print(card["id"])
        break
    if not page["more"]:
        sys.exit("the saved card never came back from /sync/pull")
    since = page["position"]
PY
)

# A chat about that card whose answer proposes the card narrowed (keeps its history) plus a new card on its item.
CARD_CHANGES=$(python3 - "$CARD_ID" <<'PY'
import json, sys
card_id = sys.argv[1]
changes = [
    {"change": "edited", "card_id": card_id, "kind": None,
     "question": "Why can't a JWT be revoked early?", "answer": "Its signature stays valid until it expires.",
     "detail": ["Nothing is looked up per request."]},
    {"change": "new", "card_id": None, "kind": "concept",
     "question": "What can cut a JWT's life short?", "answer": "A server-side denylist.", "detail": []},
]
# A long answer, so the proposal starts below the first screen and the flow can scroll it away to bring up the bar.
answer = "\n\n".join([
    "This card asks two things at once: why a JWT can't be revoked, and what could cut one short.",
    "A JWT is checked by its signature alone. Nothing is looked up per request, so the server has no record to "
    "delete, and the token stays valid until its exp passes.",
    "Cutting one short needs state the token was meant to avoid: a server-side denylist checked on every request, "
    "or short lifetimes with refresh tokens.",
    "Splitting it keeps the first card about the signature, with its review history, and gives the denylist its own "
    "card, so each one asks one thing.",
    "Here's the split:",
])
print(json.dumps({"card_id": card_id, "description": "Split the revoke card in two", "changes": changes,
                  "answer": answer}))
PY
)
curl -fsS -X POST "$API/test/card-changes" -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d "$CARD_CHANGES" >/dev/null

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/card_changes.yaml
