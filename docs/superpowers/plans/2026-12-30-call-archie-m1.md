# Call Archie milestone 1: basic conversation

Spec: job-search-2026 `docs/superpowers/specs/2026-12-29-call-archie-design.md`. Goal: open a page, talk to Archie,
interrupt it, get an answer. Turn and interruption rules included; events and audio saved from the start.

## Shape
- `services/call-archie/` is its own uv project (not a workspace member), Pipecat 1.19, own Dockerfile and Railway
  service with a volume at `/data`.
- Pipeline: websocket in → Deepgram Nova-3 → user turn (Silero VAD, Smart Turn, LLM mark) → Claude Haiku 5.5 →
  Cartesia Sonic → websocket out → recorder → spoken-words context.
- Audio protocol: binary 16 kHz PCM up, binary 24 kHz PCM and JSON events down.

## Pieces, in order
1. `config`, `events`, `memory` (SQLite events + MP3 recording, 30-day cleanup).
2. `turns`: hold 0.5 s on a 0.5–0.8 score (2 s of silence below 0.5); only real words interrupt Archie; marks wait 4 s.
3. `call` (pipeline + event taps), `server` (passcode cookie, one call, 30 minutes, off switch), `page`.
4. Unit tests: ack rule, hold rule, never-spoken text, passcode refused. CI job, railway.ts, root excludes.
5. `scripts/scripted_call.py`: end-to-end calls with synthetic speech against the deployed service.

Not in this milestone: news, tools, past calls, live page, phone, recorded failure message.
