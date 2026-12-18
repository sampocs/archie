#!/usr/bin/env bash
# The Claude chat import flow: paste a shared Claude chat's link into Add, import it into Ask and land in the chat
# with Make cards offered. Run from the repo root with the backend up (`make start-local`) and the simulator online.
# Spends nothing on models; it reads the chat from claude.ai. CLAUDE_SHARE_URL names the chat to import.
set -euo pipefail

cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/openjdk@17/bin:$HOME/.maestro/bin:$PATH"

if [[ -z "${CLAUDE_SHARE_URL:-}" ]]; then
  echo "Set CLAUDE_SHARE_URL to a claude.ai/share/... link" >&2
  exit 1
fi

maestro ${MAESTRO_DEVICE:+--device "$MAESTRO_DEVICE"} test -e CLAUDE_SHARE_URL="$CLAUDE_SHARE_URL" maestro/claude_import.yaml
