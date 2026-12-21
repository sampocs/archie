// The waiting list's model, pure so it is testable without a database; useWaitingBanner reads it live.
import type * as schema from "@/db/schema";
import { CHAT_KIND } from "@/ui/sourceLabels";

export type WaitingRow = typeof schema.waitingNoteCards.$inferSelect;
export type WaitingSource = Pick<
  typeof schema.sources.$inferSelect,
  "id" | "title" | "url" | "kind" | "deletedAt" | "cardsOff"
>;

/** What Today's banner shows: the oldest waiting item, how many items are waiting in all, and whether all are notes. */
export type WaitingBanner = { sourceId: string; title: string; count: number; allNotes: boolean };

/**
 * The waiting rows that still count: the item exists, is not deleted, has cards on and isn't a chat item (whose cards
 * come from its own chat). Oldest waiting first.
 */
export function liveWaiting(rows: WaitingRow[], sources: WaitingSource[]): WaitingRow[] {
  const liveItems = new Set(
    sources
      .filter((source) => source.kind !== CHAT_KIND && source.deletedAt === null && source.cardsOff === 0)
      .map((source) => source.id),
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

/** The source ids of waiting rows that no longer count (missing, deleted, cards off, a chat item). */
export function droppedWaiting(rows: WaitingRow[], sources: WaitingSource[]): string[] {
  const kept = new Set(liveWaiting(rows, sources).map((row) => row.sourceId));
  return rows.map((row) => row.sourceId).filter((sourceId) => !kept.has(sourceId));
}
