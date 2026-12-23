import { addSource, finishPrimer, setRead } from "@/db/actions";
import { onActionQueued } from "@/db/outbox";
import * as schema from "@/db/schema";
import { makeTestDb } from "@/db/testDb";
import { createDbSyncStore } from "@/sync/transport";

jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));
jest.mock("expo-constants", () => ({ __esModule: true, default: { expoConfig: { extra: {} } } }));

const settled = () => new Promise((resolve) => setImmediate(resolve));

describe("onActionQueued", () => {
  it("syncs after a local change commits, once however many actions it queued", async () => {
    const db = makeTestDb();
    const id = await addSource(db, { url: "https://example.com", intent: "queue" });
    db.delete(schema.outbox).run();

    const seen: string[][] = [];
    const unsubscribe = onActionQueued(() => {
      // As a sync run does: the pending actions are read as soon as the listener fires.
      void createDbSyncStore(db).pendingActions(50).then((batch) => seen.push(batch.map((entry) => entry.type)));
    });

    finishPrimer(db, id);
    expect(seen).toEqual([]);
    await settled();
    expect(seen).toHaveLength(1);
    expect([...seen[0]].sort()).toEqual(["queue_primer", "set_primer_opened"]);

    setRead(db, id, true);
    await settled();
    expect(seen).toHaveLength(2);

    unsubscribe();
    setRead(db, id, false);
    await settled();
    expect(seen).toHaveLength(2);
  });
});
