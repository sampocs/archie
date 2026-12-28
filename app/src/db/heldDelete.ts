import { and, eq } from "drizzle-orm";

import { deleteConversation, deleteSource, dropCard, removeCollectionItem } from "./actions";
import type { AppDb } from "./client";
import * as schema from "./schema";

// The server has no undelete, so a delete with an Undo is made on the phone at once and its outbox entry is held back:
// Undo takes both away, and otherwise the entry is released to sync. Pulls leave a held row alone, as they do any row
// with an unsent action.

/** The single things that delete with an Undo. A collection or a take, which holds others, asks first instead. */
export type DeletableKind = "source" | "card" | "chat" | "post";

export type HeldDelete = {
  kind: DeletableKind;
  id: string;
  outboxId: string;
  // What the delete changed besides `deletedAt`: a chat's place in History is its last change.
  updatedAt: string | null;
  // Where syncing stood; see undoHeldDelete.
  position: number;
};

const DELETES = {
  source: deleteSource,
  card: dropCard,
  chat: deleteConversation,
  post: removeCollectionItem,
} as const;

/** Deletes on the phone and holds back telling the server. */
export function holdDelete(db: AppDb, kind: DeletableKind, id: string): HeldDelete {
  const updatedAt = lastChange(db, kind, id);
  const position = syncPosition(db);
  const outboxId = DELETES[kind](db, id, { held: true });
  return { kind, id, outboxId, updatedAt, position };
}

/** Brings the row back and forgets the delete. False when it was already sent, which nothing can take back. */
export function undoHeldDelete(db: AppDb, held: HeldDelete): boolean {
  return db.transaction((tx) => {
    const entry = tx
      .select({ id: schema.outbox.id })
      .from(schema.outbox)
      .where(and(eq(schema.outbox.id, held.outboxId), eq(schema.outbox.status, "held")))
      .get();
    if (!entry) return false;

    tx.delete(schema.outbox).where(eq(schema.outbox.id, held.outboxId)).run();
    const restored = { deletedAt: null, ...(held.updatedAt === null ? {} : { updatedAt: held.updatedAt }) };
    switch (held.kind) {
      case "source":
        tx.update(schema.sources).set(restored).where(eq(schema.sources.id, held.id)).run();
        break;
      case "card":
        tx.update(schema.cards).set({ deletedAt: null }).where(eq(schema.cards.id, held.id)).run();
        break;
      case "chat":
        tx.update(schema.conversations).set(restored).where(eq(schema.conversations.id, held.id)).run();
        break;
      case "post":
        tx.update(schema.collectionItems).set(restored).where(eq(schema.collectionItems.id, held.id)).run();
        break;
    }

    // A pull in the meantime skipped this row, and no later one would send that change again: pull from there once more.
    if (syncPosition(tx) > held.position) {
      tx.update(schema.syncState).set({ position: held.position }).where(eq(schema.syncState.id, 1)).run();
    }
    return true;
  });
}

type Reader = Pick<AppDb, "select">;

function syncPosition(db: Reader): number {
  return db.select().from(schema.syncState).where(eq(schema.syncState.id, 1)).get()?.position ?? 0;
}

function lastChange(db: Reader, kind: DeletableKind, id: string): string | null {
  // Cards keep no time of their last change.
  if (kind === "card") return null;
  const table = { source: schema.sources, chat: schema.conversations, post: schema.collectionItems }[kind];
  return db.select({ updatedAt: table.updatedAt }).from(table).where(eq(table.id, id)).get()?.updatedAt ?? null;
}
