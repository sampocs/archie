import { domainChips } from "./domainStats";
import type { LibraryData, LibrarySource, TopicPrimerRow, TopicRow } from "./join";
import { topicPrimerRow } from "./testRows";

const topic = (overrides: Partial<TopicRow>): TopicRow => ({
  id: "t1",
  domain: "Macro",
  name: "Rates",
  origin: "starter",
  removedAt: null,
  mergedIntoId: null,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  primerRequestedAt: null,
  ...overrides,
});

const source = (overrides: Record<string, unknown>) => ({ state: "inbox", domain: "Macro", topicId: null, ...overrides }) as unknown as LibrarySource;

const data = (sources: LibrarySource[], topics: TopicRow[], topicPrimers: TopicPrimerRow[] = []): LibraryData => ({
  sources,
  confirmations: [],
  pendingSenders: [],
  topics,
  topicPrimers,
});

describe("domainChips", () => {
  it("shows a user topic with no items as an own chip, only in its domain", () => {
    const library = data([], [topic({ id: "u", domain: "AI", name: "Agents", origin: "user" })]);
    expect(domainChips(library, "AI")).toEqual([expect.objectContaining({ count: 0, own: true })]);
    expect(domainChips(library, "Macro")).toEqual([]);
  });

  it("leaves out removed and merged topics, and starter topics without items", () => {
    const chips = domainChips(
      data(
        [source({ topicId: "a" }), source({ topicId: "b" })],
        [
          topic({ id: "a", removedAt: "2026-11-02T00:00:00Z" }),
          topic({ id: "b", mergedIntoId: "c" }),
          topic({ id: "d", name: "Empty starter" }),
        ],
      ),
      "Macro",
    );
    expect(chips).toEqual([]);
  });

  it("lists topics with items by count, then the user's own empty ones", () => {
    const chips = domainChips(
      data(
        [source({ topicId: "a" }), source({ topicId: "b" }), source({ topicId: "b" })],
        [topic({ id: "a", name: "A" }), topic({ id: "b", name: "B" }), topic({ id: "c", name: "C", origin: "user" })],
      ),
      "Macro",
    );
    expect(chips.map((chip) => [chip.topic.name, chip.count, chip.own])).toEqual([
      ["B", 2, false],
      ["A", 1, false],
      ["C", 0, true],
    ]);
  });

  it("marks a topic whose current primer is unopened, and only that one", () => {
    const chips = domainChips(
      data(
        ["unread", "opened", "old", "none"].map((topicId) => source({ topicId })),
        [
          topic({ id: "unread", name: "Unread" }),
          topic({ id: "opened", name: "Opened" }),
          topic({ id: "old", name: "Old" }),
          topic({ id: "none", name: "None" }),
          topic({ id: "own", name: "Own", origin: "user" }),
        ],
        [
          topicPrimerRow({ id: "p1", topicId: "unread" }),
          topicPrimerRow({ id: "p2", topicId: "opened", openedAt: "2026-11-03T00:00:00Z" }),
          topicPrimerRow({ id: "p3", topicId: "old", isCurrent: 0 }),
          topicPrimerRow({ id: "p4", topicId: "own" }),
        ],
      ),
      "Macro",
    );
    expect(Object.fromEntries(chips.map((chip) => [chip.topic.name, chip.unreadPrimer]))).toEqual({
      Unread: true,
      Opened: false,
      Old: false,
      None: false,
      Own: true,
    });
  });
});
