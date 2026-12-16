import { asc, eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { useMemo } from "react";

import { db } from "@/db/client";
import * as schema from "@/db/schema";

import { viewOfCardChangesRow, type CardChangesView } from "./cardChanges";

/** The chat's stored card-changes proposals, grouped by the answer that proposed them, in the order they were proposed. */
export function useConversationCardChanges(conversationId: string): Map<string, CardChangesView[]> {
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
      if (view) byMessage.set(row.messageId, [...(byMessage.get(row.messageId) ?? []), view]);
    }
    return byMessage;
  }, [data]);
}

/** One proposal's stored row, once the phone has it (after a pull, or right after Apply / Undo / Discard). */
export function useCardChangesRow(id: string): CardChangesView | null {
  const { data } = useLiveQuery(
    db.select().from(schema.cardChangeProposals).where(eq(schema.cardChangeProposals.id, id)),
    [id],
  );
  return useMemo(() => (data[0] ? viewOfCardChangesRow(data[0]) : null), [data]);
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
