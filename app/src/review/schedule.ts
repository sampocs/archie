import { createEmptyCard, fsrs, generatorParameters, Rating, State, type Card as FsrsCard } from "ts-fsrs";

import { balancedDays, type DueLoad } from "./balance";
import { addDays, DAY_MS, daysFrom } from "./days";
import type { FsrsFields, FsrsStateName, ReviewGrade } from "./types";

// Long-term only: a session shows each card once, so same-day learning steps would never be honored, and there is no
// column for them. FSRS's own fuzz is off: instead, a review result more than a couple of days out is moved within
// the fuzz window onto the day with the fewest cards due (see balance.ts), so it is deterministic for a given load.
// A missed grade is never balanced: long-term FSRS still returns the review state for it, so the grade is what says so.
const scheduler = fsrs(generatorParameters({ enable_short_term: false, enable_fuzz: false }));

const RATING_BY_GRADE = { got_it: Rating.Good, partly: Rating.Hard, missed: Rating.Again } as const;
const STATE_BY_NAME: Record<FsrsStateName, State> = {
  new: State.New,
  learning: State.Learning,
  review: State.Review,
  relearning: State.Relearning,
};
const NAME_BY_STATE: Record<State, FsrsStateName> = {
  [State.New]: "new",
  [State.Learning]: "learning",
  [State.Review]: "review",
  [State.Relearning]: "relearning",
};

/**
 * The card's state after a grade. Extra practice (a card that wasn't due) can only bring a card sooner: got_it leaves
 * it as it was, and partly/missed never move it later than it already was. A got_it or partly result in `review`
 * state is spread onto the least-loaded day near FSRS's own; a missed one keeps FSRS's due date.
 */
export function applyGrade(
  card: FsrsFields & { kind: string },
  grade: ReviewGrade,
  now: Date,
  wasDue: boolean,
  load: DueLoad,
): FsrsFields {
  const before = pickFields(card);
  if (!wasDue && grade === "got_it") return before;

  const scheduled = fromFsrsCard(
    scheduler.next(toFsrsCard(before, now), toFsrsClock(now), RATING_BY_GRADE[grade]).card,
    now,
  );
  const elapsedDays = elapsedDaysSince(before.lastReviewAt, now);
  const after = grade === "missed" ? scheduled : balanced(scheduled, { elapsedDays, now, load });
  if (wasDue || before.dueAt === null || after.dueAt === null) return after;
  return Date.parse(after.dueAt) > Date.parse(before.dueAt) ? { ...after, dueAt: before.dueAt } : after;
}

/** "I actually knew it": redo the replaced review as a got_it from the state it started from. */
export function knewItState(
  kind: string,
  replaced: { stateBefore: FsrsFields; reviewedAt: string; wasDue: boolean },
  load: DueLoad,
): FsrsFields {
  return applyGrade({ ...replaced.stateBefore, kind }, "got_it", new Date(replaced.reviewedAt), replaced.wasDue, load);
}

/** Moves a review-state result's due day to the least-loaded one in its fuzz window; callers skip missed grades. */
function balanced(after: FsrsFields, context: { elapsedDays: number; now: Date; load: DueLoad }): FsrsFields {
  if (after.fsrsState !== "review" || after.dueAt === null) return after;

  const interval = daysFrom(context.now, new Date(after.dueAt));
  const days = balancedDays({ interval, ...context });
  return { ...after, dueAt: addDays(context.now, days).toISOString() };
}

function elapsedDaysSince(lastReviewAt: string | null, now: Date): number {
  return lastReviewAt ? Math.max(0, daysFrom(new Date(lastReviewAt), now)) : 0;
}

function pickFields(card: FsrsFields): FsrsFields {
  const { fsrsState, stability, difficulty, dueAt, lastReviewAt, reps, lapses } = card;
  return { fsrsState, stability, difficulty, dueAt, lastReviewAt, reps, lapses };
}

/**
 * FSRS counts the days between reviews by UTC date, which for an evening review is already tomorrow's: a card done at
 * 9 PM and again the next morning would count as 0 days apart and not get any stronger. So it gets the phone's local
 * date and time as if they were UTC, and `fromFsrsClock` turns the due date it returns back into a real instant.
 */
function toFsrsClock(date: Date): Date {
  return new Date(
    Date.UTC(
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
      date.getSeconds(),
      date.getMilliseconds(),
    ),
  );
}

function fromFsrsClock(date: Date): Date {
  return new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    date.getUTCHours(),
    date.getUTCMinutes(),
    date.getUTCSeconds(),
    date.getUTCMilliseconds(),
  );
}

function toFsrsCard(fields: FsrsFields, now: Date): FsrsCard {
  if (fields.fsrsState === "new" || fields.stability === null || fields.difficulty === null) {
    return { ...createEmptyCard(toFsrsClock(now)), reps: fields.reps, lapses: fields.lapses };
  }

  const due = toFsrsClock(fields.dueAt ? new Date(fields.dueAt) : now);
  const lastReview = fields.lastReviewAt ? toFsrsClock(new Date(fields.lastReviewAt)) : undefined;
  return {
    due,
    stability: fields.stability,
    difficulty: fields.difficulty,
    elapsed_days: elapsedDaysSince(fields.lastReviewAt, now),
    scheduled_days: lastReview ? Math.max(0, Math.round((due.getTime() - lastReview.getTime()) / DAY_MS)) : 0,
    learning_steps: 0,
    reps: fields.reps,
    lapses: fields.lapses,
    state: STATE_BY_NAME[fields.fsrsState],
    last_review: lastReview,
  };
}

function fromFsrsCard(card: FsrsCard, reviewedAt: Date): FsrsFields {
  return {
    fsrsState: NAME_BY_STATE[card.state],
    stability: card.stability,
    difficulty: card.difficulty,
    dueAt: fromFsrsClock(card.due).toISOString(),
    lastReviewAt: reviewedAt.toISOString(),
    reps: card.reps,
    lapses: card.lapses,
  };
}
