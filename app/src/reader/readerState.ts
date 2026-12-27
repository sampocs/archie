import { eq } from "drizzle-orm";
import { useSyncExternalStore } from "react";

import type { AppDb } from "@/db/client";
import * as schema from "@/db/schema";

// The page being read right now, and the ones that couldn't be reached since the app came forward. In memory: a page
// that wouldn't open (no signal, say) is worth another try next time, unlike one that opened without an article.
type ReaderState = { readingId: string | null; unreachable: ReadonlySet<string> };

let state: ReaderState = { readingId: null, unreachable: new Set() };
const listeners = new Set<() => void>();

function setState(change: Partial<ReaderState>): void {
  state = { ...state, ...change };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useReaderState(): ReaderState {
  return useSyncExternalStore(subscribe, () => state);
}

export function setReadingId(readingId: string | null): void {
  setState({ readingId });
}

export function markUnreachable(sourceId: string): void {
  setState({ unreachable: new Set([...state.unreachable, sourceId]) });
}

export function forgetUnreachable(): void {
  setState({ unreachable: new Set() });
}

export function markPageRead(db: AppDb, sourceId: string): void {
  const readAt = new Date().toISOString();
  db.insert(schema.pageReads)
    .values({ sourceId, readAt })
    .onConflictDoUpdate({ target: schema.pageReads.sourceId, set: { readAt } })
    .run();
}

/** Forgets that the page was tried, so the reader takes it up again. */
export function readPageAgain(db: AppDb, sourceId: string): void {
  setState({ unreachable: new Set([...state.unreachable].filter((id) => id !== sourceId)) });
  db.delete(schema.pageReads).where(eq(schema.pageReads.sourceId, sourceId)).run();
}
