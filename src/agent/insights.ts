import { addDays, daysBetween } from '../dates.js';
import type { DaysOutput, PaceOutput, TrendWeek } from './contract.js';

/** The arithmetic behind the chat's insight tools, done here so the model never computes and the app never recomputes. */

/** From the first entry with spending: empty ones before it are most likely from before the user started. */
export function fromFirstSpend<T extends { total: number }>(xs: T[]): T[] {
  const first = xs.findIndex((x) => x.total > 0);
  return first < 0 ? [] : xs.slice(first);
}

/** The highest and lowest of `xs`, ties to the latest; undefined when all are equal. */
export function highestLowest<T>(xs: T[], value: (x: T) => number): { highest: T; lowest: T } | undefined {
  if (!xs.length) return undefined;
  const highest = xs.reduce((a, b) => (value(b) >= value(a) ? b : a));
  const lowest = xs.reduce((a, b) => (value(b) <= value(a) ? b : a));
  return value(highest) === value(lowest) ? undefined : { highest, lowest };
}

type Totals = Omit<TrendWeek, 'in_progress'>;

/** `windows`: the same days of each month, oldest first, this month last. */
export function pace(windows: Totals[]): Pick<PaceOutput, 'period' | 'total' | 'count' | 'typical_total' | 'months'> {
  const now = windows[windows.length - 1]!;
  const months = fromFirstSpend(windows.slice(0, -1));
  return {
    period: { from: now.from, to: now.to },
    total: now.total,
    count: now.count,
    typical_total: months.length ? Math.round(months.reduce((n, m) => n + m.total, 0) / months.length) : null,
    months,
  };
}

/** Every day from `from` (a Monday) to `today`, and the weekday averages. `spent` has only the days with expenses. */
export function daily(from: string, today: string, spent: DaysOutput['days']): Pick<DaysOutput, 'days' | 'weekdays'> {
  const by = new Map(spent.map((d) => [d.date, d]));
  const days = Array.from({ length: daysBetween(from, today) + 1 }, (_, i) => {
    const date = addDays(from, i);
    return { date, total: by.get(date)?.total ?? 0, count: by.get(date)?.count ?? 0 };
  });
  // Today isn't over, so it would pull its weekday down. Whole weeks only at the start, so every weekday gets its turn.
  const done = days.slice(0, -1);
  const first = done.findIndex((d) => d.total > 0);
  if (first < 0) return { days, weekdays: [] };
  const start = first - (first % 7);
  const weekdays = Array.from({ length: 7 }, (_, w) => done.filter((_, i) => i >= start && i % 7 === w))
    .map((xs, w) => ({ weekday: w + 1, xs }))
    .filter(({ xs }) => xs.length > 0)
    .map(({ weekday, xs }) => ({ weekday, average: Math.round(xs.reduce((n, d) => n + d.total, 0) / xs.length) }));
  return { days, weekdays };
}
