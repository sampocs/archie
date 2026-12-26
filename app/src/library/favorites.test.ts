import { favoriteMeta, starredSources } from "./favorites";
import { sourceRow } from "./testRows";

const star = (day: number) => new Date(2026, 10, day, 12).toISOString();

describe("starredSources", () => {
  it("lists only starred sources by when they were starred, not when they were added", () => {
    const sources = [
      sourceRow({ id: "a", favoritedAt: star(1), createdAt: "2026-11-09T00:00:00Z" }),
      sourceRow({ id: "b", favoritedAt: star(3), createdAt: "2026-11-01T00:00:00Z" }),
      sourceRow({ id: "plain", favoritedAt: null }),
      sourceRow({ id: "c", favoritedAt: star(2) }),
    ];

    expect(starredSources(sources).map((source) => source.id)).toEqual(["b", "c", "a"]);
  });
});

describe("favoriteMeta", () => {
  it("reads kind and star date", () => {
    expect(favoriteMeta({ kind: "x", favoritedAt: new Date(2026, 10, 3, 12).toISOString() })).toBe("X post · starred Nov 3");
  });
});
