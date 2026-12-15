import { cardSetOf } from "./cardSet";
import {
  cardRow,
  conversationRow,
  dayAt,
  reviewCard,
  reviewData,
  sourceRow,
  takeRow,
  topicPrimerRow,
  topicRow,
} from "./testCards";

describe("cardSetOf", () => {
  it("lists a source's live cards in session order, waiting ones included, with a chat about the source", () => {
    const current = reviewCard({ id: "b", sourceId: "s1", dueAt: dayAt(3) });
    const data = reviewData(
      [
        current,
        reviewCard({ id: "a", sourceId: "s1", dueAt: dayAt(-1) }),
        cardRow({ id: "foundation", sourceId: "s1", kind: "foundation" }),
        cardRow({ id: "deleted", sourceId: "s1", deletedAt: dayAt(-1) }),
        cardRow({ id: "other-source", sourceId: "s2" }),
        cardRow({ id: "take-card", sourceId: null, takeId: "k1" }),
      ],
      {
        // s1 is still in the inbox, so its cards aren't reviewable yet: they still belong to the set.
        sources: [
          sourceRow({ id: "s1", state: "inbox", title: "Derivatives, explained" }),
          sourceRow({ id: "s2", state: "consumed" }),
        ],
        takes: [takeRow({ id: "k1" })],
      },
    );

    expect(cardSetOf(current, data)).toEqual({
      title: "Derivatives, explained",
      cards: [data.cards[2], data.cards[1], data.cards[0]],
      chat: { kind: "about", about: { kind: "source", id: "s1", title: "Derivatives, explained" } },
    });
  });

  it("names an untitled source by its link", () => {
    const current = cardRow({ id: "a", sourceId: "s1" });
    const data = reviewData([current], {
      sources: [sourceRow({ id: "s1", title: null, url: "https://example.com/post" })],
    });

    const set = cardSetOf(current, data);
    expect(set?.title).toBe("https://example.com/post");
    expect(set?.chat).toEqual({
      kind: "about",
      about: { kind: "source", id: "s1", title: "https://example.com/post" },
    });
  });

  it("groups a take's cards under the take's title, with a chat about the take", () => {
    const current = cardRow({ id: "a", sourceId: null, takeId: "k1" });
    const data = reviewData(
      [current, cardRow({ id: "b", sourceId: null, takeId: "k1" }), cardRow({ id: "c", sourceId: null, takeId: "k2" })],
      { takes: [takeRow({ id: "k1", title: "Why basis trades work" }), takeRow({ id: "k2" })] },
    );

    expect(cardSetOf(current, data)).toEqual({
      title: "Why basis trades work",
      cards: [data.cards[0], data.cards[1]],
      chat: { kind: "about", about: { kind: "take", id: "k1", title: "Why basis trades work" } },
    });
  });

  it("names a topic primer's cards after its topic, with a chat about the primer", () => {
    const current = cardRow({ id: "a", sourceId: null, topicPrimerId: "p1", kind: "foundation" });
    const data = reviewData(
      [
        current,
        cardRow({ id: "b", sourceId: null, topicPrimerId: "p1", kind: "foundation" }),
        cardRow({ id: "c", sourceId: null, topicPrimerId: "p2", kind: "foundation" }),
      ],
      {
        topicPrimers: [topicPrimerRow({ id: "p1", topicId: "t1" }), topicPrimerRow({ id: "p2", topicId: "t1" })],
        topics: [topicRow({ id: "t1", name: "Derivatives" })],
      },
    );

    expect(cardSetOf(current, data)).toEqual({
      title: "Derivatives",
      cards: [data.cards[0], data.cards[1]],
      chat: { kind: "about", about: { kind: "topic_primer", id: "p1", title: "Derivatives" } },
    });
  });

  it("groups a chat's cards under the chat's title and reopens that chat", () => {
    const current = cardRow({ id: "a", sourceId: null, conversationId: "chat1" });
    const data = reviewData(
      [
        current,
        cardRow({ id: "b", sourceId: null, conversationId: "chat1" }),
        cardRow({ id: "c", sourceId: null, conversationId: "chat2" }),
      ],
      { conversations: [conversationRow({ id: "chat1", title: "Funding rates" })] },
    );

    expect(cardSetOf(current, data)).toEqual({
      title: "Funding rates",
      cards: [data.cards[0], data.cards[1]],
      chat: { kind: "conversation", id: "chat1" },
    });
  });

  it("names a chat's cards 'Chat' when the chat has no title or isn't on the phone", () => {
    const untitled = cardRow({ id: "a", sourceId: null, conversationId: "chat1" });
    const missing = cardRow({ id: "b", sourceId: null, conversationId: "gone" });
    const data = reviewData([untitled, missing], { conversations: [conversationRow({ id: "chat1", title: "" })] });

    expect(cardSetOf(untitled, data)?.title).toBe("Chat");
    expect(cardSetOf(missing, data)).toEqual({ title: "Chat", cards: [missing], chat: { kind: "conversation", id: "gone" } });
  });

  it("has no set for an unknown origin or an item the phone doesn't have", () => {
    const unknown = cardRow({ id: "a", sourceId: null });
    const noSource = cardRow({ id: "b", sourceId: "missing" });
    const noTake = cardRow({ id: "c", sourceId: null, takeId: "missing" });
    const noTopic = cardRow({ id: "d", sourceId: null, topicPrimerId: "p1", kind: "foundation" });
    const deletedSource = cardRow({ id: "e", sourceId: "s-gone" });
    const data = reviewData([unknown, noSource, noTake, noTopic, deletedSource], {
      sources: [sourceRow({ id: "s-gone", deletedAt: "2026-01-01T00:00:00Z" })],
      topicPrimers: [topicPrimerRow({ id: "p1", topicId: "missing" })],
    });

    expect(cardSetOf(unknown, data)).toBeNull();
    expect(cardSetOf(noSource, data)).toBeNull();
    expect(cardSetOf(noTake, data)).toBeNull();
    expect(cardSetOf(noTopic, data)).toBeNull();
    expect(cardSetOf(deletedSource, data)).toBeNull();
  });
});
