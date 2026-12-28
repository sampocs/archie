import { and, count, eq, isNull, min } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useEffect } from "react";

import { db } from "@/db/client";
import * as schema from "@/db/schema";
import { showToast } from "@/ui/toasts";

import { clearPendingRefreshToast, usePendingRefreshToast } from "./pendingToast";
import { cardsAddedMessage } from "./refresher";

/** Announces a note's Done: a fixed message at once, else "N review cards added from …" once a refreshed note's cards arrive, on whatever screen the user is on. */
export function RefreshToastRoot() {
  const pending = usePendingRefreshToast();
  const { data } = useLiveQuery(
    db
      .select({ sourceId: min(schema.cards.sourceId), count: count() })
      .from(schema.cards)
      .where(and(eq(schema.cards.sourceId, pending?.sourceId ?? ""), isNull(schema.cards.deletedAt))),
    [pending?.sourceId],
  );
  // The query still holds the last note's cards for a moment after the note changes.
  const synced = data[0]?.sourceId === pending?.sourceId ? (data[0]?.count ?? 0) : 0;
  const cardCount = pending?.cardCount ?? synced;

  useEffect(() => {
    if (!pending) return;
    // Unless they were saved in a chat, the cards are made by the server after Done syncs, so nothing shows until they land.
    if (!pending.message && cardCount === 0) return;
    showToast({ message: pending.message ?? cardsAddedMessage(cardCount, pending.title) });
    clearPendingRefreshToast();
  }, [pending, cardCount]);

  return null;
}
