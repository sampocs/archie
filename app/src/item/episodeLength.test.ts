import { episodeLength } from "./episodeLength";

describe("episodeLength", () => {
  it.each([
    [45 * 60, "45 min"],
    [70 * 60, "1 hr 10 min"],
    [3600, "1 hr"],
    // Rounds up into the hour rather than reading "60 min".
    [59 * 60 + 40, "1 hr"],
    [20, "1 min"],
  ])("%i seconds is %s", (seconds, label) => {
    expect(episodeLength(seconds)).toBe(label);
  });
});
