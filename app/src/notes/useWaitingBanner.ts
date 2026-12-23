import { and, eq, inArray, isNull } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect, useMemo } from "react";

import { db } from "@/db/client";
import * as schema from "@/db/schema";

import { droppedWaiting, mergedWaiting, waitingBanner, type WaitingBanner } from "./waiting";

/**
 * The banner, read live from the waiting table and the sources. Rows that no longer count (deleted item, cards turned
 * off) are deleted as they are read, so the table does not grow, and a merged item's row moves to the one it joined
 * (unless that one already has cards: sharing a link again shouldn't ask for a second set).
 */
export function useWaitingBanner(): WaitingBanner | null {
  const { data: rows, updatedAt: rowsLoadedAt } = useLiveQuery(db.select().from(schema.waitingNoteCards));
  const { data: sources, updatedAt: sourcesLoadedAt } = useLiveQuery(
    db
      .select({
        id: schema.sources.id,
        title: schema.sources.title,
        url: schema.sources.url,
        kind: schema.sources.kind,
        deletedAt: schema.sources.deletedAt,
        cardsOff: schema.sources.cardsOff,
        processing: schema.sources.processing,
        mergedIntoId: schema.sources.mergedIntoId,
      })
      .from(schema.sources),
  );
  // Live queries start empty; pruning against an unloaded sources list would drop every row.
  const loaded = rowsLoadedAt !== undefined && sourcesLoadedAt !== undefined;

  useEffect(() => {
    if (!loaded) return;
    for (const { row, intoId } of mergedWaiting(rows, sources)) {
      db.transaction((tx) => {
        const card = tx
          .select({ id: schema.cards.id })
          .from(schema.cards)
          .where(and(eq(schema.cards.sourceId, intoId), isNull(schema.cards.deletedAt)))
          .get();
        if (!card) tx.insert(schema.waitingNoteCards).values({ ...row, sourceId: intoId }).onConflictDoNothing().run();
        tx.delete(schema.waitingNoteCards).where(eq(schema.waitingNoteCards.sourceId, row.sourceId)).run();
      });
    }

    const dropped = droppedWaiting(rows, sources);
    if (dropped.length === 0) return;
    db.delete(schema.waitingNoteCards).where(inArray(schema.waitingNoteCards.sourceId, dropped)).run();
  }, [loaded, rows, sources]);

  return useMemo(() => waitingBanner(rows, sources), [rows, sources]);
}
