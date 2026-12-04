import { default_maximum_interval, get_fuzz_range } from "ts-fsrs";

/** Due cards per local calendar day, keyed `YYYY-MM-DD`. */
export type DueLoad = Map<string, number>;

const DAY_MS = 86_400_000;
// Shorter than this FSRS's own fuzz leaves the interval alone, and so do we.
const MIN_BALANCED_INTERVAL = 2.5;

/** Counts due dates by local calendar day. */
export function dueLoadOf(dueAts: readonly string[]): DueLoad {
  const load: DueLoad = new Map();
  for (const dueAt of dueAts) {
    const key = dayKey(new Date(dueAt));
    load.set(key, (load.get(key) ?? 0) + 1);
  }
  return load;
}

/**
 * The interval (whole days from `now`) to schedule a card at: the day inside FSRS's fuzz window with the fewest cards
 * already due. Ties go to the day closest to `interval`, then the earlier one. Deterministic, so a grade always
 * schedules the same way for the same load.
 */
export function balancedDays(args: { interval: number; elapsedDays: number; now: Date; load: DueLoad }): number {
  const { interval, elapsedDays, now, load } = args;
  if (interval < MIN_BALANCED_INTERVAL) return interval;

  const { min_ivl: first, max_ivl: last } = get_fuzz_range(interval, elapsedDays, default_maximum_interval);
  let best = first;
  let bestCount = Infinity;
  for (let days = first; days <= last; days++) {
    const count = load.get(dayKey(new Date(now.getTime() + days * DAY_MS))) ?? 0;
    const closer = Math.abs(days - interval) < Math.abs(best - interval);
    if (count < bestCount || (count === bestCount && closer)) {
      best = days;
      bestCount = count;
    }
  }
  return best;
}

function dayKey(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}
