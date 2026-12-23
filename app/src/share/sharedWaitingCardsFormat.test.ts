import { parseSharedWaitingCards } from "./sharedWaitingCardsFormat";

describe("parseSharedWaitingCards", () => {
  it("keeps the ids and drops anything else", () => {
    expect(parseSharedWaitingCards('["s1",2,null,"s2"]')).toEqual(["s1", "s2"]);
  });

  it("reads a missing, half-written or foreign value as nothing waiting", () => {
    expect(parseSharedWaitingCards(null)).toEqual([]);
    expect(parseSharedWaitingCards('["s1')).toEqual([]);
    expect(parseSharedWaitingCards('{"id":"s1"}')).toEqual([]);
  });
});
