#!/usr/bin/env bash
# The offline-sync flow: log in with the backend up, add a link with it down, bring it back, watch the link sync.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

API="${ARCHIE_API_URL:-http://localhost:8000}"

LOG_FILE="${TMPDIR:-/tmp}/archie-offline-backend.log"
BACKEND_PID=""

start_backend() {
  # Job control gives the backend its own process group so `stop_backend` can take down make, uv and uvicorn together.
  set -m
  make start-local >>"$LOG_FILE" 2>&1 &
  BACKEND_PID=$!
  set +m

  until curl -fs $API/health >/dev/null 2>&1; do
    kill -0 "$BACKEND_PID" 2>/dev/null || { echo "backend exited early; see $LOG_FILE"; exit 1; }
    sleep 1
  done
}

stop_backend() {
  [ -n "$BACKEND_PID" ] || return 0
  kill -TERM -- "-$BACKEND_PID" 2>/dev/null || true

  # Bounded: a health check that keeps answering means this script's backend isn't what is serving $API.
  local waited=0
  while curl -fs $API/health >/dev/null 2>&1; do
    if [ "$waited" -ge 60 ]; then
      echo "backend still answering on $API (another backend running?)"
      exit 1
    fi
    waited=$((waited + 1))
    sleep 0.5
  done
  BACKEND_PID=""
}

trap stop_backend EXIT

start_backend
maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/offline_1_login.yaml

stop_backend
maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/offline_2_add.yaml

start_backend
maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test maestro/offline_3_synced.yaml
