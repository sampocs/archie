import { cardsReadiness, savedItem } from "./cardsReady";

const source = (id: string, processing: string, mergedIntoId: string | null = null) => ({
  id,
  processing,
  mergedIntoId,
  deletedAt: null as string | null,
});

describe("savedItem", () => {
  it("follows a repeat save to the item it was merged into", () => {
    const sources = [source("old", "ready"), source("new", "pending", "old")];
    expect(savedItem(sources, "new")?.id).toBe("old");
  });

  it("is null until the pull brings the item, or the one it was merged into", () => {
    expect(savedItem([], "new")).toBeNull();
    expect(savedItem([source("new", "pending", "old")], "new")).toBeNull();
  });
});

describe("cardsReadiness", () => {
  it.each([
    [null, "reading"],
    [source("a", "pending"), "reading"],
    [source("a", "processing"), "reading"],
    [source("a", "ready"), "ready"],
    [source("a", "failed"), "unreadable"],
    [source("a", "unsupported"), "unreadable"],
    [{ ...source("a", "ready"), deletedAt: "2026-12-29T00:00:00Z" }, "unreadable"],
  ])("%j is %s", (item, expected) => {
    expect(cardsReadiness(item)).toBe(expected);
  });
});
