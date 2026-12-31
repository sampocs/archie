# Archie

Archie is a personal "second brain": it turns the podcasts, articles, videos and newsletters a user
shares into summaries, primers and spaced-repetition cards, on an iPhone app that works offline.
This repo holds the Python backend (a uv workspace: `packages/` libraries (`archie-llm` is the model layer shared by the worker and the API), `services/` deployables:
the FastAPI `api` and the background `worker`), the Expo app in `app/`, Maestro flows in `maestro/`,
and product/engineering docs in `docs/`. `spikes/` is reference-only throwaway code.

Product behavior lives in `docs/superpowers/specs/2026-10-26-product-scope.md` (the single source of
truth); how it's built lives in `docs/superpowers/specs/2026-11-02-backend-architecture-design.md`.

## Commands

- `make install` — `uv sync` the workspace
- `make lint` — ruff check, ruff format check, mypy; `make format` fixes; `make tidy` does both
- `make test` — all Python tests on up to 8 parallel workers (Postgres tests skip without a database)
- `make db-up` / `make db-down` — local Postgres + pgvector on `127.0.0.1:5434` (dbs `archie`, `archie_test`)
- `make test-db` — only the Postgres-backed tests (about 40 seconds), against this worktree's test database; each
  pytest-xdist worker makes its own copy (`archie_test_gw0`, ...)
- `make start-api-local` / `make start-worker-local` — run against the local dev database
- `make migrate-local` — apply migrations to the local dev database
- `make start-local` — API + worker together, as the container runs them
- `make reset-local-data` — empty the local dev database's synced data
- `make maestro-affected` — only the Maestro flows this branch's changes could break (`FREE_ONLY=1` skips paid
  ones; `python3 scripts/maestro_affected.py` prints the plan without running it). Prefer it to the full set.
- GitHub Actions `E2E` workflow — the free Maestro flows on a macOS runner, only when Sam's Mac is unreachable: label
  the PR `e2e` or `gh workflow run e2e.yaml --ref <branch>` (see `maestro/README.md`); never the default path
- `make env-info` — this worktree's databases, API and Metro ports and simulator; `make sim` creates and boots the
  worktree's own simulator, `make app-ios` builds the debug app onto it against the worktree's backend
- `make maestro` / `make maestro-offline` — Maestro flows on the booted simulator (see `maestro/README.md`); `make maestro-podcast` runs the podcast flow, which spends real API credits; `make maestro-newsletter` delivers a newsletter through the ingest endpoint; `make maestro-confirm` delivers a signup confirmation email and confirms it, spending nothing; `make maestro-allowlist` delivers a newsletter from an unknown sender, blocks it and re-delivers it, spending nothing; `make maestro-notes` imports two invented notes and saves a seeded chat's cards on one, spending nothing on models; `make maestro-review` runs the review flow, which spends a few cents; `make maestro-ask` runs the Ask flow, which spends a few cents; `make maestro-edit` runs the edits-through-chat flow, which spends a few cents; `make maestro-books` runs the books flow, which spends a few cents (one book primer); `make maestro-chat-cards` seeds a card-set proposal in a chat and saves it, spending nothing on models; `CLAUDE_SHARE_URL=<claude.ai/share link> make maestro-claude-import` imports that shared Claude chat into Ask through Add, reading claude.ai and spending nothing on models; `make maestro-blocked-page` saves a page that refuses the server and checks that the phone reads it instead, spending nothing on models; `make maestro-card-changes` seeds a card-changes proposal in a card's chat, applies it and undoes it, spending nothing on models
- `cd app && npm test` / `npm run typecheck` — app jest suite / `tsc --noEmit`
- Re-recording a cassette: delete it, then `uv run pytest <test file> --record-mode=once -m postgres` with
  `TEST_DATABASE_URL` set (as `make test-db` does). Anthropic cassettes cost a few cents and need `ANTHROPIC_API_KEY`
  in the repo-root `.env` (transcription cassettes also read `GROQ_API_KEY` and `OPENAI_API_KEY`); only
  `archie_testing.recording.use_recording_api_key` reads them, and only in record mode
  (every normal run strips it and refuses the network). Recorded keys and account ids are filtered out.
- `make scaffold` — list remaining scaffold markers
- `scripts/install_ios.sh [api-url]` — Release build against the Railway API, installed on the connected iPhone
- `phone-install.conf` — registers the app with [phone-installer](https://github.com/sampocs/phone-installer), the
  shared launchd job on the Mac that installs main's latest app change on the iPhone whenever the Mac is awake
  (on battery too) and the phone is reachable, one app build at a time, so a merge made while the Mac is away reaches the
  phone once it's back. `~/.phone-installer/phone-installer status` says what the phone has and whether an install is
  pending
- `MAC_FOOTPRINT.md` — everything the project puts on the Mac outside the repo (background jobs, containers,
  simulators, folders) and how to remove each. Anything new you install on the Mac gets a row there in the same PR,
  and you tell Sam plainly what it is and how to remove it
- Deploys: Railway project `archie`, declared in `.railway/railway.ts`. Pushes deploy after CI passes; `railway config plan` / `apply` change infrastructure (see `docs/deploy.md`)

## Reading the production database

`POST https://archie-production-4856.up.railway.app/query` runs one read-only SQL query against the live database, for
sessions that can't open a Postgres connection. In Sam's cloud environment the password is a network secret, added to the
request on its way out, so send no header (elsewhere it is `X-Query-Secret`, the `QUERY_SECRET` variable in Railway):

```
curl -sS https://archie-production-4856.up.railway.app/query --data-binary "SELECT id, title FROM sources LIMIT 5"
```

It answers `{"columns": [...], "rows": [[...]], "truncated": false}`, or a 400 with Postgres's error. One `SELECT` or
`WITH` per request, 10 seconds, 1,000 rows, 2 MB; `sessions` is hidden. The account can't write: a manual change to the
data needs Sam's OK first and goes another way. This repo is public, so never put rows in code, commits, PRs or CI logs.

## Testing

Pick the narrowest check that covers the change: jest and pytest for logic and the API (both are quick), then
`make maestro-affected` for the screens it touched. Run the full Maestro set only for app-wide changes. Backend-only
changes need no simulator: the Python e2e suite drives the API the way the phone does.

Every git worktree gets its own dev and test databases on the one shared Postgres, its own API and Metro ports, and
its own simulator (`Archie <worktree>`), all derived from the folder name, so parallel tasks can run the backend and
Maestro at the same time. The main checkout keeps `archie`, `archie_test`, port 8000, Metro 8081 and the booted
simulator.

E2E first. Write a unit test only for logic that could plausibly be wrong — never a test that restates a
constant or checks that a thin function calls another. Outside services are replayed from recorded real
responses (pytest-recording cassettes), never hand-made mocks of their bodies. Tests can't reach the
network or read `.env` (root `conftest.py`); Postgres tests are marked `@pytest.mark.postgres`.

## Pull requests

Use the `writing-pull-requests` skill (`.claude/skills/writing-pull-requests/SKILL.md`) for every PR: each description
opens with its risk (review level, one-way or two-way door, blast radius), then shows what fits the kind of change.

## Python house style

- Module-qualified imports: `import archie_db.session` then `session.engine_for(...)`. Classes,
  decorators and `typing.*` may be imported by name.
- Annotate everything; `X | None`, never `Optional`; `Decimal` for money.
- Guard clauses over nesting; a main function reads like a table of contents.
- `StrEnum` or constants instead of magic strings.
- Dataclasses instead of tuples of more than two elements or dicts with caller-visible keys.
- Named parameters for calls with more than one argument (db/session positionals excepted).
- Public classes and functions get docstrings (ruff `D`); comments explain *why*, not *what*.
- Blank-line paragraphs in any function past ~8 lines.
- Explicit checks over try/except; never catch generic `Exception` without a reason.
- Secrets come from the environment only. Never print secrets or `.env` values.

## Scaffold convention

The repo was seeded with exemplar code whose job is to set the conventions above. Files headed
`# SCAFFOLD(exemplar):` exist only to show style; inline `# SCAFFOLD:` marks a stub inside a real file.
Each marker says what replaces it. `make scaffold` lists what's left. **When real code lands in an
area, delete the exemplar files and stubs it supersedes in the same PR** — match their style, then
remove them. Never build real logic on top of a marked file. Unmarked code (tooling, config, logging,
DB session, migrations) is real foundation and stays.

## Worktree policy

When starting new changes from `main` in a **local Claude Code or Codex session**, always make them in a
worktree — `git gtr new <branch> --yes` — never on a branch created in place, so the main checkout stays
on `main`. Every other harness (Cursor, OpenCode, Conductor, cloud sessions) manages its own isolation, so
branch in place in the directory you were handed. If you're already on a feature branch (or in its
worktree), keep working there.
