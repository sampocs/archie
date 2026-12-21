// Make cards for a library item once it's done: always through an Ask chat, never written blind.
/** Where Make cards goes: the chat about the item now, or Today's waiting banner until the phone can open one. */
export type SourceCardsPath = "chat" | "later";

/**
 * A chat opens only when Ask is known to be available and the phone is online. Offline, or with Ask not yet known (a
 * chat that can't answer would leave the item without cards), the cards wait on Today. With Ask known to be
 * unavailable there is no way to make them: null, and Make cards isn't offered.
 */
export function sourceCardsPath(askAvailable: boolean | null, online: boolean): SourceCardsPath | null {
  if (askAvailable === false) return null;
  return askAvailable === true && online ? "chat" : "later";
}

/** The Make cards row's line under its title in the finish sheet. */
export function makeCardsDetail(path: SourceCardsPath): string {
  return path === "chat"
    ? "Opens a chat to pick them · untick for things you don't need to remember"
    : "Offline · they'll wait on Today until you're back";
}
