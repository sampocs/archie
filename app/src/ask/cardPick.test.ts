import { cardPickOf, pickLine, pickParam, storedPick } from "./cardPick";
import { storedChoice } from "./cardSets";

describe("cardPickOf", () => {
  it("keeps the sheet's order and only the ticked ids, or nothing when none is ticked", () => {
    expect(cardPickOf(["a", "b", "c"], [false, true, true])).toEqual({
      shown: ["a", "b", "c"],
      picked: ["b", "c"],
    });
    expect(cardPickOf(["a", "b"], [false, false])).toBeNull();
  });
});

describe("storedPick", () => {
  const pick = { shown: ["a", "b"], picked: ["b"] };
  const choice = { proposal_id: "p", kept: [0], card_count: 2 };

  it("finds the pick and the Keep ticks wherever they sit in a question's segments", () => {
    const segments = JSON.stringify([
      { card_set_choice: choice },
      { card_pick: pick },
    ]);
    expect(storedPick(segments)).toEqual(pick);
    expect(storedChoice(segments)).toEqual(choice);
    expect(storedPick(JSON.stringify([{ card_pick: pick }]))).toEqual(pick);
  });

  it("is null for a question without one or anything malformed", () => {
    expect(storedPick(null)).toBeNull();
    expect(storedPick("not json")).toBeNull();
    expect(
      storedPick(JSON.stringify([{ card_set_choice: choice }])),
    ).toBeNull();
    expect(
      storedPick(JSON.stringify([{ card_pick: { shown: ["a"], picked: [] } }])),
    ).toBeNull();
    expect(
      storedPick(JSON.stringify([{ card_pick: { shown: [1], picked: [1] } }])),
    ).toBeNull();
  });
});

describe("pickParam", () => {
  it("reads a chat link's pick, and nothing from a missing or broken one", () => {
    expect(pickParam(JSON.stringify({ shown: ["a"], picked: ["a"] }))).toEqual({
      shown: ["a"],
      picked: ["a"],
    });
    expect(pickParam(undefined)).toBeNull();
    expect(pickParam("{")).toBeNull();
  });
});

describe("pickLine", () => {
  it("counts the ticked cards out of the shown ones", () => {
    expect(pickLine({ shown: ["a", "b", "c"], picked: ["b"] })).toBe(
      "You ticked 1 of 3 cards to change",
    );
    expect(pickLine({ shown: ["a"], picked: ["a"] })).toBe(
      "You ticked 1 of 1 card to change",
    );
  });
});
