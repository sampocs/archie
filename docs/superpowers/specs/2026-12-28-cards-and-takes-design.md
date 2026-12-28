# Cards and takes from one chat

Decided 2026-12-28. Replaces how takes made review cards (M8) and the one-card-at-a-time view of a proposed set.

## The idea

A **card** is a fact to remember. A **take** is an opinion the owner may hold: a contested claim about why something
happened, a prediction, or what should be done. An article often has both ("rates sat near zero until 2015" and "cheap
money made the rich richer"), and only the owner decides which opinions are theirs. So Ask sorts the material as it makes
cards, and the owner ticks. There is no separate step for it and no box to type thoughts in.

## Make cards

- One list, everything visible and editable at once, in two sections: **Cards** ("Untick what you don't need") and
  **Takes** ("Tick what you agree with"). The one-at-a-time view is gone here, in card changes and in Edit cards.
- Suggested cards start ticked. Suggested takes start unticked, four at most and none when the piece argues nothing; a
  take the owner asked for starts ticked.
- A shaky claim carries a few words of warning ("Evidence is mixed"), from what the model already knows.
- **Make it a take / Make it a card** on a row sends that request to the chat, since the wording has to change with the
  kind. So does "also add a take on X".
- **One take per idea.** Ask sees the titles of the takes the owner holds. A take that matches one says "Adds to your
  take: …" and brings only new reasons; **Make it new** saves it on its own, **Add to mine instead** undoes that.
- One Save for both ("Save 3 cards, 2 takes"). Saving takes alone changes no cards and makes no Library item.
- Questions carry the ticks as they stand, for cards and takes, so a re-proposed set keeps them.

## The take page

The claim, the owner's reasons as bullets, **Counterpoint**, **Facts for and against**, **From** (the items that fed it).
The item's page lists its takes under its cards. Takes no longer make review cards; cards a take already had stay. The
Opinion / Talking point split is gone: `takes.kind` stays in the database for older apps, always `opinion`.

## The facts

`take_facts` replaces `take_cards`. It runs for a new version, or a new title, since the title is the claim. One call
(Sonnet, then Opus) searches the web and answers with up to five facts, each for or against, and a counterpoint when the
chat wrote none. A fact is stored only when its link is a page the call's searches returned. A look-up that ends with none counts as
failed and runs again, unless the take is purely about values. Until it finishes the page
says it is checking and keeps the earlier facts; when it gives up, the page offers Try again.

The look-up runs after Save rather than while making cards, so a suggestion nobody ticks costs nothing and the chat stays
quick.

## Data

- `card_set_proposals.takes` (`title`, `reasons`, `counterpoint`, `flag`, `ticked`, `adds_to`) and `kept_takes`.
- `takes.counterpoint`, `facts`, `facts_status` (`checking`, `ready`, `failed`) and `source_ids`.
- `POST /ask/card-sets/{id}/save` takes `kept`, `kept_takes` and `new_takes` (kept takes to save on their own).
- `propose_cards` isn't a strict tool: with takes in it, the request's strict tools pass Anthropic's grammar limit.

## Added after the first real use (2026-12-28)

- A card stands on its own: no "the author", in the question, answer or detail. A take doesn't point at its source either.
- An opinion piece's cards are the mechanisms, terms and rules its argument rests on, not its examples or dates.
- When the first set in a chat has takes, a second model call (`ask/card_check.py`) looks for cards that state a disputed
  claim as fact and sends the set back once to be fixed. Later sets skip it, since they carry cards the owner has seen.
