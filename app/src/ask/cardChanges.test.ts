import {
  appliedLine,
  applyLabel,
  cardChangesBlock,
  cardChangesValues,
  CHANGE_BADGES,
  changeDiff,
  itemHref,
  onScreen,
  openCardChanges,
  shownCardChangesStatus,
  setEntries,
  skippedLine,
  unchangedLine,
  waitingLine,
  viewOfCardChangesRow,
  viewOfCardChangesWire,
  type CardChangesView,
  type CardChangesWire,
} from "./cardChanges";
import { allKept, keptIndices, toggleKept } from "./cardSets";

// A split: the card edited (keeps its history), one card added, and a duplicate removed.
const edited = {
  change: "edited",
  card_id: "c1",
  kind: "concept",
  question: "Why is a JWT hard to revoke?",
  answer: "Nothing is looked up.",
  detail: ["The signature is trusted."],
  before: {
    question: "Why is a JWT hard to revoke, and where does it live?",
    answer: "Nothing is looked up.",
    detail: [],
  },
  base_version: 3,
};
const added = {
  change: "new",
  card_id: null,
  kind: "mechanism",
  question: "Where should a browser keep a JWT?",
  answer: "An httpOnly cookie.",
  detail: [],
  before: null,
  base_version: null,
};
const removed = {
  change: "removed",
  card_id: "c2",
  kind: "concept",
  question: "Can a JWT be revoked?",
  answer: "Not before it expires.",
  detail: [],
  before: null,
  base_version: 2,
};

const wire = (overrides: Partial<CardChangesWire> = {}): CardChangesWire => ({
  id: "cc1",
  conversation_id: "k1",
  message_id: "m1",
  item_kind: "source",
  item_id: "s1",
  title: "JWT vs session tokens",
  description: "Split the card in two",
  changes: [edited, added, removed],
  status: "proposed",
  kept: null,
  applied: null,
  created_at: "2026-12-16T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  change_seq: 0,
  ...overrides,
});

const view = (overrides: Partial<CardChangesWire> = {}): CardChangesView =>
  viewOfCardChangesWire(wire(overrides))!;

describe("reading a proposal", () => {
  it("reads the wire's rows with their change, card, text and before", () => {
    const read = view();
    expect(read.itemKind).toBe("source");
    expect(
      read.changes.map((row) => [row.change, row.cardId, row.kind]),
    ).toEqual([
      ["edited", "c1", "concept"],
      ["new", null, "mechanism"],
      ["removed", "c2", "concept"],
    ]);
    expect(read.changes[0].detail).toEqual(["The signature is trusted."]);
    expect(read.changes[0].before?.question).toBe(
      "Why is a JWT hard to revoke, and where does it live?",
    );
    expect(read.changes[1].before).toBeNull();
  });

  it("stores what it pulled and reads the same proposal back from the row", () => {
    const pulled = wire({
      status: "applied",
      kept: [0, 1],
      applied: [{ index: 0, card_id: "c1", version: 4 }],
    });
    const values = cardChangesValues(pulled);
    expect(values.kept).toBe("[0,1]");
    expect(JSON.parse(values.applied!)).toEqual(pulled.applied);

    const fromRow = viewOfCardChangesRow({ id: pulled.id, ...values });
    expect(fromRow).toEqual({ ...viewOfCardChangesWire(pulled), kept: [0, 1] });
    expect(fromRow?.status).toBe("applied");
  });

  it("keeps a row's null kept and applied as null", () => {
    const values = cardChangesValues(wire());
    expect(values.kept).toBeNull();
    expect(values.applied).toBeNull();
    expect(viewOfCardChangesRow({ id: "cc1", ...values })?.kept).toBeNull();
  });

  it("reads a row with a missing detail as no lines", () => {
    const { detail: _detail, ...noDetail } = added;
    expect(view({ changes: [noDetail] }).changes[0].detail).toEqual([]);
  });

  it("reads a whole proposal it can't fully read as null, so kept indices never shift", () => {
    expect(
      viewOfCardChangesWire(
        wire({ changes: [edited, { ...added, change: "merged" }] }),
      ),
    ).toBeNull();
    expect(
      viewOfCardChangesWire(wire({ changes: [edited, { change: "new" }] })),
    ).toBeNull();
    expect(viewOfCardChangesWire(wire({ item_kind: "collection" }))).toBeNull();
    const values = cardChangesValues(wire());
    expect(
      viewOfCardChangesRow({ id: "cc1", ...values, status: "archived" }),
    ).toBeNull();
    expect(
      viewOfCardChangesRow({ id: "cc1", ...values, changes: "not json" }),
    ).toBeNull();
  });

  it("reads an unknown streamed status as open", () => {
    expect(view({ status: "pondering" }).status).toBe("proposed");
  });
});

describe("the block", () => {
  it("is open while proposed, and replaced once the live answer holds newer card changes", () => {
    expect(cardChangesBlock(view())).toEqual({ kind: "open" });
    expect(shownCardChangesStatus(view(), true)).toBe("replaced");
    expect(cardChangesBlock(view(), true)).toEqual({
      kind: "collapsed",
      left: "Card changes · JWT vs session tokens",
      right: "Replaced",
      readOnly: "Replaced by newer changes · can't be applied",
    });
  });

  it("keeps any decided status even when the live answer holds newer card changes", () => {
    expect(shownCardChangesStatus(view({ status: "applied" }), true)).toBe(
      "applied",
    );
    expect(cardChangesBlock(view({ status: "undone" }), true)).toEqual({
      kind: "undone",
    });
  });

  it("collapses discarded and changed-since proposals to one line", () => {
    expect(cardChangesBlock(view({ status: "discarded" }))).toMatchObject({
      kind: "collapsed",
      right: "Discarded",
    });
    expect(cardChangesBlock(view({ status: "stale" }))).toMatchObject({
      kind: "collapsed",
      right: "Changed since",
    });
    expect(cardChangesBlock(view({ status: "replaced" }))).toMatchObject({
      kind: "collapsed",
      right: "Replaced",
    });
  });

  it("shows what Apply did to the kept rows once applied", () => {
    expect(cardChangesBlock(view({ status: "applied", kept: [0, 1] }))).toEqual(
      {
        kind: "applied",
        line: "Applied · 1 edited, 1 added",
      },
    );
  });
});

describe("the applied line", () => {
  it("names only the non-zero parts, edited then added then removed", () => {
    expect(appliedLine(view({ kept: [0, 1, 2] }))).toBe(
      "Applied · 1 edited, 1 added, 1 removed",
    );
    expect(appliedLine(view({ kept: [2] }))).toBe("Applied · 1 removed");
    expect(appliedLine(view({ kept: [1, 0] }))).toBe(
      "Applied · 1 edited, 1 added",
    );
  });

  it("counts several rows of one change", () => {
    expect(
      appliedLine(view({ changes: [added, added, removed], kept: [0, 1, 2] })),
    ).toBe("Applied · 2 added, 1 removed");
  });

  it("counts every row when the phone doesn't know which were kept", () => {
    expect(appliedLine(view({ kept: null }))).toBe(
      "Applied · 1 edited, 1 added, 1 removed",
    );
  });

  it("ignores kept indices past the rows, and says only Applied when none count", () => {
    expect(appliedLine(view({ kept: [7] }))).toBe("Applied");
  });
});

describe("Keep ticks and Apply", () => {
  it("starts with every row kept; unticking drops it from Apply and from its count", () => {
    const kept = allKept(view().changes.length);
    expect(applyLabel(keptIndices(kept).length)).toBe("Apply 3");
    const unticked = toggleKept(kept, 2);
    expect(keptIndices(unticked)).toEqual([0, 1]);
    expect(applyLabel(keptIndices(unticked).length)).toBe("Apply 2");
  });

  it("badges each change", () => {
    expect(view().changes.map((row) => CHANGE_BADGES[row.change])).toEqual([
      "EDITED",
      "NEW",
      "REMOVED",
    ]);
  });
});

describe("See change", () => {
  it("diffs an edited row's card before and after, question, answer and detail", () => {
    expect(changeDiff(view().changes[0])).toEqual([
      {
        kind: "removed",
        text: "Question: Why is a JWT hard to revoke, and where does it live?",
      },
      { kind: "added", text: "Question: Why is a JWT hard to revoke?" },
      { kind: "same", text: "Answer: Nothing is looked up." },
      { kind: "added", text: "Detail:" },
      { kind: "added", text: "The signature is trusted." },
    ]);
  });

  it("has nothing to diff for a row without a before", () => {
    expect(changeDiff(view().changes[1])).toEqual([]);
  });
});

describe("opening the item", () => {
  it("opens a source or take by its id, and a topic by the primer's topic once known", () => {
    expect(itemHref("source", "s1", null)).toEqual({
      pathname: "/source/[id]",
      params: { id: "s1" },
    });
    expect(itemHref("take", "t1", null)).toEqual({
      pathname: "/take/[id]",
      params: { id: "t1" },
    });
    expect(itemHref("topic_primer", "p1", "topic1")).toEqual({
      pathname: "/topic/[id]",
      params: { id: "topic1" },
    });
    expect(itemHref("topic_primer", "p1", null)).toBeNull();
  });
});

describe("skipping a row", () => {
  it("says what happens to the card instead", () => {
    expect(skippedLine("removed", 2)).toBe("Card 2 won't be removed");
    expect(skippedLine("new", 8)).toBe("Card 8 won't be added");
    expect(skippedLine("edited", 3)).toBe("Card 3 won't be changed");
  });
});

describe("the cards a proposal leaves alone", () => {
  const row = (cardId: string | null, number: number | null) => ({
    change: (cardId === null ? "new" : "removed") as "new" | "removed",
    cardId,
    kind: null,
    number,
    question: "Q",
    answer: "A",
    detail: [],
    before: null,
  });
  const seven = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"];

  it("names the untouched cards by their numbers in the item's list", () => {
    const changes = [
      row("c1", 1),
      row("c3", 3),
      row("c4", 4),
      row("c5", 5),
      row("c6", 6),
    ];
    expect(unchangedLine(changes, seven)).toBe(
      "Cards 2 and 7 stay as they are",
    );
    expect(unchangedLine([row("c1", 1), row(null, 8)], seven)).toBe(
      "The other 6 cards stay as they are",
    );
    expect(
      unchangedLine(
        [row("c1", 1), row("c2", 2), row("c3", 3), row("c5", 5)],
        seven,
      ),
    ).toBe("Cards 4, 6 and 7 stay as they are");
    expect(unchangedLine([row("c1", 1)], ["c1", "c2"])).toBe(
      "Card 2 stays as it is",
    );
  });

  it("says nothing when every card changes, the cards aren't known yet, or the rows predate numbers", () => {
    expect(
      unchangedLine([row("c1", 1), row("c2", 2)], ["c1", "c2"]),
    ).toBeNull();
    expect(unchangedLine([row("c1", 1)], [])).toBeNull();
    expect(unchangedLine([row("c1", null)], seven)).toBeNull();
  });
});

describe("the waiting bar's line", () => {
  it("counts the rows not skipped, to match Apply", () => {
    expect(waitingLine(2)).toBe("2 card changes waiting");
    expect(waitingLine(1)).toBe("1 card change waiting");
    expect(waitingLine(0)).toBe("Card changes all skipped");
  });
});

describe("the open card changes", () => {
  const byMessage = (...views: CardChangesView[]) =>
    new Map(views.map((v, index) => [`m${index}`, [v]]));

  it("is the latest still-proposed one", () => {
    const older = view({ id: "old", status: "replaced" });
    const newer = view({ id: "new" });
    expect(openCardChanges(byMessage(older, newer), false)?.id).toBe("new");
  });

  it("is none once decided, or while the live answer holds newer card changes", () => {
    expect(
      openCardChanges(byMessage(view({ status: "applied" })), false),
    ).toBeNull();
    expect(openCardChanges(byMessage(view()), true)).toBeNull();
  });
});

describe("whether the proposal is on screen", () => {
  const viewport = { top: 500, bottom: 1200 };

  it("counts a proposal with enough of it showing at either edge", () => {
    expect(onScreen({ top: 1100, bottom: 1400 }, viewport)).toBe(true);
    expect(onScreen({ top: 300, bottom: 600 }, viewport)).toBe(true);
  });

  it("doesn't count a sliver, or one scrolled wholly past", () => {
    expect(onScreen({ top: 1150, bottom: 1450 }, viewport)).toBe(false);
    expect(onScreen({ top: 100, bottom: 400 }, viewport)).toBe(false);
  });

  it("needs all of a proposal shorter than the minimum", () => {
    expect(onScreen({ top: 1140, bottom: 1190 }, viewport)).toBe(true);
    expect(onScreen({ top: 1170, bottom: 1220 }, viewport)).toBe(false);
  });
});

describe("See all's whole set", () => {
  const row = (
    change: "edited" | "new" | "removed",
    cardId: string | null,
    number: number | null,
  ) => ({
    change,
    cardId,
    kind: null,
    number,
    question: "Q",
    answer: "A",
    detail: [],
    before: null,
  });
  const cards = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `c${index + 1}`,
      question: `Question ${index + 1}?`,
    }));

  it("lists the item's cards in order with the changes in place and new cards after the last", () => {
    const changes = [
      row("edited", "c6", 6),
      row("removed", "c1", 1),
      row("new", null, 8),
      row("removed", "c3", 3),
    ];
    expect(setEntries(changes, cards(7))).toEqual([
      { kind: "change", index: 1 },
      { kind: "unchanged", number: 2, question: "Question 2?" },
      { kind: "change", index: 3 },
      { kind: "unchanged", number: 4, question: "Question 4?" },
      { kind: "unchanged", number: 5, question: "Question 5?" },
      { kind: "change", index: 0 },
      { kind: "unchanged", number: 7, question: "Question 7?" },
      { kind: "change", index: 2 },
    ]);
  });

  it("folds three or more untouched cards in a row into one line", () => {
    expect(setEntries([row("edited", "c2", 2)], cards(9))).toEqual([
      { kind: "unchanged", number: 1, question: "Question 1?" },
      { kind: "change", index: 0 },
      { kind: "unchanged-run", from: 3, to: 9 },
    ]);
  });

  it("falls back to just the rows when the cards aren't known or the rows predate numbers, never dropping one", () => {
    const rows = [
      { kind: "change", index: 0 },
      { kind: "change", index: 1 },
    ];
    expect(
      setEntries([row("edited", "c1", 1), row("new", null, 3)], []),
    ).toEqual(rows);
    expect(
      setEntries([row("edited", "c1", null), row("new", null, null)], cards(2)),
    ).toEqual(rows);
    // A card the phone no longer lists still shows its row, after the set.
    expect(setEntries([row("removed", "gone", 2)], cards(1))).toEqual([
      { kind: "unchanged", number: 1, question: "Question 1?" },
      { kind: "change", index: 0 },
    ]);
  });
});
