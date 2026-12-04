import { cardRow, dayAt } from "@/review/testCards";

import { getOtherDueDates } from "./dueDates";
import * as schema from "./schema";
import { makeTestDb } from "./testDb";

describe("getOtherDueDates", () => {
  it("returns the due dates of live, scheduled, non-quiz cards other than the one graded", () => {
    const db = makeTestDb();
    const scheduled = { fsrsState: "review", dueAt: dayAt(3) };
    db.insert(schema.cards)
      .values([
        cardRow({ id: "graded", ...scheduled, dueAt: dayAt(1) }),
        cardRow({ id: "kept-a", ...scheduled, dueAt: dayAt(5) }),
        cardRow({ id: "kept-b", fsrsState: "learning", dueAt: dayAt(6) }),
        cardRow({ id: "deleted", ...scheduled, deletedAt: dayAt(0) }),
        cardRow({ id: "new", fsrsState: "new", dueAt: dayAt(7) }),
        cardRow({ id: "quiz", ...scheduled, kind: "quiz", dueAt: dayAt(8) }),
        cardRow({ id: "undated", fsrsState: "review", dueAt: null }),
      ])
      .run();

    expect(getOtherDueDates(db, "graded").sort()).toEqual([dayAt(5), dayAt(6)].sort());
  });
});
