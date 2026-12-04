import { and, isNotNull, isNull, ne } from "drizzle-orm";

import type { AppDb } from "./client";
import * as schema from "./schema";

/**
 * The due dates of every other card that is in the review rotation, for spreading a new due date onto a lighter day.
 * Skips the full `isReviewable` check, which is close enough because reviewed cards are almost always reviewable.
 */
export function getOtherDueDates(db: AppDb, cardId: string): string[] {
  const { cards } = schema;
  const rows = db
    .select({ dueAt: cards.dueAt })
    .from(cards)
    .where(
      and(
        isNull(cards.deletedAt),
        ne(cards.fsrsState, "new"),
        ne(cards.kind, "quiz"),
        isNotNull(cards.dueAt),
        ne(cards.id, cardId),
      ),
    )
    .all();
  return rows.flatMap((row) => (row.dueAt === null ? [] : [row.dueAt]));
}
