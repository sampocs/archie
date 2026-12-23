import { chooseIntent, EMPTY_CHOICE } from "./types";

describe("chooseIntent", () => {
  const finished = {
    intent: "finished" as const,
    reaction: "full" as const,
    note: "good",
    queuePrimer: true,
    makeCards: false,
    collection: null,
  };

  it("resets the other intent's answers when the intent changes", () => {
    expect(chooseIntent(finished, "queue")).toEqual({
      ...EMPTY_CHOICE,
      intent: "queue",
    });
  });

  it("keeps the answers when the same intent is re-selected", () => {
    expect(chooseIntent(finished, "finished")).toBe(finished);
  });
});
