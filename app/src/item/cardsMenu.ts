import type { sources } from "@/db/schema";
import { BOOK_KIND, CHAT_KIND, READING_STATE } from "@/ui/sourceLabels";

import type { SourceCardsPath } from "./sourceCards";

type SourceRow = typeof sources.$inferSelect;

/**
 * What the menu's "Make cards" entry does, or null when it isn't offered. `chat` turns cards back on if they are off
 * and opens the chat that makes them (or leaves them waiting on Today); `go_deeper` first marks an inbox item done;
 * `cards_on` only turns them back on.
 */
export type MakeCardsAction = { kind: "go_deeper" | "chat" | "cards_on" };

const CARDS_ON: MakeCardsAction = { kind: "cards_on" };

/**
 * Offered on a ready source whose cards are off or that has none. A note only ever flips cards_off (its refresh makes
 * its cards), so it is offered just when cards are off; a finished book's cards are written again by the server. A
 * chat item's cards come only from Save in its chat, and a reading book's when it is finished, so neither is offered.
 * Any other item's cards are made in a chat, never written blind: from the inbox it is marked done first, a queued
 * one with cards off only has them turned back on (they're offered when it is marked done), and without Ask
 * (`cardsPath` null) only cards that are off are turned back on.
 */
export function makeCardsAction(
  source: Pick<SourceRow, "kind" | "processing" | "cardsOff" | "state">,
  cardCount: number,
  cardsPath: SourceCardsPath | null,
): MakeCardsAction | null {
  // Offered only on a ready source, so the chat has its summary to work from.
  if (source.processing !== "ready") return null;
  if (source.kind === CHAT_KIND) return null;
  if (source.kind === BOOK_KIND && source.state === READING_STATE) return null;
  if (source.kind === "note") return source.cardsOff === 1 ? CARDS_ON : null;
  if (source.cardsOff !== 1 && cardCount > 0) return null;
  if (source.kind === BOOK_KIND) return CARDS_ON;

  const cardsOff = source.cardsOff === 1;
  if (cardsPath === null || source.state === "queued") return cardsOff ? CARDS_ON : null;

  const inInbox = source.state === "inbox" || source.state === "briefed";
  return { kind: inInbox ? "go_deeper" : "chat" };
}
