import { captureFromMessage, nextPageToRead, PAGE_UNREADABLE_ERROR } from "./pageReads";

const failed = (id: string, overrides = {}) => ({
  id,
  url: `https://example.com/${id}`,
  kind: "article",
  processing: "failed",
  processingError: PAGE_UNREADABLE_ERROR,
  deletedAt: null,
  ...overrides,
});

describe("nextPageToRead", () => {
  it("takes the first page the server couldn't read that hasn't been tried", () => {
    const sources = [
      failed("other-failure", { processingError: "Processing failed. Tap Retry." }),
      failed("episode", { kind: "podcast" }),
      failed("retrying", { processing: "processing" }),
      failed("deleted", { deletedAt: "2026-12-27T00:00:00Z" }),
      failed("tried"),
      failed("next"),
      failed("later"),
    ];

    expect(nextPageToRead(sources, new Set(["tried"]))?.id).toBe("next");
    expect(nextPageToRead(sources, new Set(["tried", "next", "later"]))).toBeNull();
  });
});

describe("captureFromMessage", () => {
  const text = Array.from({ length: 60 }, (_, index) => `word${index}`).join(" ");
  const message = (overrides = {}) => JSON.stringify({ path: "/story", title: " A story ", text, ...overrides });

  it("returns the page's title and text", () => {
    expect(captureFromMessage(message())).toEqual({ title: "A story", text });
    expect(captureFromMessage(message({ title: "" }))).toEqual({ title: null, text });
  });

  it.each([
    ["a browser check", { title: "Just a moment..." }],
    ["a sign-in page", { path: "/m/signin" }],
    ["too few words", { text: "Subscribe to keep reading." }],
    ["text of the wrong type", { text: 5 }],
  ])("refuses %s", (_, overrides) => {
    expect(captureFromMessage(message(overrides))).toBeNull();
  });

  it("refuses a message that isn't JSON (the page can post its own)", () => {
    expect(captureFromMessage("hello")).toBeNull();
  });

  it("cuts a title and text the server would reject for length", () => {
    const capture = captureFromMessage(message({ title: "t".repeat(600), text: "word ".repeat(100_000) }));

    expect(capture?.title).toHaveLength(500);
    expect(capture?.text).toHaveLength(400_000);
  });
});
