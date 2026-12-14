import { isTargetKind, viewOfWire } from "./types";

it("knows card_removal as a target kind, and still reads an unknown kind as unknown", () => {
  expect(isTargetKind("card_removal")).toBe(true);
  expect(isTargetKind("card_merge")).toBe(false);
});

it("reads a streamed proposal of an unknown kind as null", () => {
  const wire = {
    id: "p1",
    target_kind: "card_merge",
    target_id: "t1",
    title: "T",
    description: "D",
    base_version: 1,
    before: null,
    after: null,
    status: "pending",
  };
  expect(
    viewOfWire(wire as unknown as Parameters<typeof viewOfWire>[0]),
  ).toBeNull();
});
