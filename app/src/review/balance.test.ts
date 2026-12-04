import { balancedDays, dueLoadOf } from "./balance";
import { dayAt, NOW } from "./testCards";

// Interval 10 with 10 elapsed days has the fuzz window 8..12 days out.
const balance = (load: Map<string, number>, interval = 10, elapsedDays = 10) =>
  balancedDays({ interval, elapsedDays, now: NOW, load });

describe("dueLoadOf", () => {
  it("counts by local day, splitting either side of local midnight", () => {
    const load = dueLoadOf([dayAt(3, 23, 59), dayAt(4, 0, 1), dayAt(4, 9), dayAt(4, 22)]);

    expect([...load.entries()]).toEqual([
      ["2026-11-08", 1],
      ["2026-11-09", 3],
    ]);
  });
});

describe("balancedDays", () => {
  it("keeps FSRS's interval when nothing is due", () => {
    expect(balance(new Map())).toBe(10);
  });

  it("moves to the emptiest day in the window", () => {
    const load = dueLoadOf([dayAt(10), dayAt(10), dayAt(9), dayAt(11), dayAt(8), dayAt(12), dayAt(12)]);

    // 8, 9 and 11 hold one card each, 10 and 12 hold two: of the singles, 9 and 11 are closest, and 9 is earlier.
    expect(balance(load)).toBe(9);
  });

  it("prefers a day with nothing over a lighter-but-busy window", () => {
    const busy = [8, 9, 10, 11].flatMap((day) => [dayAt(day), dayAt(day)]);

    expect(balance(dueLoadOf(busy))).toBe(12);
  });

  it("ties go to the day closest to FSRS's interval, then the earlier one", () => {
    // 9 and 11 are both one away and empty; the rest are busy.
    const busy = [8, 10, 12].map((day) => dayAt(day));
    expect(balance(dueLoadOf(busy))).toBe(9);
  });

  it("never picks a day outside the fuzz window, however empty", () => {
    const window = [8, 9, 10, 11, 12].flatMap((day) => [dayAt(day), dayAt(day), dayAt(day)]);

    expect(balance(dueLoadOf(window))).toBe(10);
  });

  it("does not pick a day before the card could be reviewed again", () => {
    // elapsed 9 with interval 10: the window starts at 10 rather than 8.
    const load = dueLoadOf([dayAt(10), dayAt(10), dayAt(11), dayAt(11), dayAt(12), dayAt(12)]);
    const days = balancedDays({ interval: 10, elapsedDays: 9, now: NOW, load });

    expect(days).toBe(10);
  });

  it("leaves intervals under 2.5 days alone, even on a busy day", () => {
    const load = dueLoadOf([dayAt(2), dayAt(2), dayAt(2)]);

    expect(balance(load, 2, 0)).toBe(2);
    expect(balance(load, 1, 0)).toBe(1);
  });

  it("balances a 3-day interval within its narrow window", () => {
    const load = dueLoadOf([dayAt(3), dayAt(3)]);
    const days = balance(load, 3, 0);

    expect(days).toBe(2);
  });

  it("counts a day by local date, so a late-evening due date loads that day", () => {
    // Day 10's cards are due at 23:30 local; a card placed at noon now still lands on that same local day's count.
    const load = dueLoadOf([dayAt(10, 23, 30), dayAt(10, 23, 45)]);

    // Day 10 is busy and 8, 9, 11, 12 are empty; 9 and 11 tie on distance, and the earlier wins.
    expect(balance(load)).toBe(9);
  });
});
