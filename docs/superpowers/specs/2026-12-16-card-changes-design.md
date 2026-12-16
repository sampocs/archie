# Card changes through chat: design

Approved mocks: https://claude.ai/artifact/TJfKiahvd3yGs9TGck3ui6 (artboard "A · One card-changes set", plus "Entry
points and after Apply"). Sam chose option A on 2026-12-16.

## Why

In a card's chat, Ask can rewrite one card (`propose_card_edit`) or remove one (`propose_card_removal`), and it can
make cards only as a new chat Library item (`propose_cards`). So "split this card into two", "add a card on X" or
"merge these two" can't put a new card on the item the card belongs to. A split is one change: it should apply and
undo as one, so it is one proposal holding several rows, reusing the multi-card proposal look the owner already knows.

## What the owner sees

- No new button. The owner asks in words ("split this into two cards", "add a card on QT", "merge these two",
  "make another card on this") and Ask answers with one **card-changes** block. Optional chips in an empty card chat:
  "Split into two cards", "Add a related card" (they just send that text).
- **The block** (CardSetProposal's look, no cheat sheet):
  - header line `▤ Cards · <item title> ›`, tapping it opens the item (source page, take, or topic);
  - the rows one at a time or all in a list (One at a time / See all, the remembered card-set mode), each with its
    **Keep** tick (whole row/card flips it) and a mono badge `EDITED` / `NEW` / `REMOVED`;
  - an edited row shows its new question, answer and detail, then `Keeps its review history · See change`; See change
    opens the before/after diff (`app/src/edits/diff.ts`, as an edit's diff shows);
  - a removed row shows the card as it is now, struck through in the badge colour;
  - footer: pager/list toggle on the left; chrome **Apply K** (K = kept rows, disabled at 0) and **×** (Discard) on the
    right; offline: `Needs a connection`.
- **After Apply:** `Applied · 1 edited, 1 added` (and `, 1 removed`, only the non-zero parts, in that order), then
  **Undo** and **Open** (the item). After Undo: `Undone`. Discarded / Replaced / Stale collapse to one line like a
  replaced card set: `Card changes · <item title>` on the left and `Discarded` / `Replaced` / `Changed since` right.
- Opened from a review's Edit card (`returnOnEdit`), a successful Apply returns to the session, as a card edit does.

## Decisions

- **A tool, `propose_card_changes`**, in `services/api/archie_api/ask/card_change_tools.py`, run by the edit-tool path
  (it needs the database to validate). A single rewrite stays `propose_card_edit`; a lone removal of a duplicate stays
  `propose_card_removal`; "Make cards" in a non-card chat stays `propose_cards`.
- **Its own table** `card_change_proposals` (migration `0023_card_changes`, phone drizzle `0025_card_changes`): the
  rows don't fit `edit_proposals` (one target) or `card_set_proposals` (no card ids, no before, Save semantics).
- **One item per proposal**: every row is on the same source, take or topic. The model names the item; each edited or
  removed card must be live, the owner's, and on that item.
- **All or nothing.** Apply and Undo each run in one transaction under the user's write lock and either do every kept
  row or nothing.

## Data

`card_change_proposals`, synced like `card_set_proposals` (index `(user_id, change_seq)` and `(conversation_id)`):

| column | type | |
|---|---|---|
| id | uuid pk | |
| user_id | bigint fk users cascade | |
| conversation_id | uuid fk conversations cascade | |
| message_id | uuid fk messages cascade | |
| item_kind | varchar(16) | `source` / `take` / `topic_primer` (`models.SearchItemKind` values) |
| item_id | uuid | source id, take id, or the **topic primer id current when proposed** |
| title | text | the item's title (topic: the topic's name) |
| description | text | one short line, from the model |
| changes | jsonb | list of rows, below |
| status | varchar(16) | `proposed` / `applied` / `undone` / `discarded` / `replaced` / `stale` (`models.CardChangesStatus`) |
| kept | jsonb null | sorted 0-based row indices applied |
| applied | jsonb null | per kept row: `{"index": i, "card_id": "<uuid>", "version": <int>}`: the card it touched and, for edited rows, the version Apply wrote (new rows: the created card; removed rows: the retired card; version = the card's version then) |
| created_at, updated_at, change_seq | | as other proposals |

A row in `changes`:

```json
{"change": "edited", "card_id": "<uuid>", "kind": "concept",
 "question": "...", "answer": "...", "detail": ["line", "..."],
 "before": {"question": "...", "answer": "...", "detail": ["..."]}, "base_version": 3}
{"change": "new", "card_id": null, "kind": "mechanism", "question": "...", "answer": "...", "detail": [],
 "before": null, "base_version": null}
{"change": "removed", "card_id": "<uuid>", "kind": "number", "question": "<current>", "answer": "<current>",
 "detail": ["<current>"], "before": null, "base_version": 2}
```

`change` is `models.CardChange` (`edited` / `new` / `removed`). Detail is always a list of lines on the wire.

## Server

- **Tool input** (strict): `item: {kind: source|take|topic_primer, id}` (a topic primer id or the topic id),
  `description` (1–300), `changes`: 1–10 rows of `{change, card_id (null for new), kind (null except new), question,
  answer, detail}` (`question`/`answer`/`detail` ignored for removed; required non-blank for edited and new; length
  limits `edit_tools.MAX_QUESTION_CHARACTERS` / `MAX_ANSWER_CHARACTERS`). Validation errors go back to the model as
  tool errors (`edit_tools.ToolInputError` / `error_text`): unknown item; a card that isn't the owner's live card on
  that item; a card named twice; an edited row identical to the card now; no rows. New-card kind: on a source the
  model's kind (`card_set_tools.CARD_KINDS`, default concept); on a take always `take`; on a topic always
  `foundation`. At least one row; at most 10. Result `{"proposal_id", "status": PROPOSED}`.
- **Stream:** the tool call shows as `editing` when it starts; a valid proposal emits event `card_changes` whose data is
  the row as the phone will pull it (`schemas.CardChangeProposalOut`, `change_seq` 0, positioned like `cards`).
- **Save with the answer:** like card sets: each new proposal marks the chat's earlier `proposed` card-change
  proposals `replaced` (fresh change_seq), then is added.
- **History:** a `[card changes proposed: <description> — <item_kind> <item_id> — <status note>]` line followed by
  its numbered rows (`1. EDITED card <id> Q: … A: …`, `2. NEW (kind) Q: …`, `3. REMOVED card <id> Q: …`), in the
  `<app_record>` like the others, so "change the second one" re-proposes.
- **Routes** (`archie_api/ask/card_change_routes.py`, all under the user write lock, one transaction):
  - `POST /ask/card-changes/{id}/apply` body `{"kept": [int,…]}` (≥1, unique, in range else 422). Repeating a done
    Apply returns the row; otherwise 409 unless `proposed`; 404 unless the user's, in a live chat. Then: if the item
    is gone (source deleted or cards off, take deleted, topic gone) or any kept edited/removed card is no longer live
    or its version moved past `base_version` → status `stale`, nothing written. Else for each kept row in order:
    edited → `versions.write` (origin `chat_edit`, instruction = description, derived_from = base_version) — the card
    keeps its FSRS state and history; new → a new `Card` on the item (`source_id`, or `take_id` + current
    `take_version_id`, or the topic's **current** `topic_primer_id`; `message_id` = the proposal's message; FSRS new)
    ; removed → `card_rows.retire_cards`. Record `applied`, `kept`, status `applied`.
  - `POST /ask/card-changes/{id}/undo`: repeating returns the row; 409 unless `applied`. All or nothing, 409
    `changed since` if any step can't be undone: edited → current version must equal the applied version, then
    `versions.restore(base_version, is_undo=True)`; new → the card must be live, then retired; removed → the card
    must still be retired and `card_rows.origin_is_live`, then `card_rows.restore_card`. Status `undone`.
  - `POST /ask/card-changes/{id}/discard`: 409 unless `proposed` (repeat returns the row); status `discarded`.
- **Sync pull:** table `card_change_proposals` alongside `card_set_proposals` (pull.py, schemas.py, any table list).
- **Test seed:** `POST /test/card-changes` (dev/test only, as `/test/card-sets`): given a card id and rows, make a
  conversation about that card plus a proposed card-changes row on its item without a model, for Maestro.
- **Prompt** (`prompts.EDIT_RULES` or a new block after it): when the owner's ask means more than one card on an item
  — split a card, add a card on X to this item, merge two cards, "make another card" in a card's (or an item's) chat
  — call `propose_card_changes` once with every row, copying unchanged text exactly (read the card with `read_item`
  first). A split edits the original (keeps its history) and adds the rest; a merge edits the card with more reviews
  and removes the other. One rewrite stays `propose_card_edit`. To change an open card-changes proposal, call it again
  with the whole new set. Card rules apply to every row.

## App

- Drizzle `card_change_proposals` table (+ migration) and sync engine/transport handling, like `card_set_proposals`.
- `stream.ts` accepts `card_changes`; `sections.ts` `LiveAnswer` gains `cardChanges` like `cardSets`.
- `app/src/ask/cardChanges.ts` (pure, jest-tested): block state (`open` / `applied` / `undone` / collapsed), the
  applied summary line, Apply label, kept indices, badge for a row.
- `app/src/ask/CardChangesProposal.tsx`: the block above. Reuse `CardSetProposal`'s pieces where it is clean (extract
  shared bits rather than copy). `api.ts`: `applyCardChanges`, `undoCardChanges`, `discardCardChanges`.
- Rendered wherever answers render proposals (`AnswerView`/`ChatThread`), so it works in every chat, not only a
  card's.
- In `app/src/app/card/[id].tsx`, with `returnOnEdit`, a successful Apply goes back to the session.
- Optional chips in an empty card chat ("Split into two cards", "Add a related card").

## Testing

- Python e2e (Postgres, recorded Sonnet cassette): in a chat about a card, "Split this card into two…" → one
  `card_changes` event, row stored; apply with both rows → the card has a new version and keeps its reps, a new card
  exists on the same source; undo → the card is back to its old text and the new card retired; discard; 409s; a
  stale apply (card edited in between) writes nothing. Tool validation errors (card on another item, card twice,
  unchanged edit) as tool-level tests without a model.
- Jest: `cardChanges.ts` logic.
- Maestro `maestro/card_changes.yaml` + `make maestro-card-changes` (spends nothing): seed a card-changes proposal via
  `/test/card-changes`, untick nothing, See all, Apply, see `Applied · 1 edited, 1 added`, Undo.

## Build plan

### Chunk 1: server
Files: `packages/archie-db` models + migration `0023`, `ask/card_change_tools.py`, `ask/card_change_routes.py`,
`ask/answer.py` (tool registration, `card_changes` event, save), `ask/context.py` (history line), `ask/prompts.py`,
`sync/pull.py`, `sync/schemas.py`, `test_routes.py` seed, `main.py` router, tests + cassette, product scope spec.
Produces: the row shape, event and routes above. Depends on: none.

### Chunk 2: app
Files: drizzle schema + migration, sync engine/transport, `stream.ts`, `sections.ts`, `cardChanges.ts`(+test),
`CardChangesProposal.tsx`, `api.ts`, `AnswerView`/`ChatThread`, `card/[id].tsx`, Maestro flow, Makefile target,
AGENTS.md line, `scripts/maestro_affected.py` mapping if it lists flows by path.
Consumes chunk 1's contract as written here. Depends on: none (merged after chunk 1).
