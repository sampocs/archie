# Cards only after Done, always through the chat: design

Owner's direction (2026-12-21): "let's not proactively make cards when we add a source. Let's instead wait till you
mark the source done, and then if you click that you want to make cards in that process, then it'll open up the chat
... there's never going to be a case where I blindly want to create cards." Notes already work this way
(`2026-11-21-offline-make-cards-design.md`); this brings articles, X posts, videos, podcasts and newsletters in line.

Out of scope (unchanged): books ("Finished it" still writes the refresher and its cards), takes (their cards are the
owner's own wording) and topic primers (their foundation cards come with the topic, not a source).

## What the owner sees

- **Adding a source** writes its summary and primer as now, but no cards.
- **Mark as done → How'd it go?** (from the item page or a Library swipe): the row reads **Make cards**, with no line under
  it and unticked by default (owner, 2026-12-28; it used to start ticked). Save, and once the sheet has closed:
  - ticked, online, Ask available: marks the source done and opens the chat about it with `Make cards` sent. The
    chat proposes the source's cards (no cheat sheet; the source has its summary), and Save K puts the kept cards on
    the source, exactly as for a note.
  - ticked, offline (or Ask availability not yet known): marks it done and puts it on Today's **Cards waiting**
    banner, toast "Cards saved for later".
  - unticked: marks it done and leaves its cards as they are. Turning them off stays with ••• → Remove cards, since
    unticked is now what an untouched row means and turning them off deletes the ones it has.
  - for an account without Ask, the row is hidden: Done makes no cards.
  From the item's page, Save also goes back to the page before it (owner, 2026-12-27). With the chat, that happens
  when its cards are saved; leaving the chat without saving returns to the item.
- **Adding as Finished** (share sheet or ＋) has the same **Make cards** choice, off by default. There's no summary to
  work from yet, so ticked puts the item on Today's **Cards waiting** banner, which offers it once it has been processed,
  and the sheet then asks (owner, 2026-12-29): **Make cards now** opens `ask/make-cards`, which waits for the summary and
  opens the chat, and **Later, on Today** (or closing the sheet) leaves it on the banner. Offline there is no question.
  Unticked does nothing more. The share extension can't open the database, so it leaves the id in the shared Keychain
  for the app to pick up.
- **••• → Make cards** on a ready item with no cards (or cards off): on a done item it opens the same chat
  (turning cards back on first); on an inbox or briefed one it goes deeper first (marks it done, writes its primer);
  on a queued one with cards off it only turns them back on (they're offered when it's marked done). Offline, the
  cards wait on Today. This covers an item added as Finished with Make cards unticked, or a chat left without
  saving.
- **••• menu wording (owner, 2026-12-21)**: no subtexts. "Make cards" (was "Make review cards"); **Edit cards** on an
  item with cards opens a chat about it that starts on its current cards (one at a time or See all, like a proposed
  set, read live from the phone), and whose prompt lists them with their ids (a chat item opens its own chat);
  **Remove cards** (was "No cards for this") shows only when it has cards; "Queue the primer" loses its subtext.
- **Today's banner** counts any waiting item, not just notes: "Cards waiting for **2 items**" when more than one.
- **Newsletters**: going deeper writes the primer only and finishing one starts no re-analysis; both used to re-run
  analyze just to get cards.
- **Cards on** (••• menu) on an article, post, video, podcast or newsletter only flips the flag (it used to re-run
  analyze for cards).

## Server

- `analyze`: the schema and prompt drop `cards` (bump `analyze-v4`); the handler writes no cards and no longer
  retires any (a re-analysis leaves the source's cards alone). `is_educational` stays in the summary record. Analyze
  and primer no longer send the owner's card preferences.
- `primer`: the source primer prompt drops the foundation-card instructions (bump `primer-v4`); the handler writes no
  foundation cards. The output is still passed through `split_primer_output`, which strips a trailing block if a model
  writes one anyway. Topic primers keep theirs.
- `finish_source` / `go_deeper` / `set_cards_off`: no analyze for cards, as above.
- Ask: the "about a note" card-set rule becomes "about a library item": in a chat about any source except a chat item,
  `propose_cards` takes an empty cheat sheet, is titled after the item, may not hold foundation cards, and Save puts the
  kept cards on that source (no chat item, no artifacts; cards turned back on). `context.note_title` becomes
  `card_source_title`. The prompt asks for 3-5 cards from the item's summary and the owner's note, searching the item
  when the summary is too thin, and none (a sentence instead) for an item with nothing worth remembering. The about
  block now lists the summary's numbers too.
- Migration `0024` (data only): soft-delete live, never-reviewed cards that `analyze` or `primer` wrote on sources
  not yet done (state inbox, briefed or queued; kinds other than note, book and chat). These are the blind cards that
  would otherwise join reviews when the source is marked done. Soft delete only, so it can be undone.

## App

- `item/sourceCards.ts`: `sourceCardsPath(askAvailable, online)` → `"chat" | "later" | null` and the row's detail line.
  `item/startSourceCards.ts`: opens the chat (`fromNote`, so Save closes chat and item together with the "N review
  cards added" toast) or marks the item waiting with the "Cards saved for later" toast.
- `FinishSheet`: the Make cards row; a ticked Save calls `onMakeCards` from the sheet's `onDismiss`, so the chat isn't
  pushed under a closing sheet. Used by the item page and the Library list.
- `item/cardsMenu.ts` + `ItemMenu`: the menu entry's new `chat` kind and the rules above.
- `notes/waiting.ts`: the waiting list takes any non-chat source; the banner says "items" for more than one.
- `db/actions.ts`: `finishSource` no longer shows a newsletter processing; `setCardsOff(false)` only clears the flag.

## Testing

- Server e2e: analyze writes a summary and no cards; a source primer writes no foundation cards; finishing a newsletter
  queues no analyze; go-deeper queues only the primer; cards on for an article queues nothing; a card set in a chat
  about an article saves onto the article with no chat item; the data migration retires only the blind cards.
- Jest: the path model, the waiting banner wording and filter, the menu entry's rules, the finish and cards-on
  actions.
- Maestro: `finish_item` finishes offline with Make cards ticked and checks the toast, Today's banner and that no
  cards were written (free); `today_primer` unticks Make cards; `newsletter_2_go_deeper` makes the newsletter's cards
  in the chat and saves them (paid, as before).

## Build plan

**Chunk 1: server** — Depends on: none. `prompts.py`, `handlers/analyze.py`, `handlers/primer.py`,
`sync/source_actions.py`, `sync/review_actions.py`, `ask/context.py`, `ask/card_set_tools.py`, `ask/card_routes.py`,
`ask/answer.py`, `ask/routes.py`, `ask/prompts.py`, `test_routes.py` (`about_source_id` seeds a set about any
item), migration `0024`, tests.

**Chunk 2: app** — Depends on: chunk 1 (only for behaviour; builds in parallel). `ui/FinishSheet.tsx`,
`app/source/[id].tsx`, `library/LibraryList.tsx`, `item/ItemMenu.tsx`, `item/cardsMenu.ts`, `item/sourceCards.ts`,
`item/startSourceCards.ts`, `notes/waiting.ts`, `app/(tabs)/today.tsx`, `db/actions.ts`, tests, Maestro flows. Product scope gets a line under Cards.
