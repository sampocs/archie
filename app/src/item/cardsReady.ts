// Make cards right after saving a link: when its chat can open. Pure, so it is testable without a database.
import type * as schema from "@/db/schema";

type ReadySource = Pick<typeof schema.sources.$inferSelect, "id" | "processing" | "mergedIntoId" | "deletedAt">;

/** Still being read, ready for its chat, or an item Archie has nothing to make cards from. */
export type CardsReadiness = "reading" | "ready" | "unreadable";

/**
 * The item a just-saved link ended up as: itself, or the earlier save of the same link the server merged it into. Null
 * until the pull brings it (a link shared from another app is only on the server at first).
 */
export function savedItem<Source extends ReadySource>(sources: Source[], sourceId: string): Source | null {
  const saved = sources.find((source) => source.id === sourceId) ?? null;
  if (!saved?.mergedIntoId) return saved;
  return sources.find((source) => source.id === saved.mergedIntoId) ?? null;
}

/**
 * The chat works from the summary, so it waits until that is written. A link the server couldn't read may still be read
 * by the phone, which sets it processing again, so "unreadable" isn't final.
 */
export function cardsReadiness(source: ReadySource | null): CardsReadiness {
  if (!source) return "reading";
  if (source.deletedAt !== null) return "unreadable";
  if (source.processing === "ready") return "ready";
  return source.processing === "failed" || source.processing === "unsupported" ? "unreadable" : "reading";
}
