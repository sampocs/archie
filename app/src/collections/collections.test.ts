import {
  byName,
  defaultCollectionId,
  formatDuration,
  groupCollections,
  isVideo,
  mosaicColumns,
  postByline,
  postSourceLabel,
  savedCountLabel,
  savedDate,
  searchPosts,
  thumbnailImages,
  type CollectionItemRow,
  type CollectionRow,
  type CollectionWithItems,
} from "./collections";

const collectionRow = (overrides: Partial<CollectionRow>): CollectionRow => ({
  id: "c1",
  name: "Bears hype",
  position: 0,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  deletedAt: null,
  ...overrides,
});

const itemRow = (overrides: Partial<CollectionItemRow>): CollectionItemRow => ({
  id: "i1",
  collectionId: "c1",
  url: "https://example.com/a",
  kind: "link",
  title: null,
  author: null,
  imageUrl: null,
  durationSeconds: null,
  note: null,
  metadataStatus: "ready",
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  deletedAt: null,
  ...overrides,
});

const withItems = (items: CollectionItemRow[]): CollectionWithItems => ({ ...collectionRow({}), items });

describe("groupCollections", () => {
  it("lists live collections in tile order, each with its live posts newest first", () => {
    const collections = [
      collectionRow({ id: "late", position: 1, createdAt: "2026-11-01T00:00:00Z" }),
      collectionRow({ id: "tie-newer", position: 0, createdAt: "2026-11-03T00:00:00Z" }),
      collectionRow({ id: "tie-older", position: 0, createdAt: "2026-11-02T00:00:00Z" }),
      collectionRow({ id: "gone", position: 0.5, deletedAt: "2026-11-04T00:00:00Z" }),
    ];
    const items = [
      itemRow({ id: "old", collectionId: "late", createdAt: "2026-11-01T00:00:00Z" }),
      itemRow({ id: "new", collectionId: "late", createdAt: "2026-11-04T00:00:00Z" }),
      itemRow({ id: "removed", collectionId: "late", deletedAt: "2026-11-05T00:00:00Z" }),
      itemRow({ id: "in-deleted", collectionId: "gone" }),
      itemRow({ id: "orphan", collectionId: "missing" }),
    ];

    const grouped = groupCollections(collections, items);

    expect(grouped.map((collection) => collection.id)).toEqual(["tie-older", "tie-newer", "late"]);
    expect(grouped.map((collection) => collection.items.map((item) => item.id))).toEqual([[], [], ["new", "old"]]);
  });
});

it("byName sorts collections alphabetically, whatever their case", () => {
  const named = ["Tools", "bears", "AI Frontend", "Cubs", "Bears 10", "Bears 2"].map((name) => ({
    ...collectionRow({ id: name, name }),
    items: [],
  }));

  expect(byName(named).map(({ name }) => name)).toEqual(["AI Frontend", "bears", "Bears 2", "Bears 10", "Cubs", "Tools"]);
});

describe("searchPosts", () => {
  const collections: CollectionWithItems[] = [
    {
      ...collectionRow({ id: "bears", name: "Bears videos" }),
      items: [
        itemRow({ id: "caption", title: "Every blitz pickup", createdAt: "2026-11-01T00:00:00Z" }),
        itemRow({ id: "bare", createdAt: "2026-11-02T00:00:00Z" }),
      ],
    },
    {
      ...collectionRow({ id: "funny", name: "Funny" }),
      items: [
        itemRow({ id: "note", note: "the zero BLITZ one", createdAt: "2026-11-03T00:00:00Z" }),
        itemRow({ id: "author", author: "@oldtape", url: "https://x.com/a/1", createdAt: "2026-10-01T00:00:00Z" }),
      ],
    },
  ];
  const found = (query: string): string[] => searchPosts(collections, query).map(({ item }) => item.id);

  it("finds posts across collections in any case, newest first, and says where each is", () => {
    expect(searchPosts(collections, "blitz").map(({ item, collectionName }) => [item.id, collectionName])).toEqual([
      ["note", "Funny"],
      ["caption", "Bears videos"],
    ]);
  });

  it("matches author, link and collection name, and needs every word", () => {
    expect(found("oldtape")).toEqual(["author"]);
    expect(found("x.com")).toEqual(["author"]);
    expect(found("bears")).toEqual(["bare", "caption"]);
    expect(found("bears blitz")).toEqual(["caption"]);
    expect(found("bears oldtape")).toEqual([]);
  });
});

describe("thumbnailImages", () => {
  it("takes the four newest pictures, passing over posts without one and pictures that failed", () => {
    const items = [null, "b", "c", "d", "e", "f"].map((imageUrl, index) => itemRow({ id: String(index), imageUrl }));

    expect(thumbnailImages(withItems(items), [])).toEqual(["b", "c", "d", "e"]);
    expect(thumbnailImages(withItems(items), ["c"])).toEqual(["b", "d", "e", "f"]);
  });
});

describe("mosaicColumns", () => {
  it.each([
    [[], []],
    [["a"], [["a"]]],
    [["a", "b"], [["a"], ["b"]]],
    [["a", "b", "c"], [["a"], ["b", "c"]]],
    [["a", "b", "c", "d"], [["a", "c"], ["b", "d"]]],
  ])("fills the square with %j", (images, columns) => {
    expect(mosaicColumns(images)).toEqual(columns);
  });
});

describe("post labels", () => {
  it.each([
    [{ kind: "x", url: "https://x.com/a/status/1", durationSeconds: 48 }, "X video"],
    [{ kind: "x", url: "https://x.com/a/status/1", durationSeconds: null }, "X post"],
    [{ kind: "youtube", url: "https://youtu.be/a", durationSeconds: null }, "YouTube"],
    [{ kind: "link", url: "https://www.theathletic.com/a", durationSeconds: null }, "theathletic.com"],
    [{ kind: "link", url: "not a url", durationSeconds: null }, "not a url"],
  ])("postSourceLabel(%o) is %p", (item, label) => {
    expect(postSourceLabel(item)).toBe(label);
  });

  it("postByline joins the author and source, or shows just the source", () => {
    expect(
      postByline({ author: "@BearsFilmRoom", kind: "x", url: "https://x.com/a/status/1", durationSeconds: 48 }),
    ).toBe("@BearsFilmRoom · X video");
    expect(postByline({ author: null, kind: "link", url: "https://example.com/a", durationSeconds: null })).toBe(
      "example.com",
    );
  });

  it.each([
    [{ kind: "youtube", durationSeconds: null }, true],
    [{ kind: "link", durationSeconds: 30 }, true],
    [{ kind: "x", durationSeconds: null }, false],
  ])("isVideo(%o) is %p", (item, video) => {
    expect(isVideo(item)).toBe(video);
  });

  it.each([
    [48, "0:48"],
    [192, "3:12"],
    [3725, "1:02:05"],
  ])("formatDuration(%p) is %p", (seconds, label) => {
    expect(formatDuration(seconds)).toBe(label);
  });

  it("counts and dates", () => {
    expect(savedCountLabel(14)).toBe("14 saved");
    expect(savedDate(new Date(2026, 10, 3, 12).toISOString())).toBe("Nov 3");
  });
});

describe("defaultCollectionId", () => {
  it("prefers the last used collection, then the newest, then none", () => {
    const collections = [{ id: "a" }, { id: "b" }];

    expect(defaultCollectionId(collections, "a")).toBe("a");
    expect(defaultCollectionId(collections, "gone")).toBe("b");
    expect(defaultCollectionId(collections, null)).toBe("b");
    expect(defaultCollectionId([], "a")).toBeNull();
  });
});
