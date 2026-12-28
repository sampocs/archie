import { cardKicker, chatItemLine } from "./kicker";
import { cardRow, conversationRow, reviewData, sourceRow } from "./testCards";

describe("cardKicker", () => {
  it("reads Your take in the takes' colour for a take card", () => {
    const card = cardRow({ sourceId: null, takeId: "k1", kind: "take" });
    expect(cardKicker(card, reviewData([]))).toEqual({ label: "Your take", suffix: undefined, domain: "History" });
  });

  it("reads From Ask in the about item's colour for a chat card, else Other", () => {
    const chatData = reviewData([], {
      conversations: [
        conversationRow({ id: "about-source", aboutKind: "source", aboutSourceId: "s1" }),
        conversationRow({ id: "general" }),
      ],
    });
    const chatCard = (conversationId: string) => cardRow({ sourceId: null, conversationId });

    expect(cardKicker(chatCard("about-source"), chatData)).toEqual({
      label: "From Ask",
      suffix: undefined,
      domain: "AI",
    });
    expect(cardKicker(chatCard("general"), chatData)).toEqual({ label: "From Ask", suffix: undefined, domain: null });
  });

  it("reads the kind in the source's domain colour for a source card", () => {
    expect(cardKicker(cardRow({}), reviewData([]))).toEqual({ label: undefined, suffix: "Concept", domain: "AI" });
  });
});

describe("chatItemLine", () => {
  it("names a chat item's card by its item, to open it", () => {
    const data = reviewData([], { sources: [sourceRow({ id: "s1", kind: "chat", title: "JWT vs session tokens" })] });
    expect(chatItemLine(cardRow({}), data)).toEqual({ sourceId: "s1", title: "JWT vs session tokens", kind: "Chat" });
  });

  it("is null for any other source's card, and for a chat card from before chat items", () => {
    expect(chatItemLine(cardRow({}), reviewData([]))).toBeNull();
    expect(chatItemLine(cardRow({ sourceId: null, conversationId: "k1" }), reviewData([]))).toBeNull();
  });
});
