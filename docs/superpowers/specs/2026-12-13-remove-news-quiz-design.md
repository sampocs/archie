# Remove the weekly news quiz

The Sunday news quiz (5 cards from the week's Done briefs, offered on Today, expiring after 7 days) isn't worth
its place. It goes entirely: the code, its data and the columns only it used.

## What goes

- **Worker**: the `news_quiz` job handler, its prompt, `NEWS_QUIZ_MODELS`, the quiz constants and brief-window
  helper in `card_rows.py`, its e2e test and both cassettes.
- **API**: the `request_news_quiz` action (schema enum, handler, dispatch entry) and its tests.
- **DB model**: `CardKind.QUIZ`, `JobKind.NEWS_QUIZ`, `Card.brief_id`, `Card.expires_at`; the one-origin check
  loses `brief_id`. Docstrings that list quiz cards as an origin are updated.
- **App**:
  - Today's quiz slot, `NewsQuizCard`, the Sunday `requestNewsQuiz` call and `weekStartFor`.
  - `review/newsQuiz.ts` and its test; the `quiz` session mode; `isOpenQuiz`; the `brief` card origin.
  - The quiz branches in `schedule.ts`, `dailyCap.ts`, `kicker.ts`, `labels.ts`, `cardPage.ts`, `dueDates.ts`.
  - The `quiz` task in `todayTasks.ts` and the "Quiz" chip.
  - `briefId` / `expiresAt` in the cards table and the sync transport.
- **Docs**: the "Weekly news quiz" line in the product scope; quiz mentions in the backend architecture doc and
  `docs/deploy.md`. Older dated specs and plans stay as history.

Briefs themselves are untouched.

## Data

- **Server migration 0024**:
  - Hard-deletes quiz cards; their reviews and card versions cascade, `card_preferences.card_id` and
    `conversations.about_card_id` are set null by their FKs.
  - Deletes `news_quiz` jobs.
  - Swaps `ck_cards_one_origin` for the four-origin check.
  - Drops `cards.brief_id` and `cards.expires_at`.
  - Downgrade re-adds the columns (nullable) and the five-origin check; the deleted rows don't come back.
- **App drizzle migration 0024**:
  - Deletes local quiz cards and their reviews.
  - Drops `brief_id` and `expires_at` from `cards`.
  - Deletes any `request_news_quiz` outbox rows, so a request queued before the update can't block sync.

Losing the quiz answers from the review log only touches past days' quiz chips, which no longer exist.

## Rollout

Merging deploys the server first. Until the new phone build is installed, an old build:
- reads cards without `brief_id`/`expires_at` (the transport already defaults missing fields to null);
- may send `request_news_quiz` on a Sunday. The server now rejects that type, which fails the whole push (pydantic
  validates the action enum), so sync stalls until the new build's migration clears the outbox row.

Install the phone build right after the merge (`scripts/install_ios.sh`).

## Testing

- `make test` and `make test-db` (the migrations test covers 0024's upgrade and downgrade), `make lint`.
- App: `npm test` and `npm run typecheck`; tests that only exercised the quiz are deleted, and tests that mixed a
  quiz card into other cases lose that case.
- `make scaffold` is unaffected.
- Afterwards, `grep -ri quiz` over code finds nothing outside migrations and dated docs.

## Build plan

### Chunk 1: server (worker, API, archie-db, archie-llm)
- Files: `services/worker/archie_worker/handlers/{news_quiz.py,__init__.py}`, `services/worker/archie_worker/prompts.py`,
  `services/worker/tests/test_news_quiz_e2e.py` and both `news_quiz_*` cassettes,
  `services/api/archie_api/sync/{review_actions.py,schemas.py,actions.py}`,
  `services/api/tests/e2e/{test_review_actions_e2e.py,test_review_pull_e2e.py}`,
  `services/api/tests/test_chat_cards_units.py`, `packages/archie-db/archie_db/{models.py,card_rows.py}`,
  new `packages/archie-db/archie_db/migrations/versions/0024_remove_news_quiz.py`,
  `packages/archie-db/tests/test_db_migrations.py`, `packages/archie-llm/archie_llm/{llm.py,cards.py}`.
- Key decisions: hard delete plus column drops in one migration; the pull schema loses `brief_id` and `expires_at`.
- Tests: the migrations test runs to head and back down; the existing review push/pull e2e tests pass without quiz
  cases.
- Depends on: none.

### Chunk 2: app
- Files:
  - `app/src/db/schema.ts`, a new drizzle migration (generated with `npm run db:generate`, plus hand-added DELETEs),
    `app/src/db/{actions.ts,dueDates.ts}`, `app/src/sync/transport.ts`.
  - `app/src/review/*` (eligibility, session, schedule, dailyCap, kicker, labels, cardPage, newsQuiz removed).
  - `app/src/today/{todayTasks.ts,NewsQuizCard.tsx}`, `app/src/app/(tabs)/today.tsx`, `app/src/app/review/session.tsx`,
    and the matching tests.
- Key decisions: `TASK_KINDS` becomes review, notes, brief; an unknown session mode already falls back to due.
- Tests: the existing jest suite, minus quiz-only cases.
- Depends on: none. It only assumes the pull no longer sends the two fields.

### Chunk 3: docs
- Files: `docs/superpowers/specs/2026-10-26-product-scope.md` (and its `.html` twin if it mirrors the line),
  `docs/superpowers/specs/2026-11-02-backend-architecture-design.md`, `docs/deploy.md`.
- Depends on: none. Small enough to do inline with chunk 1.
