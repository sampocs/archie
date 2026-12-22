import type * as schema from "@/db/schema";
import { editLines } from "@/edits/content";
import { lineDiff, type DiffLine } from "@/edits/diff";
import type { PulledCardChangeProposal } from "@/sync/engine";

export type CardChange = "edited" | "new" | "removed";
export type CardChangesStatus =
  | "proposed"
  | "applied"
  | "undone"
  | "discarded"
  | "replaced"
  | "stale";
export type CardChangesItemKind = "source" | "take" | "topic_primer";
export type CardChangesRow = typeof schema.cardChangeProposals.$inferSelect;

// The `card_changes` event's data is the row as the pull sends it.
export type CardChangesWire = PulledCardChangeProposal;

/** A card's text as a row shows it; detail is a list of lines on the wire. */
export type ChangedCardText = {
  question: string;
  answer: string;
  detail: string[];
};

/**
 * One row of a card-changes proposal. An edited row carries the card's text `before` it; a removed row's text is the
 * card as it is now. `kind` is set only for a new card. `number` is the card's number in the item's card list (a new
 * card's the next one free), null on a row stored before cards were numbered.
 */
export type CardChangeView = ChangedCardText & {
  change: CardChange;
  cardId: string | null;
  kind: string | null;
  number: number | null;
  before: ChangedCardText | null;
};

/** What the chat shows of a card-changes proposal, the same whether it came from the stream or from the phone's rows. */
export type CardChangesView = {
  id: string;
  itemKind: CardChangesItemKind;
  itemId: string;
  title: string;
  description: string;
  changes: CardChangeView[];
  status: CardChangesStatus;
  kept: number[] | null;
};

const STATUSES = new Set<string>([
  "proposed",
  "applied",
  "undone",
  "discarded",
  "replaced",
  "stale",
]);
const CHANGES = new Set<string>(["edited", "new", "removed"]);
const ITEM_KINDS = new Set<string>(["source", "take", "topic_primer"]);

/** The mono badge on each row. */
export const CHANGE_BADGES: Record<CardChange, string> = {
  edited: "EDITED",
  new: "NEW",
  removed: "REMOVED",
};

/**
 * A stored proposal for the chat. One a newer server wrote that this phone can't read whole (an unknown status, item
 * kind or row) reads as null: dropping a row would shift the indices Apply sends.
 */
export function viewOfCardChangesRow(
  row: CardChangesRow,
): CardChangesView | null {
  if (!STATUSES.has(row.status)) return null;
  return viewOf({
    id: row.id,
    itemKind: row.itemKind,
    itemId: row.itemId,
    title: row.title,
    description: row.description,
    changes: parseJson(row.changes),
    status: row.status as CardChangesStatus,
    kept: parseKept(row.kept),
  });
}

/** A just-streamed proposal (always open); null when this phone can't read it whole, as for a stored row. */
export function viewOfCardChangesWire(
  wire: CardChangesWire,
): CardChangesView | null {
  return viewOf({
    id: wire.id,
    itemKind: wire.item_kind,
    itemId: wire.item_id,
    title: wire.title,
    description: wire.description,
    changes: wire.changes,
    status: STATUSES.has(wire.status)
      ? (wire.status as CardChangesStatus)
      : "proposed",
    kept: wire.kept,
  });
}

/** The columns of a pulled (or just-returned) proposal, for an upsert. */
export function cardChangesValues(
  row: PulledCardChangeProposal,
): Omit<CardChangesRow, "id"> {
  return {
    conversationId: row.conversation_id,
    messageId: row.message_id,
    itemKind: row.item_kind,
    itemId: row.item_id,
    title: row.title,
    description: row.description,
    changes: JSON.stringify(row.changes),
    status: row.status,
    kept: row.kept === null ? null : JSON.stringify(row.kept),
    applied: row.applied === null ? null : JSON.stringify(row.applied),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * The status the block shows. A still-proposed stored proposal reads as replaced once the live answer holds newer card
 * changes (`replacedLive`), as the server marks it when it saves that one; any other stored status wins.
 */
export function shownCardChangesStatus(
  view: Pick<CardChangesView, "status">,
  replacedLive = false,
): CardChangesStatus {
  return view.status === "proposed" && replacedLive ? "replaced" : view.status;
}

/** What a card-changes block shows: the rows to decide on, the applied line, Undone, or one collapsed line. */
export type CardChangesBlock =
  | { kind: "open" }
  | { kind: "applied"; line: string }
  | { kind: "undone" }
  | { kind: "collapsed"; left: string; right: string; readOnly: string };

type OverStatus = "discarded" | "replaced" | "stale";

const COLLAPSED_RIGHT: Record<OverStatus, string> = {
  discarded: "Discarded",
  replaced: "Replaced",
  stale: "Changed since",
};

// The footer of an over proposal opened with Show: why its rows can't be applied any more.
const READ_ONLY_LINE: Record<OverStatus, string> = {
  discarded: "Discarded · can't be applied",
  replaced: "Replaced by newer changes · can't be applied",
  stale: "Cards changed since · can't be applied",
};

/** The block for a proposal as it now stands (see `shownCardChangesStatus`). */
export function cardChangesBlock(
  view: CardChangesView,
  replacedLive = false,
): CardChangesBlock {
  const status = shownCardChangesStatus(view, replacedLive);
  switch (status) {
    case "proposed":
      return { kind: "open" };
    case "applied":
      return { kind: "applied", line: appliedLine(view) };
    case "undone":
      return { kind: "undone" };
    case "discarded":
    case "replaced":
    case "stale":
      return {
        kind: "collapsed",
        left: `Card changes · ${view.title}`,
        right: COLLAPSED_RIGHT[status],
        readOnly: READ_ONLY_LINE[status],
      };
  }
}

// The applied line's parts, in the order it names them.
const APPLIED_WORDS = [
  ["edited", "edited"],
  ["new", "added"],
  ["removed", "removed"],
] as const;

/**
 * "Applied · 1 edited, 1 added": what Apply did to the kept rows (every row when the phone doesn't know which), only
 * the non-zero parts, edited then added then removed.
 */
export function appliedLine(
  view: Pick<CardChangesView, "changes" | "kept">,
): string {
  const kept = view.kept ?? view.changes.map((_, index) => index);
  const count = (change: CardChange) =>
    kept.filter((index) => view.changes[index]?.change === change).length;
  const parts = APPLIED_WORDS.map(([change, word]) => ({
    count: count(change),
    word,
  }))
    .filter((part) => part.count > 0)
    .map((part) => `${part.count} ${part.word}`);
  return parts.length > 0 ? `Applied · ${parts.join(", ")}` : "Applied";
}

/** "Apply 2": the kept rows Apply would write. */
export function applyLabel(keptCount: number): string {
  return `Apply ${keptCount}`;
}

// What a skipped row says will happen to its card instead.
const SKIPPED_WORDS: Record<CardChange, string> = {
  edited: "won't be changed",
  new: "won't be added",
  removed: "won't be removed",
};

/** A skipped row's one line: "Card 2 won't be removed". */
export function skippedLine(change: CardChange, number: number): string {
  return `Card ${number} ${SKIPPED_WORDS[change]}`;
}

/**
 * The number a row shows: its card's number in the item's list, so it matches the list above and what the owner types
 * ("remove card 3"); a row stored before cards were numbered falls back to its place in the proposal.
 */
export function rowNumber(
  row: Pick<CardChangeView, "number">,
  index: number,
): number {
  return row.number ?? index + 1;
}

// Past this many, the untouched cards are counted rather than named.
const MAX_NAMED_UNCHANGED = 5;

/** One of the item's live cards, as an open proposal's See all lists the untouched ones. */
export type ItemCard = { id: string; question: string };

/**
 * One line of an open proposal's See all, which lists the item's whole set in order: a changed row (by its index in the
 * proposal), an untouched card dimmed to its question, or a fold of several untouched cards in a row.
 */
export type SetEntry =
  | { kind: "change"; index: number }
  | { kind: "unchanged"; number: number; question: string }
  | { kind: "unchanged-run"; from: number; to: number };

// This many untouched cards in a row or more fold into one "Cards 8–14 unchanged" line.
const MIN_FOLDED_RUN = 3;

/**
 * See all's lines: the item's cards in list order, each changed one as its row and the rest dimmed (long runs folded),
 * then the new cards, which come after the last. Just the rows, in order, when the phone doesn't know the item's cards
 * or the rows predate card numbers. Every row appears once, so none is ever hidden from Apply.
 */
export function setEntries(
  changes: CardChangeView[],
  itemCards: ItemCard[],
): SetEntry[] {
  const rows: SetEntry[] = changes.map((_, index) => ({
    kind: "change",
    index,
  }));
  if (itemCards.length === 0 || changes.some((row) => row.number === null))
    return rows;

  const rowOfCard = new Map(
    changes.flatMap((row, index) =>
      row.cardId === null ? [] : [[row.cardId, index] as const],
    ),
  );
  const listed = itemCards.map((card, position): SetEntry => {
    const index = rowOfCard.get(card.id);
    if (index !== undefined) return { kind: "change", index };
    return { kind: "unchanged", number: position + 1, question: card.question };
  });
  const placed = new Set(
    listed.flatMap((entry) => (entry.kind === "change" ? [entry.index] : [])),
  );
  // New cards, and any row whose card the phone no longer lists, follow the set.
  const after = rows.filter(
    (entry) => entry.kind === "change" && !placed.has(entry.index),
  );
  return [...foldRuns(listed), ...after];
}

function foldRuns(entries: SetEntry[]): SetEntry[] {
  const folded: SetEntry[] = [];
  let run: { number: number; question: string }[] = [];
  const flush = () => {
    if (run.length >= MIN_FOLDED_RUN)
      folded.push({
        kind: "unchanged-run",
        from: run[0].number,
        to: run[run.length - 1].number,
      });
    else
      folded.push(
        ...run.map((card): SetEntry => ({ kind: "unchanged", ...card })),
      );
    run = [];
  };
  for (const entry of entries) {
    if (entry.kind === "unchanged") {
      run.push({ number: entry.number, question: entry.question });
      continue;
    }
    flush();
    folded.push(entry);
  }
  flush();
  return folded;
}

/** A folded run of untouched cards, beside its UNCHANGED badge: "Cards 8–14". */
export function unchangedRunLine(from: number, to: number): string {
  return `Cards ${from}–${to}`;
}

/**
 * The line under an open proposal naming the item's cards it leaves alone, so a gap in the row numbers reads as
 * "untouched", not "missing": "Cards 2 and 7 stay as they are". `itemCardIds` is the item's live cards in list order;
 * null when every card changes, or while the phone doesn't know the item's cards (or the rows aren't numbered).
 */
export function unchangedLine(
  changes: CardChangeView[],
  itemCardIds: string[],
): string | null {
  if (itemCardIds.length === 0 || changes.some((row) => row.number === null))
    return null;
  const changed = new Set(changes.map((row) => row.cardId));
  const unchanged = itemCardIds.flatMap((id, index) =>
    changed.has(id) ? [] : [index + 1],
  );
  if (unchanged.length === 0) return null;
  if (unchanged.length === 1) return `Card ${unchanged[0]} stays as it is`;
  if (unchanged.length > MAX_NAMED_UNCHANGED)
    return `The other ${unchanged.length} cards stay as they are`;
  const named = `${unchanged.slice(0, -1).join(", ")} and ${unchanged[unchanged.length - 1]}`;
  return `Cards ${named} stay as they are`;
}

/**
 * The bar above the composer while an open proposal is scrolled out of view: "2 card changes waiting", counting only
 * the rows not skipped, so it matches the Apply beside it.
 */
export function waitingLine(keptCount: number): string {
  if (keptCount === 0) return "Card changes all skipped";
  return keptCount === 1
    ? "1 card change waiting"
    : `${keptCount} card changes waiting`;
}

/**
 * The chat's open card changes: the latest stored proposal still waiting on Apply or Discard, unless the live answer
 * holds newer ones, which replace it. Only one is ever open, since each new one replaces the one before.
 */
export function openCardChanges(
  stored: Map<string, CardChangesView[]>,
  liveHasChanges: boolean,
): CardChangesView | null {
  if (liveHasChanges) return null;
  return (
    [...stored.values()]
      .flat()
      .findLast((view) => view.status === "proposed") ?? null
  );
}

/** A vertical span in the chat's scroll content, in points from its top. */
export type Span = { top: number; bottom: number };

// How much of a proposal must show for it to count as on screen: enough to see it's there and reach for it.
const ON_SCREEN_MIN = 80;

/** Whether enough of the proposal shows in the scrolled viewport (all of it, when it is shorter than the minimum). */
export function onScreen(proposal: Span, viewport: Span): boolean {
  const shown =
    Math.min(proposal.bottom, viewport.bottom) -
    Math.max(proposal.top, viewport.top);
  return shown >= Math.min(ON_SCREEN_MIN, proposal.bottom - proposal.top);
}

/** An edited row's change as the edit diff shows a card's: question, answer and detail lines, before then after. */
export function changeDiff(row: CardChangeView): DiffLine[] {
  if (row.before === null) return [];
  return lineDiff(cardLines(row.before), cardLines(row));
}

/** Where the item's header opens it; a topic needs its topic id, looked up from the primer (null until known). */
export function itemHref(
  kind: CardChangesItemKind,
  itemId: string,
  topicId: string | null,
): {
  pathname: "/source/[id]" | "/take/[id]" | "/topic/[id]";
  params: { id: string };
} | null {
  switch (kind) {
    case "source":
      return { pathname: "/source/[id]", params: { id: itemId } };
    case "take":
      return { pathname: "/take/[id]", params: { id: itemId } };
    case "topic_primer":
      return topicId === null
        ? null
        : { pathname: "/topic/[id]", params: { id: topicId } };
  }
}

function cardLines(card: ChangedCardText): string[] {
  return editLines("card", {
    question: card.question,
    answer: card.answer,
    detail: card.detail.join("\n"),
  });
}

type LooseView = Omit<CardChangesView, "itemKind" | "changes"> & {
  itemKind: string;
  changes: unknown;
};

function viewOf(loose: LooseView): CardChangesView | null {
  if (!ITEM_KINDS.has(loose.itemKind) || !Array.isArray(loose.changes))
    return null;
  const changes = loose.changes.map(parseChange);
  if (changes.some((change) => change === null)) return null;
  return {
    ...loose,
    itemKind: loose.itemKind as CardChangesItemKind,
    changes: changes as CardChangeView[],
  };
}

function parseChange(value: unknown): CardChangeView | null {
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const text = parseText(record);
  if (
    typeof record.change !== "string" ||
    !CHANGES.has(record.change) ||
    text === null
  )
    return null;
  return {
    change: record.change as CardChange,
    cardId: typeof record.card_id === "string" ? record.card_id : null,
    kind: typeof record.kind === "string" ? record.kind : null,
    number: typeof record.number === "number" ? record.number : null,
    ...text,
    before: parseText(record.before),
  };
}

function parseText(value: unknown): ChangedCardText | null {
  if (typeof value !== "object" || value === null) return null;
  const { question, answer, detail } = value as Record<string, unknown>;
  if (typeof question !== "string" || typeof answer !== "string") return null;
  const lines = Array.isArray(detail)
    ? detail.filter((line): line is string => typeof line === "string")
    : [];
  return { question, answer, detail: lines };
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
