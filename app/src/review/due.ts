import { daysFrom } from "./days";
import type { CardRow } from "./types";

/** New cards are always due; others for the whole of their due day, whatever time of day `dueAt` holds. */
export function isDue(card: CardRow, now: Date): boolean {
  return card.fsrsState === "new" || (card.dueAt !== null && daysFrom(now, new Date(card.dueAt)) <= 0);
}

// A new card has no due date; it counts as due since it was made.
export function effectiveDue(card: CardRow): number {
  return Date.parse(card.dueAt ?? card.createdAt);
}
