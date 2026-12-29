import type { AppDb } from "@/db/client";
import * as schema from "@/db/schema";
import { makeTestDb } from "@/db/testDb";

import { nextPageToRead, PAGE_UNREADABLE_ERROR } from "./pageReads";
import { markPageRead, retryFailedSource } from "./readerState";

// expo-crypto is a native module; node's crypto gives the same UUIDs.
jest.mock("expo-crypto", () => ({ randomUUID: () => require("crypto").randomUUID() }));

const UNREADABLE = { processing: "failed", processingError: PAGE_UNREADABLE_ERROR };

function pageToRead(db: AppDb): string | null {
  const tried = new Set(db.select().from(schema.pageReads).all().map((read) => read.sourceId));
  return nextPageToRead(db.select().from(schema.sources).all(), tried)?.id ?? null;
}

describe("retryFailedSource", () => {
  it("asks the server first, and has the phone read the page only if the server is turned away again", () => {
    const db = makeTestDb();
    db.insert(schema.sources)
      .values({
        id: "s1", url: "https://example.com/paper.pdf", kind: "article", state: "queued", intent: "queue",
        createdAt: "x", updatedAt: "x", ...UNREADABLE,
      })
      .run();
    markPageRead(db, "s1");

    retryFailedSource(db, "s1");

    expect(db.select().from(schema.outbox).all().map((row) => row.type)).toEqual(["retry_source"]);
    expect(pageToRead(db)).toBeNull();

    db.update(schema.sources).set(UNREADABLE).run();
    expect(pageToRead(db)).toBe("s1");
  });
});
