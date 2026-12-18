import { cardsWord } from "./labels";
import type { TallyEntry } from "./tally";

export type StillWrong = { cardId: string; grade: "missed" | "partly" };

/**
 * The cards whose latest outcome in this run is missed or partly, for Done's "Worth another look": missed first, then
 * partly, each in `order` (the session's own card order). A card later got right, or dropped, leaves the list.
 */
export function stillWrong(entries: TallyEntry[], order: readonly string[]): StillWrong[] {
  const latest = new Map(entries.map((entry) => [entry.cardId, entry.outcome]));
  const withGrade = (grade: StillWrong["grade"]): StillWrong[] =>
    order.filter((cardId) => latest.get(cardId) === grade).map((cardId) => ({ cardId, grade }));
  return [...withGrade("missed"), ...withGrade("partly")];
}

/** How many of a go-over pass's cards it turned correct (their latest outcome is now got_it). */
export function turnedCorrect(passIds: readonly string[], entries: TallyEntry[]): number {
  const latest = new Map(entries.map((entry) => [entry.cardId, entry.outcome]));
  return passIds.filter((cardId) => latest.get(cardId) === "got_it").length;
}

/** Done's title after a go-over pass: "3 more down." (or "Not yet." when the pass turned none). */
export function goOverTitle(turned: number): string {
  return turned === 0 ? "Not yet." : `${turned} more down.`;
}

/** "Went over 5 cards in 3 minutes. 2 still need work." */
export function goOverSummaryLine(wentOver: number, minutes: number, remaining: number): string {
  const went = `Went over ${cardsWord(wentOver)} in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
  return `${went} ${remaining} still ${remaining === 1 ? "needs" : "need"} work.`;
}

/** "All 12 cards, in 3 passes." (a single card reads "The 1 card, in 2 passes."). */
export function allCorrectLine(cards: number, passes: number): string {
  const lead = cards === 1 ? "The 1 card" : `All ${cards} cards`;
  return `${lead}, in ${passes} ${passes === 1 ? "pass" : "passes"}.`;
}
