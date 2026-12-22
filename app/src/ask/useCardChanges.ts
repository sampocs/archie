import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useMemo } from "react";

import { db } from "@/db/client";
import * as schema from "@/db/schema";

import {
  viewOfCardChangesRow,
  type CardChangesItemKind,
  type CardChangesView,
  type ItemCard,
} from "./cardChanges";

/** The chat's stored card-changes proposals, grouped by the answer that proposed them, in the order they were proposed. */
export function useConversationCardChanges(
  conversationId: string,
): Map<string, CardChangesView[]> {
  const { data } = useLiveQuery(
    db
      .select()
      .from(schema.cardChangeProposals)
      .where(eq(schema.cardChangeProposals.conversationId, conversationId))
      .orderBy(asc(schema.cardChangeProposals.createdAt)),
    [conversationId],
  );
  return useMemo(() => {
    const byMessage = new Map<string, CardChangesView[]>();
    for (const row of data) {
      const view = viewOfCardChangesRow(row);
      if (view)
        byMessage.set(row.messageId, [
          ...(byMessage.get(row.messageId) ?? []),
          view,
        ]);
    }
    return byMessage;
  }, [data]);
}

/** One proposal's stored row, once the phone has it (after a pull, or right after Apply / Undo / Discard). */
export function useCardChangesRow(id: string): CardChangesView | null {
  const { data } = useLiveQuery(
    db
      .select()
      .from(schema.cardChangeProposals)
      .where(eq(schema.cardChangeProposals.id, id)),
    [id],
  );
  return useMemo(
    () => (data[0] ? viewOfCardChangesRow(data[0]) : null),
    [data],
  );
}

/** The topic a topic primer belongs to, for opening a topic item from its header; null until the phone has it. */
export function useTopicIdOfPrimer(primerId: string | null): string | null {
  const { data } = useLiveQuery(
    db
      .select({ topicId: schema.topicPrimers.topicId })
      .from(schema.topicPrimers)
      .where(eq(schema.topicPrimers.id, primerId ?? "")),
    [primerId],
  );
  return primerId === null ? null : (data[0]?.topicId ?? null);
}

/**
 * An item's live cards in the order its card list numbers them (oldest first, as the server numbers a
 * proposal's rows); a topic's cards sit on any of its primer versions, so it needs the topic id (empty until known).
 */
export function useItemCards(
  kind: CardChangesItemKind,
  itemId: string,
  topicId: string | null,
): ItemCard[] {
  const { data } = useLiveQuery(
    db
      .select({ id: schema.cards.id, question: schema.cards.question })
      .from(schema.cards)
      .where(
        and(
          isNull(schema.cards.deletedAt),
          itemCardsFilter(kind, itemId, topicId),
        ),
      )
      .orderBy(asc(schema.cards.createdAt), asc(schema.cards.id)),
    [kind, itemId, topicId],
  );
  return data;
}

function itemCardsFilter(
  kind: CardChangesItemKind,
  itemId: string,
  topicId: string | null,
): SQL {
  switch (kind) {
    case "source":
      return eq(schema.cards.sourceId, itemId);
    case "take":
      return eq(schema.cards.takeId, itemId);
    case "topic_primer":
      return inArray(
        schema.cards.topicPrimerId,
        db
          .select({ id: schema.topicPrimers.id })
          .from(schema.topicPrimers)
          .where(eq(schema.topicPrimers.topicId, topicId ?? "")),
      );
  }
}
