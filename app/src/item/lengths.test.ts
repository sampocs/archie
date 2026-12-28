import { lengthLine } from "./lengths";

const words = (count: number): string => Array(count).fill("word").join(" ");
const summary = {
  gist: words(100),
  key_ideas: [{ idea: words(100), timestamp: null }],
  numbers: [{ fact: words(100), timestamp: null }],
};

describe("lengthLine", () => {
  it("gives an article's reading time beside the whole summary's", () => {
    expect(lengthLine({ kind: "article", wordCount: 3703, durationSeconds: null }, summary)).toBe(
      "Article 17 min · Summary 2 min",
    );
  });

  it("gives an episode or video its running time, not the time to read its transcript", () => {
    const episode = { kind: "podcast", wordCount: 24792, durationSeconds: 10182 };
    expect(lengthLine(episode, null)).toBe("Episode 2 hr 50 min");
    expect(lengthLine({ kind: "youtube", wordCount: 900, durationSeconds: 3600 }, null)).toBe("Video 1 hr");
    expect(lengthLine({ kind: "x", wordCount: 8, durationSeconds: 0 }, null)).toBe("Post 1 min");
  });

  it("leaves out what isn't known yet", () => {
    expect(lengthLine({ kind: "article", wordCount: null, durationSeconds: null }, summary)).toBe("Summary 2 min");
    expect(lengthLine({ kind: "podcast", wordCount: 24792, durationSeconds: null }, summary)).toBe("Summary 2 min");
    expect(lengthLine({ kind: "article", wordCount: 0, durationSeconds: null }, null)).toBeNull();
  });
});
