import { KICKERS, shownStatus, statusLine, targetHref, undoConflictMessage } from "./proposalState";

describe("shownStatus", () => {
  it("shows a proposal as stale once this phone's copy of the target moved past its base version", () => {
    expect(shownStatus({ status: "proposed", baseVersion: 1 }, 1)).toBe("proposed");
    expect(shownStatus({ status: "proposed", baseVersion: 1 }, 2)).toBe("stale");
    expect(shownStatus({ status: "proposed", baseVersion: 2 }, 1)).toBe("proposed");
  });

  it("trusts the server's status otherwise, and waits while the target hasn't loaded", () => {
    expect(shownStatus({ status: "proposed", baseVersion: 1 }, null)).toBe("proposed");
    expect(shownStatus({ status: "applied", baseVersion: 1 }, 2)).toBe("applied");
    expect(shownStatus({ status: "undone", baseVersion: 1 }, 3)).toBe("undone");
  });
});

it("shows a proposed row as superseded when the live answer has a newer one, and leaves other statuses alone", () => {
  expect(shownStatus({ status: "proposed", baseVersion: 1 }, 1, true)).toBe("superseded");
  for (const status of ["applied", "undone", "discarded", "stale"] as const) {
    expect(shownStatus({ status, baseVersion: 1 }, 1, true)).toBe(status);
  }
});

it("opens each kind's own page", () => {
  expect(["summary", "primer", "topic_primer", "take", "card"].map((kind) => targetHref(kind as never, "x"))).toEqual([
    "/source/x",
    "/primer/x",
    "/topic/x",
    "/take/x",
    "/review/session?mode=card&id=x",
  ]);
});

it("has no page to open for a card removal", () => {
  expect(targetHref("card_removal", "c1")).toBeNull();
});

it("words a removal's ending as removed, not applied, and a stale one as already removed", () => {
  expect(statusLine("card_removal", "applied")).toBe("Removed");
  expect(statusLine("card_removal", "stale")).toBe("Already removed");
  expect(statusLine("card_removal", "undone")).toBe("Undone");
  expect(statusLine("card", "applied")).toBe("Applied");
  expect(statusLine("card", "stale")).toBe("Changed since you asked. Ask again to redo it.");
});

it("titles a removal 'Remove card', apart from a card edit's kicker", () => {
  expect(KICKERS.card_removal).toBe("Remove card");
  expect(KICKERS.card).toBe("Edit · Card");
});

it("words a refused Undo of a removal without pointing at Earlier versions, which removals don't have", () => {
  expect(undoConflictMessage("card_removal")).toBe(
    "This card can't come back: it's already back, or where it came from changed.",
  );
  expect(undoConflictMessage("card")).toContain("Earlier versions");
});
