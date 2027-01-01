#!/usr/bin/env bash
# Renders a video in the background: render.sh <name>. Writes <name>.mp4, and <name>.log ends with "@hf-result" when done.
# A 2.5 minute video takes about 3 minutes. It is detached because a render stops when the shell that started it exits.
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")/$1"
# So a failed render can't leave the last one looking new.
rm -f "../$1.mp4" "../$1.log"
DO_NOT_TRACK=1 nohup npx --yes hyperframes@0.10.84 render -f 30 -q delivery -w 4 -o "../$1.mp4" >"../$1.log" 2>&1 </dev/null &
