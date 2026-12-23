import { dueLoadOf } from "./balance";
import { applyGrade, knewItState } from "./schedule";
import { cardRow, dayAt, NOW, reviewCard } from "./testCards";
import { fsrsFieldsOf, type FsrsFields } from "./types";

const fields = (overrides: Parameters<typeof reviewCard>[0]): FsrsFields => fsrsFieldsOf(reviewCard(overrides));
const concept = (state: FsrsFields) => ({ ...state, kind: "concept" });

describe("applyGrade", () => {
  it("schedules a new card graded got_it into review", () => {
    const after = applyGrade(concept(fsrsFieldsOf(cardRow({}))), "got_it", NOW, true, new Map());

    expect(after.fsrsState).toBe("review");
    expect(Date.parse(after.dueAt!)).toBeGreaterThan(NOW.getTime());
    expect(after.reps).toBe(1);
    expect(after.lastReviewAt).toBe(NOW.toISOString());
  });

  it("counts a lapse on a missed review card and brings it sooner than got_it would", () => {
    const due = fields({ dueAt: dayAt(-1) });

    const missed = applyGrade(concept(due), "missed", NOW, true, new Map());
    const gotIt = applyGrade(concept(due), "got_it", NOW, true, new Map());

    expect(missed.lapses).toBe(due.lapses + 1);
    expect(Date.parse(missed.dueAt!)).toBeLessThan(Date.parse(gotIt.dueAt!));
  });

  it("leaves a card that wasn't due unchanged on got_it", () => {
    const notDue = fields({ dueAt: dayAt(5) });

    expect(applyGrade(concept(notDue), "got_it", NOW, false, new Map())).toEqual(notDue);
  });

  it("never moves a card that wasn't due later on partly", () => {
    const notDue = fields({
      dueAt: dayAt(30),
      stability: 60,
      lastReviewAt: dayAt(-30),
    });

    const after = applyGrade(concept(notDue), "partly", NOW, false, new Map());

    expect(Date.parse(after.dueAt!)).toBeLessThanOrEqual(Date.parse(notDue.dueAt!));
    expect(after.reps).toBe(notDue.reps + 1);
    expect(after.lastReviewAt).toBe(NOW.toISOString());
  });

  it("clamps exactly where FSRS alone would push a not-due card later", () => {
    const notDue = fields({
      dueAt: dayAt(1),
      stability: 60,
      lastReviewAt: dayAt(-30),
    });

    const unclamped = applyGrade(concept(notDue), "partly", NOW, true, new Map());
    const clamped = applyGrade(concept(notDue), "partly", NOW, false, new Map());

    expect(Date.parse(unclamped.dueAt!)).toBeGreaterThan(Date.parse(notDue.dueAt!));
    expect(clamped).toEqual({ ...unclamped, dueAt: notDue.dueAt });
  });

  it("brings a card that wasn't due sooner on missed", () => {
    const notDue = fields({
      dueAt: dayAt(30),
      stability: 60,
      lastReviewAt: dayAt(-30),
    });

    const after = applyGrade(concept(notDue), "missed", NOW, false, new Map());

    expect(Date.parse(after.dueAt!)).toBeLessThan(Date.parse(notDue.dueAt!));
    expect(after.lapses).toBe(notDue.lapses + 1);
  });
});

describe("counting by local day", () => {
  it.each([
    ["the next morning", dayAt(1, 8)],
    ["the next evening", dayAt(1, 21)],
  ])("a card done at 9 PM grows by the same day apart when reviewed %s", (_name, reviewedAt) => {
    const lastNight = fields({ dueAt: dayAt(1, 21), lastReviewAt: dayAt(0, 21), stability: 1 });
    const noonToNoon = fields({ dueAt: dayAt(1), lastReviewAt: dayAt(0), stability: 1 });

    const after = applyGrade(concept(lastNight), "got_it", new Date(reviewedAt), true, new Map());
    const expected = applyGrade(concept(noonToNoon), "got_it", new Date(dayAt(1)), true, new Map());

    expect(after.stability).toBe(expected.stability);
    expect(after.stability).toBeGreaterThan(1);
  });

  it("never brings a card back the same day, even when the clocks go back", () => {
    // Nov 1 2026 is 25 hours long here, so 24 hours after 12:10 AM is still Nov 1.
    const justAfterMidnight = new Date(2026, 10, 1, 0, 10);
    const missed = applyGrade(concept(fields({ dueAt: dayAt(-6) })), "missed", justAfterMidnight, true, new Map());

    expect(new Date(missed.dueAt!).getDate()).toBeGreaterThan(1);
  });
});

describe("knewItState", () => {
  const stateBefore = fields({ dueAt: dayAt(-2) });
  const reviewedAt = NOW.toISOString();

  it("redoes a due review as got_it from the state it started from", () => {
    const knew = knewItState("concept", { stateBefore, reviewedAt, wasDue: true }, new Map());

    expect(knew).toEqual(applyGrade(concept(stateBefore), "got_it", NOW, true, new Map()));
    expect(knew).not.toEqual(applyGrade(concept(stateBefore), "missed", NOW, true, new Map()));
  });

  it("restores the starting state when the replaced review wasn't due", () => {
    const notDue = fields({ dueAt: dayAt(4) });

    expect(knewItState("concept", { stateBefore: notDue, reviewedAt, wasDue: false }, new Map())).toEqual(notDue);
  });
});

describe("load balancing", () => {
  const dayOf = (iso: string) => Math.round((Date.parse(iso) - NOW.getTime()) / 86_400_000);

  it("spreads ten new cards marked got_it one after another instead of stacking them on one day", () => {
    const dueAts: string[] = [];
    for (let index = 0; index < 10; index++) {
      const load = dueLoadOf(dueAts);
      dueAts.push(applyGrade(concept(fsrsFieldsOf(cardRow({}))), "got_it", NOW, true, load).dueAt!);
    }

    const perDay = [...dueLoadOf(dueAts).values()];
    expect(perDay.length).toBeGreaterThan(1);
    expect(Math.max(...perDay)).toBeLessThanOrEqual(5);
  });

  it("moves a due review onto an empty day inside the fuzz window, keeping the time of day", () => {
    const due = fields({ dueAt: dayAt(-1), lastReviewAt: dayAt(-11) });
    const fsrsDay = dayOf(applyGrade(concept(due), "got_it", NOW, true, new Map()).dueAt!);
    const crowded = [fsrsDay - 1, fsrsDay, fsrsDay + 1].flatMap((day) => [dayAt(day), dayAt(day)]);

    const after = applyGrade(concept(due), "got_it", NOW, true, dueLoadOf(crowded));

    expect(Math.abs(dayOf(after.dueAt!) - fsrsDay)).toBe(2);
    expect(Date.parse(after.dueAt!) % 86_400_000).toBe(NOW.getTime() % 86_400_000);
  });

  it("leaves a missed result where FSRS puts it, however crowded", () => {
    const due = fields({
      dueAt: dayAt(-1),
      stability: 60,
      lastReviewAt: dayAt(-31),
    });
    const plain = applyGrade(concept(due), "missed", NOW, true, new Map());
    const plainDay = dayOf(plain.dueAt!);
    // Long enough out that balancing would otherwise apply.
    expect(plainDay).toBeGreaterThanOrEqual(3);
    const crowded = [dayAt(plainDay), dayAt(plainDay), dayAt(plainDay)];

    expect(applyGrade(concept(due), "missed", NOW, true, dueLoadOf(crowded))).toEqual(plain);
  });

  it("still never moves a not-due card later when balancing would", () => {
    const notDue = fields({
      dueAt: dayAt(1),
      stability: 60,
      lastReviewAt: dayAt(-30),
    });
    const fsrsDay = dayOf(applyGrade(concept(notDue), "partly", NOW, true, new Map()).dueAt!);
    expect(fsrsDay).toBeGreaterThanOrEqual(3);
    // The FSRS day and the days just before it are crowded; only later days are free.
    const crowded = [-3, -2, -1, 0].flatMap((offset) => [1, 2, 3].map(() => dayAt(fsrsDay + offset)));

    const balancedLater = applyGrade(concept(notDue), "partly", NOW, true, dueLoadOf(crowded));
    const clamped = applyGrade(concept(notDue), "partly", NOW, false, dueLoadOf(crowded));

    expect(dayOf(balancedLater.dueAt!)).toBeGreaterThan(fsrsDay);
    expect(clamped.dueAt).toBe(notDue.dueAt);
  });
});
