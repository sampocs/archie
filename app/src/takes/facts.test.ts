import { takeRow } from "@/review/testCards";

import { factsView, takeSourceIds } from "./facts";

const against = { side: "against", fact: "State funding fell.", source: "SHEEO", url: "https://example.org/a" };
const supports = { side: "for", fact: "Tuition rose 60 cents per dollar.", source: "NY Fed", url: "https://example.org/b" };

const withFacts = (facts: unknown, factsStatus: string | null) =>
  factsView(takeRow({ facts: typeof facts === "string" ? facts : JSON.stringify(facts), factsStatus }));

describe("factsView", () => {
  it("lists supporting facts first", () => {
    expect(withFacts([against, supports], "ready")).toEqual({ facts: [supports, against], note: null });
  });

  it("keeps the last facts up while they are checked again, or after a check gave up", () => {
    expect(withFacts([supports], "checking")).toEqual({ facts: [supports], note: "checking" });
    expect(withFacts([supports], "failed")).toEqual({ facts: [supports], note: "failed" });
  });

  it("says when a finished check found nothing, and leaves the section out when none ran", () => {
    expect(withFacts([], "ready")).toEqual({ facts: [], note: "none" });
    expect(withFacts([], null)).toBeNull();
  });

  it("drops anything that isn't a fact with a web page to open", () => {
    const odd = [supports, { ...supports, url: "tel:911" }, { ...supports, side: "maybe" }, "text", null];
    expect(withFacts(odd, "ready")?.facts).toEqual([supports]);
    expect(withFacts("not json", "ready")?.facts).toEqual([]);
  });
});

it("reads the ids of the items a take came from", () => {
  expect(takeSourceIds(takeRow({ sourceIds: '["s1", 3, "s2"]' }))).toEqual(["s1", "s2"]);
});
