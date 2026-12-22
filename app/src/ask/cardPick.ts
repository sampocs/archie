// The cards a question asked from review's "All N cards" sheet carries: every card the sheet showed, in its order, and
// the ones ticked to change. The chat lists them, ticks as sent, above that question. Kept pure so it can be tested.

/** As the server takes it in `card_pick` and stores it in the question's segments. */
export type CardPick = { shown: string[]; picked: string[] };

const CARD_PICK_KEY = "card_pick";

/** What the sheet sends: the shown ids with the ticked ones, or null when nothing is ticked. */
export function cardPickOf(
  shownIds: string[],
  ticked: boolean[],
): CardPick | null {
  const picked = shownIds.filter((_, index) => ticked[index]);
  return picked.length === 0 ? null : { shown: shownIds, picked };
}

/** The picked cards a stored question carried; null for one without them (or anything malformed). */
export function storedPick(segments: string | null): CardPick | null {
  return asPick(segmentValue(segments, CARD_PICK_KEY));
}

/** The value a question's stored segments hold under `key`, wherever it sits among them; null if none does. */
export function segmentValue(segments: string | null, key: string): unknown {
  if (segments === null) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(segments);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const segment: unknown = parsed.find(
    (entry) => typeof entry === "object" && entry !== null && key in entry,
  );
  return segment ? (segment as Record<string, unknown>)[key] : null;
}

/** The pick a chat link carries (a route param, as JSON), or null. */
export function pickParam(param: string | undefined): CardPick | null {
  if (!param) return null;
  try {
    return asPick(JSON.parse(param));
  } catch {
    return null;
  }
}

/** "You ticked 2 of 5 cards to change", the line over a pick's list. */
export function pickLine(pick: CardPick): string {
  const total = pick.shown.length;
  return `You ticked ${pick.picked.length} of ${total} ${total === 1 ? "card" : "cards"} to change`;
}

function asPick(value: unknown): CardPick | null {
  if (typeof value !== "object" || value === null) return null;
  const { shown, picked } = value as Record<string, unknown>;
  if (!isIds(shown) || !isIds(picked) || picked.length === 0) return null;
  return { shown, picked };
}

function isIds(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((id) => typeof id === "string");
}
