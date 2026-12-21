import { sourceRow } from "@/library/testRows";

import { makeCardsAction } from "./cardsMenu";

const ready = { processing: "ready", cardsOff: 0, state: "consumed" };

describe("makeCardsAction", () => {
  it("is hidden until the source is ready", () => {
    expect(makeCardsAction(sourceRow({ ...ready, processing: "processing", cardsOff: 1 }), 0, "chat")).toBeNull();
  });

  it("is hidden when the source has cards and they are on", () => {
    expect(makeCardsAction(sourceRow(ready), 3, "chat")).toBeNull();
  });

  it("opens the chat for a done item with none, or whose cards are off even with leftover cards", () => {
    expect(makeCardsAction(sourceRow(ready), 0, "chat")).toEqual({ kind: "chat", subtitle: "Opens a chat to pick them" });
    expect(makeCardsAction(sourceRow({ ...ready, cardsOff: 1 }), 2, "chat")?.kind).toBe("chat");
  });

  it("says the cards will wait on Today when the chat can't open now", () => {
    expect(makeCardsAction(sourceRow(ready), 0, "later")).toEqual({
      kind: "chat",
      subtitle: "Offline · they'll wait on Today",
    });
  });

  it("marks an inbox or briefed item done before its chat", () => {
    for (const state of ["inbox", "briefed"]) {
      expect(makeCardsAction(sourceRow({ ...ready, state }), 0, "chat")).toEqual({
        kind: "go_deeper",
        subtitle: "Marks it done and opens a chat to pick them",
      });
    }
  });

  it("only turns cards back on for a queued item: they're offered when it's marked done", () => {
    expect(makeCardsAction(sourceRow({ ...ready, state: "queued" }), 0, "chat")).toBeNull();
    expect(makeCardsAction(sourceRow({ ...ready, state: "queued", cardsOff: 1 }), 0, "chat")?.kind).toBe("cards_on");
  });

  it("without Ask, only turns cards back on", () => {
    expect(makeCardsAction(sourceRow(ready), 0, null)).toBeNull();
    expect(makeCardsAction(sourceRow({ ...ready, cardsOff: 1 }), 0, null)?.kind).toBe("cards_on");
  });

  it("is hidden on a reading book: the server only flips the flag there", () => {
    expect(makeCardsAction(sourceRow({ ...ready, kind: "book", state: "reading" }), 0, "chat")).toBeNull();
    expect(makeCardsAction(sourceRow({ ...ready, kind: "book", state: "reading", cardsOff: 1 }), 0, "chat")).toBeNull();
  });

  it("turns cards on for a finished book with none, which the server writes again", () => {
    expect(makeCardsAction(sourceRow({ ...ready, kind: "book" }), 0, "chat")?.kind).toBe("cards_on");
  });

  it("never goes deeper on a note: hidden while its cards are on, even in the inbox with none", () => {
    expect(makeCardsAction(sourceRow({ ...ready, kind: "note", state: "inbox" }), 0, "chat")).toBeNull();
  });

  it("turns cards back on for a note whose cards are off", () => {
    for (const state of ["inbox", "consumed"]) {
      expect(makeCardsAction(sourceRow({ ...ready, kind: "note", state, cardsOff: 1 }), 0, "chat")).toEqual({
        kind: "cards_on",
        subtitle: "Writes cards for this again",
      });
    }
  });

  it("never offers it on a chat item, whose cards come only from Save in its chat", () => {
    expect(makeCardsAction(sourceRow({ ...ready, kind: "chat", state: "inbox" }), 0, "chat")).toBeNull();
    expect(makeCardsAction(sourceRow({ ...ready, kind: "chat", state: "inbox", cardsOff: 1 }), 0, "chat")).toBeNull();
  });
});
