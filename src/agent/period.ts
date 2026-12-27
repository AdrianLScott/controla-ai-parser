import { addDays, daysBetween, isIsoDate } from '../dates.js';

/**
 * Periods the chat can ask about, resolved to date ranges in code so the model never does calendar math.
 *
 * - Calendar presets (`this_week`, `this_month`, …) compare with the same span of the previous unit: a month-to-date on
 *   the 10th compares with the 1st–10th of last month. Weeks start on Monday.
 * - `last_days` is a rolling window, compared with the window of the same length right before it.
 * - `month` is one calendar month, compared with the whole previous month.
 * - `range` is explicit dates, compared with the same number of days right before it.
 */

export const PERIOD_PRESETS = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'this_month',
  'last_month',
  'this_year',
  'last_year',
  /** Everything recent: the last MAX_RANGE_DAYS days. For "my last N movements" and all-time totals. */
  'any_time',
] as const;
export type PeriodPreset = (typeof PERIOD_PRESETS)[number];

export type Period =
  | { preset: PeriodPreset }
  /** A calendar month, `YYYY-MM`, compared with the whole month before it. */
  | { month: string }
  | { last_days: number }
  | { from: string; to: string };

/** Inclusive `YYYY-MM-DD` dates. */
export interface ResolvedPeriod {
  from: string;
  to: string;
  prevFrom: string;
  prevTo: string;
}

export const MIN_WEEKS = 2;
export const MAX_WEEKS = 12;
export const DEFAULT_WEEKS = 8;

export interface Week {
  from: string;
  to: string;
}

/**
 * The last `n` calendar weeks ending today, oldest first, Monday to Sunday. The last one ends today and is still in
 * progress. `n` is clamped to MIN_WEEKS..MAX_WEEKS.
 */
export function resolveWeeks(today: string, n: number | null = DEFAULT_WEEKS): Week[] {
  if (!isIsoDate(today)) throw new RangeError(`Not a YYYY-MM-DD date: ${today}`);
  const count = Math.min(Math.max(Math.trunc(n ?? DEFAULT_WEEKS), MIN_WEEKS), MAX_WEEKS);
  const monday = addDays(today, -mondayOffset(today));
  return Array.from({ length: count }, (_, i) => {
    const from = addDays(monday, -7 * (count - 1 - i));
    return { from, to: i === count - 1 ? today : addDays(from, 6) };
  });
}

export const MIN_MONTHS = 2;
export const MAX_MONTHS = 12;
export const DEFAULT_MONTHS = 6;

/** January to now, oldest first: one month in January, so last year never shows up in "this year". */
export const resolveThisYear = (today: string): Week[] => resolveMonths(today, MAX_MONTHS).filter((m) => m.from >= `${today.slice(0, 4)}-01-01`);

/** The last `n` calendar months, oldest first; the last one ends today. `n` is clamped to MIN_MONTHS..MAX_MONTHS. */
export function resolveMonths(today: string, n: number | null = DEFAULT_MONTHS): Week[] {
  if (!isIsoDate(today)) throw new RangeError(`Not a YYYY-MM-DD date: ${today}`);
  const count = Math.min(Math.max(Math.trunc(n ?? DEFAULT_MONTHS), MIN_MONTHS), MAX_MONTHS);
  return monthsBack(today, count).map(([y, m], i) => ({ from: iso(y, m, 1), to: i === count - 1 ? today : iso(y, m, monthDays(y, m)) }));
}

/**
 * This month up to today (last), and the same days of the `n` months before it, oldest first. A shorter month ends on its
 * last day: on the 31st, November counts whole.
 */
export function resolvePace(today: string, n = DEFAULT_MONTHS): Week[] {
  if (!isIsoDate(today)) throw new RangeError(`Not a YYYY-MM-DD date: ${today}`);
  const [, , d] = parts(today);
  return monthsBack(today, n + 1).map(([y, m]) => ({ from: iso(y, m, 1), to: iso(y, m, Math.min(d, monthDays(y, m))) }));
}

/** `[year, month]` of the last `count` months, oldest first, today's included. */
function monthsBack(today: string, count: number): [number, number][] {
  const [y, m] = parts(today);
  return Array.from({ length: count }, (_, i) => {
    const index = y * 12 + (m - 1) - (count - 1 - i);
    return [Math.floor(index / 12), (index % 12) + 1];
  });
}

export const MAX_LAST_DAYS = 366;
/** Ten years: enough for any real question, small enough to keep queries bounded. */
export const MAX_RANGE_DAYS = 3660;

/** Throws a `RangeError` for a period that can't be resolved; the tool layer turns it into a fixed error code. */
export function resolvePeriod(period: Period, today: string): ResolvedPeriod {
  if (!isIsoDate(today)) throw new RangeError(`Not a YYYY-MM-DD date: ${today}`);
  if (typeof period !== 'object' || period === null) throw new RangeError('period must be an object');

  if ('last_days' in period) {
    const n = period.last_days;
    if (!Number.isInteger(n) || n < 1 || n > MAX_LAST_DAYS) throw new RangeError(`last_days must be 1-${MAX_LAST_DAYS}`);
    return rolling(addDays(today, -(n - 1)), today);
  }

  if ('month' in period) {
    const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(period.month);
    if (!m) throw new RangeError('month must be YYYY-MM');
    const [y, mo] = [Number(m[1]), Number(m[2])];
    const [py, pm] = prevMonth(y, mo);
    return { from: iso(y, mo, 1), to: iso(y, mo, monthDays(y, mo)), prevFrom: iso(py, pm, 1), prevTo: iso(py, pm, monthDays(py, pm)) };
  }

  if ('from' in period) {
    const { from, to } = period;
    if (!isIsoDate(from) || !isIsoDate(to)) throw new RangeError('from and to must be YYYY-MM-DD dates');
    const span = daysBetween(from, to);
    if (span < 0) throw new RangeError('from must not be after to');
    if (span >= MAX_RANGE_DAYS) throw new RangeError(`a range can cover at most ${MAX_RANGE_DAYS} days`);
    return rolling(from, to);
  }

  const [y, m, d] = parts(today);
  switch (period.preset) {
    case 'today':
      return rolling(today, today);
    case 'yesterday': {
      const day = addDays(today, -1);
      return rolling(day, day);
    }
    case 'this_week': {
      const monday = addDays(today, -mondayOffset(today));
      return { from: monday, to: today, prevFrom: addDays(monday, -7), prevTo: addDays(today, -7) };
    }
    case 'last_week': {
      const monday = addDays(today, -mondayOffset(today) - 7);
      const sunday = addDays(monday, 6);
      return { from: monday, to: sunday, prevFrom: addDays(monday, -7), prevTo: addDays(sunday, -7) };
    }
    case 'this_month': {
      const [py, pm] = prevMonth(y, m);
      return { from: iso(y, m, 1), to: today, prevFrom: iso(py, pm, 1), prevTo: iso(py, pm, Math.min(d, monthDays(py, pm))) };
    }
    case 'last_month': {
      const [ly, lm] = prevMonth(y, m);
      const [py, pm] = prevMonth(ly, lm);
      return { from: iso(ly, lm, 1), to: iso(ly, lm, monthDays(ly, lm)), prevFrom: iso(py, pm, 1), prevTo: iso(py, pm, monthDays(py, pm)) };
    }
    case 'this_year':
      return { from: iso(y, 1, 1), to: today, prevFrom: iso(y - 1, 1, 1), prevTo: iso(y - 1, m, Math.min(d, monthDays(y - 1, m))) };
    case 'any_time':
      return rolling(addDays(today, -(MAX_RANGE_DAYS - 1)), today);
    case 'last_year':
      return { from: iso(y - 1, 1, 1), to: iso(y - 1, 12, 31), prevFrom: iso(y - 2, 1, 1), prevTo: iso(y - 2, 12, 31) };
    default:
      throw new RangeError(`Unknown period preset: ${String((period as { preset: unknown }).preset)}`);
  }
}

/** A window compared with the same number of days right before it. */
function rolling(from: string, to: string): ResolvedPeriod {
  const len = daysBetween(from, to) + 1;
  return { from, to, prevFrom: addDays(from, -len), prevTo: addDays(from, -1) };
}

function parts(date: string): [number, number, number] {
  const [y, m, d] = date.split('-').map(Number);
  return [y!, m!, d!];
}

/** Days since Monday: 0 on a Monday, 6 on a Sunday. */
function mondayOffset(date: string): number {
  const [y, m, d] = parts(date);
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

function prevMonth(y: number, m: number): [number, number] {
  return m === 1 ? [y - 1, 12] : [y, m - 1];
}

function monthDays(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

function iso(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
