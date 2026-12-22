import { endCards } from "./makeCards";

const question = (id: string) => ({ id, role: "user", status: "complete" });
const answer = (id: string, status = "complete") => ({
  id,
  role: "assistant",
  status,
});
const base = {
  hasCardSet: () => false,
  aboutKind: null,
  questionInFlight: false,
  openSet: false,
  openChanges: false,
};

describe("endCards", () => {
  it("is the last answer only, not every earlier one", () => {
    const turns = [question("q1"), answer("a1"), question("q2"), answer("a2")];
    expect(endCards({ ...base, turns })).toEqual({
      answerId: "a2",
      update: false,
    });
  });

  it("offers Update cards while an earlier set is still open", () => {
    const turns = [question("q1"), answer("a1"), question("q2"), answer("a2")];
    const hasCardSet = (id: string) => id === "a1";
    expect(endCards({ ...base, turns, hasCardSet, openSet: true })).toEqual({
      answerId: "a2",
      update: true,
    });
  });

  it("is none in a chat about a review card", () => {
    expect(
      endCards({
        ...base,
        turns: [question("q1"), answer("a1")],
        aboutKind: "card",
      }),
    ).toBeNull();
  });

  it("is none while a question is in flight, or when the chat ends on a question", () => {
    expect(
      endCards({
        ...base,
        turns: [question("q1"), answer("a1")],
        questionInFlight: true,
      }),
    ).toBeNull();
    expect(
      endCards({
        ...base,
        turns: [question("q1"), answer("a1"), question("q2")],
      }),
    ).toBeNull();
  });

  it("is none when the last answer failed or already proposed cards", () => {
    expect(
      endCards({ ...base, turns: [question("q1"), answer("a1", "failed")] }),
    ).toBeNull();
    const turns = [question("q1"), answer("a1")];
    expect(
      endCards({
        ...base,
        turns,
        hasCardSet: (id) => id === "a1",
        openSet: true,
      }),
    ).toBeNull();
  });

  it("is none while card changes wait on Apply, which they carry themselves", () => {
    expect(
      endCards({
        ...base,
        turns: [question("q1"), answer("a1")],
        openChanges: true,
      }),
    ).toBeNull();
  });

  it("is offered in a chat about a note or source", () => {
    expect(
      endCards({
        ...base,
        turns: [question("q1"), answer("a1")],
        aboutKind: "source",
      }),
    ).toEqual({
      answerId: "a1",
      update: false,
    });
  });
});
