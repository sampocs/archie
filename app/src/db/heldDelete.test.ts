import { eq } from "drizzle-orm";

import { createDbSyncStore } from "@/sync/transport";

import type { AppDb } from "./client";
import { holdDelete, undoHeldDelete } from "./heldDelete";
import { releaseHeld } from "./outbox";
import * as schema from "./schema";
import { makeTestDb } from "./testDb";

// expo-crypto is a native module; node's crypto gives the same UUIDs.
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
jest.mock("@/api/client", () => ({ apiFetch: jest.fn() }));

const CHANGED = "2026-11-01T00:00:00Z";

function dbWithChat(): AppDb {
  const db = makeTestDb();
  db.insert(schema.syncState).values({ id: 1, position: 5, lastPushFailed: 0 }).onConflictDoNothing().run();
  db.insert(schema.conversations).values({ id: "chat1", title: "Rates", createdAt: CHANGED, updatedAt: CHANGED }).run();
  return db;
}

const chat = (db: AppDb) => db.select().from(schema.conversations).where(eq(schema.conversations.id, "chat1")).get();
const position = (db: AppDb) => db.select().from(schema.syncState).get()?.position;

describe("a held delete", () => {
  it("hides the row at once but isn't sent until released", async () => {
    const db = dbWithChat();
    const store = createDbSyncStore(db);

    const held = holdDelete(db, "chat", "chat1");
    expect(chat(db)?.deletedAt).not.toBeNull();
    expect(await store.pendingActions(10)).toEqual([]);

    releaseHeld(db, held.outboxId);
    expect(await store.pendingActions(10)).toMatchObject([{ type: "delete_conversation", payload: { id: "chat1" } }]);
    // Too late: the server may already have it.
    expect(undoHeldDelete(db, held)).toBe(false);
    expect(chat(db)?.deletedAt).not.toBeNull();
  });

  it("comes back as it was on Undo, with nothing left to send", async () => {
    const db = dbWithChat();

    expect(undoHeldDelete(db, holdDelete(db, "chat", "chat1"))).toBe(true);

    expect(chat(db)).toMatchObject({ deletedAt: null, updatedAt: CHANGED });
    releaseHeld(db);
    expect(await createDbSyncStore(db).pendingActions(10)).toEqual([]);
  });

  it("isn't brought back by a pull, and Undo pulls again what that pull skipped", async () => {
    const db = dbWithChat();
    const held = holdDelete(db, "chat", "chat1");

    await createDbSyncStore(db).applyPage({
      rows: {
        sources: [], artifacts: [], cards: [],
        conversations: [{
          id: "chat1", title: "Renamed elsewhere", about_source_id: null, about_topic_primer_id: null,
          about_take_id: null, about_card_id: null, deleted_at: null, created_at: CHANGED, updated_at: CHANGED, change_seq: 9,
        } as never],
      },
      position: 9,
      more: false,
    });
    expect(chat(db)?.deletedAt).not.toBeNull();
    expect(position(db)).toBe(9);

    undoHeldDelete(db, held);
    expect(chat(db)?.deletedAt).toBeNull();
    expect(position(db)).toBeLessThan(9);
  });
});
