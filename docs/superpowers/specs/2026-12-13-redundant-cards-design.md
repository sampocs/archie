# Redundant cards across sources — design

## Goal

In any chat, the owner can say "this card seems redundant with one I already have" (or "do I already have a card on
X?"). Ask finds the owner's similar cards across every source, take and topic, says where each came from, and proposes
removing one, optionally with an edit to the kept card so nothing it covered is lost. Nothing changes until the owner
taps Remove / Apply, and a removal can be undone.

Only on request: no background duplicate detection, no flags on new cards, no whole-deck sweep (all possible later on
top of the card search built here).

## 1. Finding similar cards (`find_cards`)

**Card embeddings, made lazily at search time.**

- New server-only table `card_embeddings`: `card_id` (PK, FK cards, cascade), `user_id`, `embedding`
  (`vector(EMBEDDING_DIMENSIONS)`), `content_hash` (hash of the question + answer text embedded), `updated_at`. No
  `change_seq`: never synced, the phone never sees it. Alembic migration only; no app/drizzle change.
- Embedded text: `question + "\n" + answer` (detail left out: it's long and mostly supporting lines, and the
  question/answer is what makes two cards the same card).
- When `find_cards` runs with a query or a `like_card_id`, it collects the owner's live cards whose embedding is
  missing or whose `content_hash` no longer matches, and embeds them **in the same `archie_llm.embeddings.embed`
  request as the query text** (one request; the first search after deploy embeds the whole deck, ~1s once; there is
  no backfill script). It upserts the new vectors (`ON CONFLICT (card_id) DO UPDATE`) in a short write transaction;
  the table isn't synced, so no user write lock and no `change_seq`. The OpenAI call holds no transaction.
- Why not the worker: cards are written in nine places (analyze, primer, topic primer, take cards, note cards, book
  cards, news quiz, chat Save, books routes) plus edits and restores. Lazy-at-search covers all of them, and any
  future one, with no hooks.
- Who pays: same rule as library search — the server's OpenAI key, only for a whitelisted user. No key, not
  whitelisted, or the embeddings call fails (`httpx.HTTPError`, `EmbeddingError`): log a warning and search by keyword
  only, exactly like `answer._query_embedding`. Calls are recorded in `llm_calls` with `llm.EMBED_STEP`.
- Ranking: meaning and keyword combined the way `archie_db.search.search_chunks` combines them (reuse its approach
  and its distance cutoff idea, with a card-specific `CARD_MEANING_MAX_DISTANCE` constant), so unrelated cards don't
  come back. Keyword part stays as today (`any_terms` + `websearch_to_tsquery` over question + answer). Limit stays
  `MAX_FOUND_CARDS` (10).
- **New input `like_card_id`** (nullable string): search by that card's own embedding (and its question's words),
  excluding the card itself. Lets a chat opened from a card page ask "cards like this one" without describing it.
  `query`, `item` and `like_card_id` may be combined; at least one is required. An unknown or removed
  `like_card_id` is a `ToolInputError` the model can fix.
- **Richer results.** Each found card now carries, besides `id`, `question`, `answer`:
  - `from`: the origin title (reuse `context._card_origin_title`'s logic; move it to a shared place such as
    `archie_db.card_rows` so both use one function), or null;
  - `reviews`: how many times the owner has reviewed it, and `last_reviewed` (ISO date or null), from the `reviews`
    table / the card's FSRS state, whichever the code already treats as the source of truth.
- The tool description is updated to say it finds cards by meaning, can start from a card id, and returns where each
  came from and its review history.

## 2. Proposing a removal (`propose_card_removal`)

**A removal is an edit proposal of a new kind,** so it reuses the chat's whole Apply / Undo / Discard flow, its sync
and its `<app_record>` history.

- Stored in `edit_proposals` with `target_kind = "card_removal"` and `target_id` = the card. `before` = the card in
  its edit shape (`{question, answer, detail}`), `after` = `{}`, `base_version` = the card's current version. No new
  columns on server or phone.
- `card_removal` is **not** an `EditTarget` (that enum drives `archie_db.versions`, `read_item` and
  `/versions/restore`, none of which apply to a removal). Add a separate constant/StrEnum for proposal kinds (e.g.
  `models.ProposalKind` with the five edit targets plus `CARD_REMOVAL`, or a single `CARD_REMOVAL` constant next to
  `EditTarget`); `read_item` and restore keep rejecting it.
- Tool `propose_card_removal`, strict: `{card_id, description, keep_card_id}`. `keep_card_id` (nullable) names the
  card it duplicates, so the description and the event can show "duplicate of …"; it is validated as a live owned
  card different from `card_id` when given. The card to remove must be live and owned (else `ToolInputError`).
- Apply (`/ask/edits/{id}/apply`, branching on kind): card already gone → `stale`, nothing written. Otherwise retire
  it with `card_rows.retire_cards` (fresh `change_seq`, so phones drop it), set `applied_version` = the card's version,
  status `applied`. **No `CardPreference` DROP row**: unlike the review screen's Remove, a duplicate isn't a "not
  this kind of card" signal for future generation.
- Undo: allowed while the card is still retired; clears `deleted_at` with a fresh `change_seq` (a new
  `card_rows.restore_card` helper), so the card comes back with its FSRS state and review history intact. Card already
  live, or its origin gone (source or take deleted, source's cards turned off, source re-analyzed or its primer rewritten, take
  re-saved, topic primer rewritten: `card_rows.origin_is_live`; a source card with no artifact stands with its source)
  → 409 `changed since`, as edits do.
- Discard and superseding: as for edits. A removal and an edit of the same card are different targets and don't
  supersede each other.
- Merge = two proposals in one answer: `propose_card_edit` on the kept card (folding in what the removed one covered)
  and `propose_card_removal` on the other. No combined proposal type.
- `context.py`'s `<app_record>` lines describe a removal proposal and its status in plain words (e.g. "[card removal
  proposed: <question> — the owner applied it]").

## 3. Prompt rules

A short block added to `EDIT_RULES` ("Redundant cards"):

- When the owner says a card is redundant or asks whether they already have a card on something, call `find_cards`
  (with `like_card_id` when the chat is about a card or the card's id is known, otherwise a query) and look at the
  closest matches.
- If none really overlaps, say so in a sentence and stop.
- If one does, name it and where it came from, then propose removing one: keep the card with more reviews (ties: the
  older one, or the one whose source is the better home for the idea), and say which is kept and why in one short
  sentence.
- If the removed card covers something the kept one doesn't, also propose a card edit on the kept card that folds it
  in (card rules apply).
- Only on the owner's request: never propose removals unprompted.

The about-card text in `context._card_text` gains a hint: to check for duplicates, call `find_cards` with
`like_card_id` set to this card.

## 4. App

- `edits/types.ts`: `"card_removal"` added to the known target kinds (older apps already read unknown kinds as
  null, so an old phone just doesn't show it).
- `EditProposalCard`: for `card_removal`, show the card's question and answer (from `before`) under a "Remove card"
  title with the description line, a destructive **Remove** button where Apply is, and **Discard**. Applied: "Removed"
  with **Undo**; stale: "Already removed". No diff view.
- After Apply/Undo the phone relies on sync for the card row (the server bumps its `change_seq`), as card edits do;
  if card edits write the phone's row locally on Apply, removal does the same (`deletedAt` set / cleared).
- The chat's live `edit` event works unchanged (same shape, new kind).

## Errors and edge cases

- Embeddings unavailable → keyword-only search, no error to the model or owner.
- Card edited between proposal and Apply → still removed (removal doesn't depend on the text); card removed
  meanwhile → stale.
- Owner removes the kept card later → nothing special; the removal of the other stays applied (Undo still works
  while the removed card stays retired).
- A card whose text changes gets re-embedded on the next search (hash mismatch).

## Testing

E2E-first, real recorded responses only.

- Postgres test (`-m postgres`) for `find_cards`: seed cards from two sources where one pair is the same idea in
  different words; assert the reworded twin is found by meaning, `from` and `reviews` are filled, `like_card_id`
  excludes the card itself, a second search embeds only new/changed cards, and with no key it falls back to keyword.
  The OpenAI embeddings call is replayed from a cassette (recorded once with `OPENAI_API_KEY`).
- Postgres tests for the edit routes on a `card_removal` proposal: apply retires the card without a preference row,
  undo restores it with its review state, apply on a gone card goes stale, undo on a live card is 409.
- An Ask test with a recorded Anthropic cassette: in a chat about a card, "this seems redundant with a card I
  already have" → `find_cards` then `propose_card_removal` (and an `edit` event of kind `card_removal`).
- App jest test for `EditProposalCard` rendering a removal in each status, if the existing tests cover that component
  in that style.

## Build plan

Two chunks; chunk 2 depends only on chunk 1's wire shape, which is fixed above, so they can run in parallel.

### Chunk 1 — backend (search, removal tool, routes, prompt)

Depends on: none.

- `packages/archie-db`: `models.CardEmbedding` + migration; proposal-kind constant; `card_rows.restore_card`; shared
  card-origin-title helper (moved from `ask/context.py`).
- `services/api/archie_api/ask/edit_tools.py`: `find_cards` (`like_card_id`, lazy embedding, hybrid ranking, richer
  results); `propose_card_removal` tool + handler + `TOOL_NAMES`. Keep the embedding/ranking logic in its own module
  (e.g. `ask/card_search.py`) so `edit_tools.py` (already ~520 lines) doesn't grow much; the OpenAI call must not run
  inside the handler's read session (run it, then open the session, or make `run` pass the engine through).
- `services/api/archie_api/edits/routes.py`: apply/undo/discard branch on `card_removal`.
- `services/api/archie_api/ask/context.py`: app-record wording for removals; about-card hint.
- `services/api/archie_api/ask/prompts.py`: the "Redundant cards" rules.
- Tests as listed above (cassettes recorded once; keep `make lint` and `make test` / `make test-db` green).

### Chunk 2 — app (removal proposal card)

Depends on: chunk 1's wire shape only (`target_kind = "card_removal"`, `before` = card shape, `after` = `{}`).

- `app/src/edits/types.ts`, `app/src/edits/EditProposalCard.tsx` (+ any helper that switches on target kind, e.g.
  `ask/sections.ts`, `edits/content.ts`): render and act on removal proposals as in section 4.
- Jest tests per section "Testing"; `npm test` and `npm run typecheck` green.
