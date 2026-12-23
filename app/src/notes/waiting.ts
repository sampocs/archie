// The waiting list's model, pure so it is testable without a database; useWaitingBanner reads it live.
import type * as schema from "@/db/schema";
import { CHAT_KIND } from "@/ui/sourceLabels";

export type WaitingRow = typeof schema.waitingNoteCards.$inferSelect;
export type WaitingSource = Pick<
  typeof schema.sources.$inferSelect,
  "id" | "title" | "url" | "kind" | "deletedAt" | "cardsOff" | "processing" | "mergedIntoId"
>;

/** What Today's banner shows: the oldest waiting item, how many items are waiting in all, and whether all are notes. */
export type WaitingBanner = { sourceId: string; title: string; count: number; allNotes: boolean };

// A chat item's cards come from its own chat.
function canHaveCards(source: WaitingSource): boolean {
  return source.kind !== CHAT_KIND && source.deletedAt === null && source.cardsOff === 0;
}

// The chat works from the summary, so an item is held back until it is written (or has failed). An unsupported link, such
// as a whole show, has none until an episode is picked.
const HELD_BACK: readonly string[] = ["pending", "processing", "unsupported"];

/** The waiting rows the banner can offer now: the item can have cards and is processed. Oldest waiting first. */
export function liveWaiting(rows: WaitingRow[], sources: WaitingSource[]): WaitingRow[] {
  const liveItems = new Set(
    sources.filter((source) => canHaveCards(source) && !HELD_BACK.includes(source.processing)).map((source) => source.id),
  );

  return rows
    .filter((row) => liveItems.has(row.sourceId))
    .sort((first, second) => first.waitingAt.localeCompare(second.waitingAt) || first.sourceId.localeCompare(second.sourceId));
}

/** The banner for the waiting list, or null when nothing waits. Its title is the oldest item's. */
export function waitingBanner(rows: WaitingRow[], sources: WaitingSource[]): WaitingBanner | null {
  const live = liveWaiting(rows, sources);
  if (live.length === 0) return null;

  const byId = new Map(sources.map((source) => [source.id, source]));
  const oldest = byId.get(live[0].sourceId)!;
  const allNotes = live.every((row) => byId.get(row.sourceId)?.kind === "note");
  return { sourceId: oldest.id, title: oldest.title ?? oldest.url, count: live.length, allNotes };
}

/** What the banner says the cards wait for: the one item's title, else "2 notes" or "2 items". */
export function waitingSubject(banner: WaitingBanner): string {
  if (banner.count === 1) return banner.title;
  return `${banner.count} ${banner.allNotes ? "notes" : "items"}`;
}

/**
 * The source ids of waiting rows that no longer count (deleted, cards off, a chat item). One with no local source is
 * kept: a source shared from another app is waiting before the pull that brings it.
 */
export function droppedWaiting(rows: WaitingRow[], sources: WaitingSource[]): string[] {
  const dropped = new Set(
    sources.filter((source) => !canHaveCards(source) && source.mergedIntoId === null).map((source) => source.id),
  );
  return rows.map((row) => row.sourceId).filter((sourceId) => dropped.has(sourceId));
}

/** Waiting rows whose item the server merged into an earlier save of the same link, with the item they now belong to. */
export function mergedWaiting(rows: WaitingRow[], sources: WaitingSource[]): { row: WaitingRow; intoId: string }[] {
  const mergedInto = new Map(sources.map((source) => [source.id, source.mergedIntoId]));
  return rows.flatMap((row) => {
    const intoId = mergedInto.get(row.sourceId);
    return intoId ? [{ row, intoId }] : [];
  });
}
