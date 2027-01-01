# Call Archie

A voice conversation with Archie in the browser: the day's brief told like a radio show you can interrupt. It is its own
uv project (not part of the workspace), its own Railway service, and never writes to Archie's data.

```
cd services/call-archie
uv run pytest
CALL_ARCHIE_PASSCODE=<20+ characters> CALL_ARCHIE_INSECURE_COOKIE=1 uv run call-archie   # http://localhost:8000
```

A local call also needs `ANTHROPIC_API_KEY`, `DEEPGRAM_API_KEY` and `CARTESIA_API_KEY` in the environment.

`scripts/scripted_call.py <url>` calls a running service with synthetic speech and checks the turn and interruption
rules (needs ffmpeg with flite). It spends real API credits.

## News

The open brief is read when the call starts, most important story first. Code keeps the place and the model tells each
story; after 2 seconds of quiet (4 after an answer) the next one starts. A story counts as heard once two sentences of it
have played, and heard stories are skipped on later calls. When nothing is left and it stays quiet, Archie asks if you
are there and then hangs up.

It can look things up with the current story's newsletters, your library and the web. It reads Archie's database as the
account that `archie` creates on start when `CALL_ARCHIE_DB_PASSWORD` is set.

## Settings

| Variable | Meaning |
|---|---|
| `CALL_ARCHIE_ENABLED` | `false` switches calls and the page off |
| `CALL_ARCHIE_PASSCODE` | signs you in to the page; 20 characters or more |
| `CALL_ARCHIE_DATA` | where calls are saved (the volume, `/data` on Railway) |
| `CALL_ARCHIE_MODEL`, `CALL_ARCHIE_VOICE` | Claude model and Cartesia voice |
| `ARCHIE_DATABASE_URL`, `OWNER_EMAILS` | Archie's database (read-only account) and whose news to read; unset, there is no news or library |
| `OPENAI_API_KEY` | embeds library searches; unset, they match words only |

The page shows each call live from the same events that are saved: the conversation, a timeline of the last ten seconds,
time per stage and every event. When you interrupt, it shows what was thrown away: the words Archie never said, and any
lookup or reply it was still working on. Picking one of your turns replays its audio. `page/fold.js` turns events into
what is shown and `page/view.js` draws it.

Calls are saved as events in `calls.db` and audio as MP3, deleted after 30 days. Signed in, `/calls` lists the latest
calls, `/calls/<id>` gives one call's events and `/calls/<id>/audio?start=&end=` a stretch of its recording.

## Switching it off or removing it

**Switch it off:** set `CALL_ARCHIE_ENABLED` to `false` in Railway. Calls and the page stop, and no AI or speech
service is used. Saved calls stay. The idle service still costs a little.

**Remove it:**

1. Merge a pull request that deletes `services/call-archie/` and its changes elsewhere: the `call-archie` entry in
   `.railway/railway.ts`, the excludes in the root `pyproject.toml`, and its job in `.github/workflows/python.yaml`.
2. Apply the Railway file, which deletes the service and its volume, saved calls included.
3. Delete the Deepgram and Cartesia keys.
4. Drop the database account (`DROP OWNED BY railway_call_archie; DROP ROLE railway_call_archie;`) and remove
   `CALL_ARCHIE_DB_PASSWORD`, its setup in `services/api/archie_api/launch.py` and `packages/archie-db/archie_db/read_role.py`.
