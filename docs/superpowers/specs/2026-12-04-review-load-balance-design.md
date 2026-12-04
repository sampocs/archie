# Review load balancing — design

## Problem

The scheduler runs FSRS with fuzz off, so cards with the same history and grade land on the same day and stay
together from then on. Catching up after a break (or a big "Keep going" session) leaves spikes that come back in lockstep:
40 new cards all marked got_it today are all due together in ~3 days, then again together ~10 days later. The daily cap
keeps each session small, but a spike still becomes a backlog that doesn't go away.

## Product behavior

When a grade sends a card more than a couple of days out, Archie can move its due day a little earlier or later, as far
as FSRS's usual fuzz allows, and picks the day that already has the fewest cards due. A burst of reviews spreads across
nearby days instead of piling onto one. Cards already bunched together aren't rescheduled in one pass; they spread out as
they get reviewed. Nothing changes in the UI.

## Design

**Placement (`app/src/review/balance.ts`, pure).**
- `DueLoad`: due cards per local calendar day (`Map<string, number>`, keyed `YYYY-MM-DD` in local time).
- `dueLoadOf(dueAts: readonly string[]): DueLoad`, which counts due dates by local day.
- `balancedDays({ interval, elapsedDays, now, load }): number`, the interval (whole days) to use. The window is ts-fsrs's
  `get_fuzz_range(interval, elapsedDays, maximum_interval)`. Intervals under 2.5 days are left alone, as fuzz leaves
  them. It picks the day with the fewest cards in `load`; ties go to the day closest to `interval`, then the earlier day.
  The card keeps its time of day (`now + days`).

**Scheduler (`schedule.ts`).** FSRS stays `enable_fuzz: false`, so FSRS's own interval is unchanged. `applyGrade` and
`knewItState` take a `load: DueLoad`. When the FSRS result is in `review` state, its due day is replaced by
`balancedDays(...)` (interval = whole days from `now` to the FSRS due date; elapsed = whole days since the last review,
as `toFsrsCard` computes it). Missed grades (never balanced) and short intervals are left alone. The extra-practice rule
runs after placement: a card that wasn't due never moves later than it already was.

**Load source.** `getOtherDueDates(db, cardId)` in `app/src/db/dueDates.ts` returns the `dueAt` of every card that is
not deleted, not `new`, not a quiz, has a due date, and isn't the card being graded. This skips the full
`isReviewable` check, which is close enough because reviewed cards are almost always reviewable. `useGrader` reads it
synchronously at each grade, just before building the review input, so each grade sees the ones saved before it.
`reviewInputFor` and `knewItInput` take the load and pass it through, so they stay pure.

**Server.** No change. The phone does the scheduling, and the server stores the state it's sent.

## Testing

- `balance.test.ts`: picks the emptier day; ties go to the FSRS interval, then earlier; leaves intervals under 2.5 days
  alone; never picks a day outside the fuzz window; keeps the time of day; groups by local day across midnight.
- `schedule.test.ts`: existing tests pass with an empty load. A new test shows ten new cards marked got_it one after
  another (each added to the load after it's placed) spread over more than one day, with no day holding more than half.
  The not-due clamp still holds when balancing would push a card later.
- `dueDates.test.ts` (test db): excludes deleted, new, quiz, undated cards and the graded card itself.

## Build plan

One chunk; no dependencies.

**Chunk 1: balance + wiring.** Depends on: none.
- Files: new `app/src/review/balance.ts` (+ test), new `app/src/db/dueDates.ts` (+ test), edit `schedule.ts`,
  `sessionFlow.ts`, `useGrader.ts`, plus the existing tests that call `applyGrade`/`knewItState`/`reviewInputFor`/
  `knewItInput` (pass `new Map()`).
- Interfaces: `DueLoad`, `dueLoadOf`, `balancedDays` (balance.ts); `getOtherDueDates(db, cardId): string[]`;
  `applyGrade(card, grade, now, wasDue, load)`, `knewItState(kind, replaced, load)`, `reviewInputFor(card, review, load)`,
  `knewItInput(card, replaced, answer, now, load)`.
- Key decisions: deterministic placement (no randomness) so tests stay exact; ts-fsrs `get_fuzz_range` defines the
  window; `maximum_interval` comes from `generatorParameters` defaults.
- Verify: `cd app && npm test && npm run typecheck`.
