# All the cards from an item, from a review card

Mocks: `2026-12-14-review-card-set-mocks.html`

## Why

After a grade, Edit card and Drop card act on one card. Often the problem is with the whole set from that item
(every answer too long, two cards asking the same thing). Today the only way to fix that is to leave the session,
find the item and open its chat. This change adds a third button that opens the item's cards in a sheet over the
session, and from that sheet you can remove a card, edit one card, or edit several in one chat. Then you come back to
the same card in your session.

## What the owner sees

1. **The button.** After a grade, next to Edit card and Drop card: **"All N cards ›"**, where N is the number of live
   cards from the same origin as the current card. It's hidden when N ≤ 1 and when the origin is unknown. It works
   offline: opening the sheet and removing a card need no connection. Editing still needs one, as Edit card does today.
2. **The sheet.** It's a `BottomSheet` over the session, titled "{item title} · N", with **Done** on the right. It
   lists the origin's live cards in session order (`orderCards`), using the existing `CardListRow`: question plus
   "{kind} · {due}", " · Edited" when edited, and "This card" for the one you're reviewing, which is also
   highlighted. Under the list is the primary button **"Edit these in chat"** and a hint: "Tap a card to edit it ·
   swipe to remove".
3. **Remove one.** Swipe → Remove, the existing `CardListRow` action (`dropCard` + sync). The row disappears and the
   title count updates. If you remove the card you're reviewing, closing the sheet treats it as Drop card: a
   "dropped" tally entry is added and the session moves to the next live card.
4. **Edit one.** Tapping a row opens `/card/[id]` with `from: "Cards"` and `returnOnEdit: "1"`, the same page Edit
   card opens. An edit you apply there goes straight back, and the sheet is open again. If the edited card is the
   one you're reviewing, the session shows its new wording, which already happens through the live row.
5. **Edit several.** "Edit these in chat" opens a chat about the item: `openChat` with `source`, `take` or
   `topic_primer` and the item's title. For chat cards (origin `conversation`), it reopens the chat they came from
   (`/ask/[conversationId]`) instead. Ask's existing `find_cards` (by item) and `propose_card_edit` /
   `propose_card_removal` do the editing, each change with its own Apply / Discard. Back returns to the session with
   the sheet open again.
6. **Back on the sheet.** The list is live (`useReviewData`), so edits and removals show at once. Done, a backdrop
   tap or a drag down closes the sheet and leaves you on the graded card with Next →.

## How it works

- **Reopening the sheet after leaving it.** A React Native `Modal` would sit on top of any screen pushed from it, so
  the sheet closes before it navigates. The session remembers that it should reopen the sheet, and a
  `useFocusEffect` opens it again when the session regains focus. This applies to both the card page and the chat.
- **Grouping by origin.** A new pure helper in `review/` takes a card and `ReviewData` and returns the origin's
  title, its live cards and how to open a chat about it: an about target, a conversation id, or none for `unknown`.
  It is built on `cardOrigin`. Titles come from the same lookups `cardOriginLabel` uses: the source's title (or its
  URL), the take's title, the topic name for a topic primer, and the conversation's title, falling back to "Chat".
  "Live" means not deleted, the same set `CardsSection` shows, so cards waiting on a consumed state are included.
  That's right for editing.
- **A removed current card.** The session already knows `cardGone`. When the sheet closes with `cardGone` true and no
  "dropped" entry for that card, it adds one and advances with `nextLiveIndex`, as `drop()` does, but without calling
  `dropCard` again.
- Nothing changes on the server or in the database.

## Testing

- Jest: the grouping helper, covering each origin kind (source, take, topic primer, conversation, unknown), the
  exclusion of deleted cards, the title for each kind, and the chat target for each kind.
- Maestro: extend `maestro/review_browse.yaml`, whose Chat item has two cards. After a grade, tap
  `review-card-set`, see the sheet with both rows, tap a row to open `card-page`, go back and see the sheet again,
  then tap Done and see `review-next`. Do this before the existing Drop step so that the step still runs.

## Out of scope

- Undo for a swipe removal (the existing swipe has none).
- Selecting several cards for a bulk action other than chat.

## Build plan

One chunk; the pieces are small and share one screen.

**Chunk 1: the card set from the session.** Depends on: none.

- `app/src/review/cardSet.ts` (new): `cardSetOf(card, data): CardSet | null`, returning
  `{ title, cards, chat: { kind: "about"; about: { kind: AboutKind; id; title } } | { kind: "conversation"; id } }`,
  or null for an unknown origin. Plus `cardSet.test.ts`.
- `app/src/review/session/CardSetSheet.tsx` (new): `BottomSheet` with the header (title · count, Done), a
  `GroupedList` of `CardListRow`s (current one marked "This card" and highlighted, testIDPrefix `card-set`), the
  "Edit these in chat" `Button` (`card-set-chat`) and the hint. Props: `set`, `currentId`, `visible`, `onClose`,
  `onOpenCard(id)`, `onOpenChat()`. `CardListRow` may need an optional `highlighted` prop and a way to report taps
  instead of pushing itself (an optional `onPress`). Add both without changing its current callers.
- `app/src/app/review/session.tsx`: in `CardStep`, add the `ResultChip` (`review-card-set`, "All N cards ›") when
  the set has more than one card. The session owns the sheet's `open` and `reopenOnFocus` state, does the reopening
  with `useFocusEffect`, and handles a removed current card when the sheet closes, as described above.
- `maestro/review_browse.yaml`: the steps in Testing.
- `docs/superpowers/specs/2026-10-26-product-scope.md`: extend the "After a grade" line with "All N cards" and the
  sheet.
