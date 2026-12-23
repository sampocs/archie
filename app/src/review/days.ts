/** Local calendar-day arithmetic. Reviews are scheduled by day, on the phone's own clock. */

export const DAY_MS = 86_400_000;

/** `date` moved `days` local calendar days, keeping its time of day across a DST change. */
export function addDays(date: Date, days: number): Date {
  const moved = new Date(date);
  moved.setDate(moved.getDate() + days);
  return moved;
}

/** Whole local calendar days from `now` to `day`; rounded, since a DST change makes one day 23 or 25 hours long. */
export function daysFrom(now: Date, day: Date): number {
  return Math.round((startOfDay(day).getTime() - startOfDay(now).getTime()) / DAY_MS);
}

export function startOfDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}
