import { allCorrectLine, goOverSummaryLine, goOverTitle, stillWrong, turnedCorrect } from "./goOver";

const ORDER = ["a", "b", "c", "d", "e"];

describe("stillWrong", () => {
  it("lists missed cards before partly ones, each in session order", () => {
    const list = stillWrong(
      [
        { cardId: "a", outcome: "partly" },
        { cardId: "b", outcome: "got_it" },
        { cardId: "c", outcome: "missed" },
        { cardId: "d", outcome: "partly" },
        { cardId: "e", outcome: "missed" },
      ],
      ORDER,
    );
    expect(list).toEqual([
      { cardId: "c", grade: "missed" },
      { cardId: "e", grade: "missed" },
      { cardId: "a", grade: "partly" },
      { cardId: "d", grade: "partly" },
    ]);
  });

  it("goes by each card's latest outcome across passes", () => {
    const list = stillWrong(
      [
        { cardId: "a", outcome: "missed" },
        { cardId: "b", outcome: "missed" },
        { cardId: "c", outcome: "got_it" },
        // The go-over pass: a now correct, b only partly, and c dropped after a got_it never comes back.
        { cardId: "a", outcome: "got_it" },
        { cardId: "b", outcome: "partly" },
      ],
      ORDER,
    );
    expect(list).toEqual([{ cardId: "b", grade: "partly" }]);
  });

  it("leaves out dropped cards", () => {
    expect(
      stillWrong(
        [
          { cardId: "a", outcome: "missed" },
          { cardId: "a", outcome: "dropped" },
        ],
        ORDER,
      ),
    ).toEqual([]);
  });
});

describe("turnedCorrect", () => {
  it("counts the pass's cards whose latest outcome is now got_it", () => {
    const entries = [
      { cardId: "a", outcome: "missed" as const },
      { cardId: "b", outcome: "partly" as const },
      { cardId: "c", outcome: "missed" as const },
      { cardId: "a", outcome: "got_it" as const },
      { cardId: "b", outcome: "got_it" as const },
      { cardId: "c", outcome: "missed" as const },
    ];
    expect(turnedCorrect(["a", "b", "c"], entries)).toBe(2);
  });
});

describe("Done lines after a go-over", () => {
  it("titles the pass by what it turned correct", () => {
    expect(goOverTitle(3)).toBe("3 more down.");
    expect(goOverTitle(0)).toBe("Not yet.");
  });

  it("says how many went over and how many are left", () => {
    expect(goOverSummaryLine(5, 3, 2)).toBe("Went over 5 cards in 3 minutes. 2 still need work.");
    expect(goOverSummaryLine(1, 1, 1)).toBe("Went over 1 card in 1 minute. 1 still needs work.");
  });

  it("counts the cards and passes on All correct", () => {
    expect(allCorrectLine(12, 3)).toBe("All 12 cards, in 3 passes.");
    expect(allCorrectLine(1, 2)).toBe("The 1 card, in 2 passes.");
  });
});
