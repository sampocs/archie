import { isTargetKind } from "./types";

it("knows card_removal as a target kind, and still reads an unknown kind as unknown", () => {
  expect(isTargetKind("card_removal")).toBe(true);
  expect(isTargetKind("card_merge")).toBe(false);
});
