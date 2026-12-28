import type * as schema from "@/db/schema";
import { cardsWord } from "@/review/labels";
import { takesWord } from "@/takes/takes";
import type { ProposedTake, PulledCardSetProposal } from "@/sync/engine";

import { segmentValue } from "./cardPick";

export type CardSetStatus = "proposed" | "saved" | "replaced" | "discarded";
export type ProposedCard = {
  kind: string;
  question: string;
  answer: string;
  detail: string[];
};
export type { ProposedTake };
export type CardSetRow = typeof schema.cardSetProposals.$inferSelect;

// The `cards` event's data is the row as the pull sends it.
export type CardSetWire = PulledCardSetProposal;

/** What the chat shows of a card set, the same whether it came from the stream or from the phone's rows. */
export type CardSetView = {
  id: string;
  title: string;
  cheatSheet: string;
  cards: ProposedCard[];
  takes: ProposedTake[];
  status: CardSetStatus;
  savedSourceId: string | null;
  kept: number[] | null;
  keptTakes: number[] | null;
};

/** What the owner has ticked on a set: a tick per card and per take, and which takes to save as new ones. */
export type CardSetPicks = {
  cards: boolean[];
  takes: boolean[];
  asNew: boolean[];
};
export type PickPart = keyof CardSetPicks;

/** Whether a saved set's Open should go back: the chat was opened from that same item's page, which is still below it. */
export function opensByGoingBack(
  fromNote: string | undefined,
  itemId: string,
): boolean {
  return fromNote === itemId;
}

/** What "Make cards" under an answer sends: the same as typing it, so Ask makes the set with the whole chat in view. */
export const MAKE_CARDS_MESSAGE = "Make cards";

/** What "Update cards" sends while a set is open: Ask brings that set up to date with the chat since it was proposed. */
export const UPDATE_CARDS_MESSAGE = "Update cards";

const STATUSES = new Set<string>([
  "proposed",
  "saved",
  "replaced",
  "discarded",
]);

/** A stored card set for the chat; a row of an unknown status (a newer server) reads as null. */
export function viewOfCardSetRow(row: CardSetRow): CardSetView | null {
  if (!STATUSES.has(row.status)) return null;
  return {
    id: row.id,
    title: row.title,
    cheatSheet: row.cheatSheet,
    cards: parseCards(row.cards),
    takes: takesIn(parseJson(row.takes)),
    status: row.status as CardSetStatus,
    savedSourceId: row.savedSourceId,
    kept: parseKept(row.kept),
    keptTakes: parseKept(row.keptTakes),
  };
}

export function viewOfCardSetWire(wire: CardSetWire): CardSetView {
  return {
    id: wire.id,
    title: wire.title,
    cheatSheet: wire.cheat_sheet,
    cards: wire.cards.map(withDetail),
    takes: takesIn(wire.takes),
    status: STATUSES.has(wire.status)
      ? (wire.status as CardSetStatus)
      : "proposed",
    savedSourceId: wire.saved_source_id,
    kept: wire.kept,
    keptTakes: wire.kept_takes ?? null,
  };
}

/** The columns of a pulled (or just-returned) card set, for an upsert. */
export function cardSetValues(
  row: PulledCardSetProposal,
): Omit<CardSetRow, "id"> {
  return {
    conversationId: row.conversation_id,
    messageId: row.message_id,
    title: row.title,
    cheatSheet: row.cheat_sheet,
    cards: JSON.stringify(row.cards),
    takes: JSON.stringify(row.takes ?? []),
    status: row.status,
    savedSourceId: row.saved_source_id,
    kept: row.kept === null ? null : JSON.stringify(row.kept),
    keptTakes: row.kept_takes ? JSON.stringify(row.kept_takes) : null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The status the block shows. A still-proposed stored set reads as replaced once the live answer holds a newer set
 * (`replacedLive`), as the server marks it when it saves that one; any other stored status wins.
 */
export function shownCardSetStatus(
  view: Pick<CardSetView, "status">,
  replacedLive = false,
): CardSetStatus {
  return view.status === "proposed" && replacedLive ? "replaced" : view.status;
}

/** What a card-set block shows: the whole proposal, a saved set's line and item, or one collapsed line. */
export type CardSetBlock =
  | { kind: "proposed" }
  | { kind: "saved"; line: string; itemId: string | null }
  | { kind: "collapsed"; left: string; right: string };

/** The block for a set as it now stands (see `shownCardSetStatus`). */
export function cardSetBlock(
  view: CardSetView,
  replacedLive = false,
): CardSetBlock {
  switch (shownCardSetStatus(view, replacedLive)) {
    case "proposed":
      return { kind: "proposed" };
    case "saved":
      return {
        kind: "saved",
        line: savedLine(view),
        itemId: view.savedSourceId,
      };
    case "replaced":
      return { kind: "collapsed", left: "Earlier proposal", right: "Replaced" };
    case "discarded": {
      const what = hasCheatSheet(view)
        ? "Cheat sheet"
        : view.cards.length > 0
          ? "Cards"
          : "Takes";
      return {
        kind: "collapsed",
        left: `${what} · ${view.title}`,
        right: "Discarded",
      };
    }
  }
}

/** A note's set has no cheat sheet (the note already has its write-up), so its block shows only the cards. */
export function hasCheatSheet(view: Pick<CardSetView, "cheatSheet">): boolean {
  return view.cheatSheet.trim() !== "";
}

/** "3 cards and 2 takes saved": the toast after Save. */
export function savedToast(picks: CardSetPicks): string {
  return `${keptParts(picks).join(" and ")} saved`;
}

/** What would be saved, in words, leaving out a part with nothing kept: ["3 cards", "2 takes"]. */
function keptParts(picks: Pick<CardSetPicks, "cards" | "takes">): string[] {
  const cards = keptIndices(picks.cards).length;
  const takes = keptIndices(picks.takes).length;
  return [
    ...(cards > 0 ? [cardsWord(cards)] : []),
    ...(takes > 0 ? [takesWord(takes)] : []),
  ];
}

/** How many cards and takes would be saved; Save is off at none. */
export function keptTotal(picks: CardSetPicks): number {
  return keptIndices(picks.cards).length + keptIndices(picks.takes).length;
}

/** Every card starts kept; a new proposal has a new id, so its ticks start over. */
export function allKept(count: number): boolean[] {
  return Array.from({ length: count }, () => true);
}

export function toggleKept(kept: boolean[], index: number): boolean[] {
  return kept.map((value, at) => (at === index ? !value : value));
}

/** The indices Save sends: the kept cards, in order. */
export function keptIndices(kept: boolean[]): number[] {
  return kept.flatMap((value, index) => (value ? [index] : []));
}

/** Each card set's Keep ticks, by set id; the screen holds them so the next question can carry them. */
export type CardSetTicks = Record<string, boolean[]>;

/** Anything with a Keep tick per row: a card set's cards, or card changes' rows (passed as `cards`). */
export type TickedSet = { id: string; cards: readonly unknown[] };

/**
 * A set's ticks as the owner left them; one never touched this visit (or whose cards changed) falls back to the ticks
 * an earlier question stored (`startingPicks`), then to every card kept.
 */
export function ticksOf(
  ticks: CardSetTicks,
  view: TickedSet,
  seeded: boolean[] | null = null,
): boolean[] {
  const stored = ticks[view.id];
  if (stored && stored.length === view.cards.length) return stored;
  return seeded ?? allKept(view.cards.length);
}

/** One part of a set as rows with a tick each, under an id of its own: the parts' ticks live side by side. */
export function pickRows(
  view: Pick<CardSetView, "id" | "cards" | "takes">,
  part: PickPart,
): TickedSet {
  return part === "cards"
    ? { id: view.id, cards: view.cards }
    : { id: `${view.id}:${part}`, cards: view.takes };
}

/**
 * How a part starts before the owner touches it this visit: the ticks the latest question stored, else every card kept
 * and only the takes they asked for, since a suggested opinion is theirs only once they tick it.
 */
export function startingPicks(
  messages: { role: string; segments: string | null }[],
  view: Pick<CardSetView, "id" | "cards" | "takes">,
  part: PickPart,
): boolean[] {
  const choice = seededChoice(messages, view);
  switch (part) {
    case "cards":
      return choice
        ? view.cards.map((_, index) => choice.kept.includes(index))
        : allKept(view.cards.length);
    case "takes":
      return view.takes.map((take, index) =>
        choice?.kept_takes ? choice.kept_takes.includes(index) : take.ticked,
      );
    case "asNew":
      return view.takes.map(() => false);
  }
}

/** A set's ticks as they stand, part by part. */
export function picksOf(
  ticks: CardSetTicks,
  messages: { role: string; segments: string | null }[],
  view: Pick<CardSetView, "id" | "cards" | "takes">,
): CardSetPicks {
  const of = (part: PickPart) =>
    ticksOf(ticks, pickRows(view, part), startingPicks(messages, view, part));
  return { cards: of("cards"), takes: of("takes"), asNew: of("asNew") };
}

/**
 * The choice the latest question carried for this set, for a screen that remounted and lost its own. Only the newest
 * question counts: one sent with every card ticked stores no choice, so an older question's unticks must not come back.
 * Null when the newest question carried no choice for this set and this many cards and takes.
 */
function seededChoice(
  messages: { role: string; segments: string | null }[],
  view: Pick<CardSetView, "id" | "cards" | "takes">,
): CardSetChoice | null {
  const newest = messages.findLast((message) => message.role === "user");
  const choice = newest ? storedChoice(newest.segments) : null;
  if (
    choice?.proposal_id !== view.id ||
    choice.card_count !== view.cards.length ||
    (choice.take_count ?? 0) !== view.takes.length
  )
    return null;
  return choice;
}

/**
 * The Keep ticks a question carries (`card_set_choice`, as a question's stored segment holds them): the open set's kept
 * indices out of its card count, and out of its take count when it has takes. The server counts for itself.
 */
export type CardSetChoice = {
  proposal_id: string;
  kept: number[];
  card_count: number;
  kept_takes?: number[];
  take_count?: number;
};

/** What the next question carries for the chat's open set: nothing when there is none or its ticks are as proposed. */
export function cardSetChoice(
  view: Pick<CardSetView, "id" | "takes"> | null,
  picks: CardSetPicks | null,
): CardSetChoice | null {
  if (!view || !picks) return null;
  const takesAsProposed = view.takes.every(
    (take, index) => take.ticked === picks.takes[index],
  );
  if (picks.cards.every(Boolean) && takesAsProposed) return null;
  return {
    proposal_id: view.id,
    kept: keptIndices(picks.cards),
    card_count: picks.cards.length,
    ...(view.takes.length > 0
      ? {
          kept_takes: keptIndices(picks.takes),
          take_count: view.takes.length,
        }
      : {}),
  };
}

/** "Kept 3 of 5 cards · 1 of 2 takes": the muted line under a question that carried Keep ticks. */
export function choiceLine(
  choice: Omit<CardSetChoice, "proposal_id">,
): string {
  const parts = [
    ...(choice.card_count > 0
      ? [`${choice.kept.length} of ${cardsWord(choice.card_count)}`]
      : []),
    ...(choice.kept_takes && choice.take_count
      ? [`${choice.kept_takes.length} of ${takesWord(choice.take_count)}`]
      : []),
  ];
  return `Kept ${parts.join(" · ")}`;
}

/** The Keep ticks a stored question carried; null for one without them (or anything malformed). */
export function storedChoice(segments: string | null): CardSetChoice | null {
  // A question asked from review's card sheet also stores its picked cards beside the ticks.
  const choice = segmentValue(segments, "card_set_choice");
  if (typeof choice !== "object" || choice === null) return null;
  const { proposal_id, kept, card_count, kept_takes, take_count } =
    choice as Record<string, unknown>;
  if (
    typeof proposal_id !== "string" ||
    typeof card_count !== "number" ||
    !Array.isArray(kept)
  )
    return null;
  if (!kept.every((index) => typeof index === "number")) return null;
  const stored = { proposal_id, kept: kept as number[], card_count };
  const hasTakes =
    typeof take_count === "number" &&
    Array.isArray(kept_takes) &&
    kept_takes.every((index) => typeof index === "number");
  return hasTakes
    ? { ...stored, kept_takes: kept_takes as number[], take_count }
    : stored;
}

/** "Save 3 cards, 2 takes", or "Update …" when this chat already saved its item (a save then updates that item). */
export function saveLabel(picks: CardSetPicks, updating: boolean): string {
  return [updating ? "Update" : "Save", keptParts(picks).join(", ")]
    .join(" ")
    .trim();
}

/** "✓ Saved · 3 cards, 2 takes": how many of its cards and takes the saved set kept. */
export function savedLine(
  view: Pick<CardSetView, "kept" | "keptTakes" | "cards">,
): string {
  const cards = view.kept?.length ?? view.cards.length;
  const takes = view.keptTakes?.length ?? 0;
  const parts = [
    ...(cards > 0 ? [cardsWord(cards)] : []),
    ...(takes > 0 ? [takesWord(takes)] : []),
  ];
  return `✓ Saved · ${parts.join(", ")}`;
}

/** What a row's switch asks Ask for: the wording has to change with the kind, so it is rewritten rather than moved. */
export function switchMessage(part: "cards" | "takes", index: number): string {
  return part === "cards"
    ? `Make card ${index + 1} a take`
    : `Make take ${index + 1} a card`;
}

/** The takes of a stored or streamed set; anything that isn't one (or an older server's nothing) is left out. */
function takesIn(value: unknown): ProposedTake[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (take): take is ProposedTake =>
      typeof take === "object" &&
      take !== null &&
      typeof (take as ProposedTake).title === "string" &&
      Array.isArray((take as ProposedTake).reasons),
  );
}

function parseCards(json: string): ProposedCard[] {
  const parsed = parseJson(json);
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (card): card is LooseCard =>
        typeof card === "object" &&
        card !== null &&
        typeof (card as ProposedCard).question === "string" &&
        typeof (card as ProposedCard).answer === "string",
    )
    .map(withDetail);
}

type LooseCard = Omit<ProposedCard, "detail"> & { detail?: string[] };

/** A card with its detail lines; an older server's card (or stored row) has none. */
function withDetail(card: LooseCard): ProposedCard {
  const detail = Array.isArray(card.detail)
    ? card.detail.filter((line) => typeof line === "string")
    : [];
  return {
    kind: card.kind,
    question: card.question,
    answer: card.answer,
    detail,
  };
}

function parseKept(json: string | null): number[] | null {
  if (json === null) return null;
  const parsed = parseJson(json);
  return Array.isArray(parsed)
    ? parsed.filter((index): index is number => typeof index === "number")
    : null;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
