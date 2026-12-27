#!/usr/bin/env bash
# The blocked-page flow: save a page that answers the server 403 and check that the phone reads it instead. Run from the
# repo root with the backend up (`make start-local`), whose dev route serves the page. Spends nothing on models.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test -e PAGE_URL="$API/test/blocked-page" maestro/blocked_page.yaml
