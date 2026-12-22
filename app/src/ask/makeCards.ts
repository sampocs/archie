/**
 * What the end of a chat offers for cards, under its last turn when that is a finished answer without its own card
 * set: Make cards, or Update cards while an earlier set is still open (with that set's Save beside it, so keeping the
 * set as it is never needs a scroll back up). Both read the whole chat, so one row at the end does what a button under
 * every answer would. A chat about a review card never offers it (it is there to change that card), nor does one with
 * a question in flight, nor one with card changes waiting on Apply: those have their own Apply, and a new set beside them
 * read as a second, competing action.
 */
export type EndCards = { answerId: string; update: boolean };

export function endCards(input: {
  turns: { id: string; role: string; status: string }[];
  hasCardSet: (messageId: string) => boolean;
  aboutKind: string | null;
  questionInFlight: boolean;
  // A stored set still waiting on Save or Discard.
  openSet: boolean;
  // Card changes still waiting on Apply or Discard.
  openChanges: boolean;
}): EndCards | null {
  const last = input.turns.at(-1);
  if (
    input.aboutKind === "card" ||
    input.questionInFlight ||
    input.openChanges ||
    !last
  )
    return null;
  if (
    last.role !== "assistant" ||
    last.status !== "complete" ||
    input.hasCardSet(last.id)
  )
    return null;
  return { answerId: last.id, update: input.openSet };
}
