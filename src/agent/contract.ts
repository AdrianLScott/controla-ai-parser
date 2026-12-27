/**
 * `controla-ai-parser/agent/contract`: the raw outputs of the chat tools, as clients receive them (the model gets its
 * own slim view). Types, runtime guards and fixtures, with no dependencies, so an app or a web page can import it.
 * Guards check the fields listed here and ignore extra ones, so an older client keeps working when a field is added.
 */
import { CATEGORIES, PAYMENT_METHODS, type Category, type PaymentMethod } from '../categories.js';
import type { ResolvedPeriod } from './period.js';

export { CATEGORIES, PAYMENT_METHODS, type Category, type PaymentMethod, type ResolvedPeriod };

/** A stored movement as the chat sees it: never the confidence data. Amount in cents. */
export interface ChatMovement {
  id: string;
  date: string;
  amount: number;
  category: Category;
  payment_method: PaymentMethod;
  description: string;
}

/** Totals in cents for the period and the previous one. */
export interface SummaryData {
  total: number;
  count: number;
  previous_total: number;
  previous_count: number;
  /** `previous_total`: the same category in the previous period. Absent from an older backend. */
  by_category: { category: Category; total: number; count: number; previous_total?: number }[];
  /**
   * Spent in the previous period and nothing in this one. Kept apart from `by_category` so a client doesn't list
   * "$0.00" categories. Absent from an older backend.
   */
  dropped_categories?: { category: Category; previous_total: number }[];
}

/** One week of a trend, Monday to Sunday; the last one ends today. Total in cents. */
export interface TrendWeek {
  from: string;
  to: string;
  total: number;
  count: number;
  /** The current week: it isn't over, so its total is only what's been spent so far. */
  in_progress: boolean;
}

/** Spending by payment method, largest first; methods with nothing are left out. */
export interface PaymentsOutput {
  period: ResolvedPeriod;
  applied: Applied;
  total: number;
  count: number;
  by_method: { payment_method: PaymentMethod; total: number; count: number }[];
}

/** This month up to today against the same days of earlier months. */
export interface PaceOutput {
  period: { from: string; to: string };
  applied: Applied;
  total: number;
  count: number;
  /** Average of `months`, or null when there is nothing to compare with. */
  typical_total: number | null;
  /** The same days of up to 6 earlier months, oldest first, from the first one with spending. */
  months: Omit<TrendWeek, 'in_progress'>[];
}

/** The last 4 calendar weeks, day by day up to today. */
export interface DaysOutput {
  applied: Applied;
  /** Every day, zeros included, oldest first. The first is a Monday and the last is today. */
  days: { date: string; total: number; count: number }[];
  /** Average per weekday, 1 (Monday) to 7. Finished days only, from the first week with spending; empty without any. */
  weekdays: { weekday: number; average: number }[];
}

/** What a read tool really queried: `null` is no filter. A summary or trend has no search or sort, so both are `null`. */
export interface Applied {
  categories: Category[] | null;
  payment_methods: PaymentMethod[] | null;
  search: string | null;
  sort: 'recent' | 'largest' | null;
}

export interface SummaryOutput {
  period: ResolvedPeriod;
  applied: Applied;
  summary: SummaryData;
}

export interface TrendOutput {
  /** Oldest first. */
  weeks: TrendWeek[];
  applied: Applied;
}

/** `get_trend` by month: same shape, under another key so a client that only knows weeks ignores it. */
export interface MonthsOutput {
  /** Calendar months, oldest first; the last one ends today and is in progress. */
  months: TrendWeek[];
  applied: Applied;
}

export interface FindOutput {
  period: ResolvedPeriod;
  /** Everything in the period with the same filters, listed or not. Absent for a text search, or if it couldn't be read. */
  period_total?: number;
  period_count?: number;
  limit: number;
  applied: Applied;
  movements: ChatMovement[];
}

export type LogExpenseResult =
  | { status: 'saved'; movement: ChatMovement; needs_review: string[] }
  /** The parser didn't produce an expense: `not_expense`, `future_date`, `missing_amount`, … */
  | { status: 'not_saved'; reason: string };

export const TOOL_ERROR_CODES = ['not_from_user', 'limit', 'invalid_input', 'invalid_period', 'trend_not_covered', 'pace_not_covered', 'days_not_covered', 'payments_not_covered', 'aborted', 'storage_unavailable'] as const;
/** The only errors the model (and the client) ever see; details stay in the caller's logs. */
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

export interface ToolError {
  error: ToolErrorCode;
  hint: string;
}

// ─── guards ──────────────────────────────────────────────────────────────────

type Check = (x: unknown) => boolean;

const str: Check = (x) => typeof x === 'string';
const int: Check = (x) => Number.isInteger(x);
const oneOf = (values: readonly unknown[]): Check => (x) => values.includes(x);
const nullable = (check: Check): Check => (x) => x === null || check(x);
const listOf = (check: Check): Check => (x) => Array.isArray(x) && x.every(check);
const optional = (check: Check): Check => (x) => x === undefined || check(x);
/** An object whose listed fields all pass. The mapped type makes a field missing from the check a type error. */
const shape =
  <T>(fields: Record<keyof T, Check>) =>
  (x: unknown): x is T =>
    typeof x === 'object' && x !== null && Object.entries<Check>(fields).every(([k, check]) => check((x as Record<string, unknown>)[k]));

export const isResolvedPeriod = shape<ResolvedPeriod>({ from: str, to: str, prevFrom: str, prevTo: str });

export const isChatMovement = shape<ChatMovement>({
  id: str,
  date: str,
  amount: int,
  category: oneOf(CATEGORIES),
  payment_method: oneOf(PAYMENT_METHODS),
  description: str,
});

export const isApplied = shape<Applied>({
  categories: nullable(listOf(oneOf(CATEGORIES))),
  payment_methods: nullable(listOf(oneOf(PAYMENT_METHODS))),
  search: nullable(str),
  sort: oneOf(['recent', 'largest', null]),
});

const isSummaryData = shape<SummaryData>({
  total: int,
  count: int,
  previous_total: int,
  previous_count: int,
  by_category: listOf(
    shape<SummaryData['by_category'][number]>({ category: oneOf(CATEGORIES), total: int, count: int, previous_total: optional(int) }),
  ),
  dropped_categories: optional(listOf(shape<NonNullable<SummaryData['dropped_categories']>[number]>({ category: oneOf(CATEGORIES), previous_total: int }))),
});

export const isSummaryOutput = shape<SummaryOutput>({ period: isResolvedPeriod, applied: isApplied, summary: isSummaryData });

const bool: Check = (x) => typeof x === 'boolean';

const isTrendWeek = shape<TrendWeek>({ from: str, to: str, total: int, count: int, in_progress: bool });

export const isTrendOutput = shape<TrendOutput>({ weeks: listOf(isTrendWeek), applied: isApplied });
export const isMonthsOutput = shape<MonthsOutput>({ months: listOf(isTrendWeek), applied: isApplied });

export const isPaymentsOutput = shape<PaymentsOutput>({
  period: isResolvedPeriod,
  applied: isApplied,
  total: int,
  count: int,
  by_method: listOf(shape<PaymentsOutput['by_method'][number]>({ payment_method: oneOf(PAYMENT_METHODS), total: int, count: int })),
});

export const isPaceOutput = shape<PaceOutput>({
  period: shape<PaceOutput['period']>({ from: str, to: str }),
  applied: isApplied,
  total: int,
  count: int,
  typical_total: nullable(int),
  months: listOf(shape<PaceOutput['months'][number]>({ from: str, to: str, total: int, count: int })),
});

export const isDaysOutput = shape<DaysOutput>({
  applied: isApplied,
  days: listOf(shape<DaysOutput['days'][number]>({ date: str, total: int, count: int })),
  weekdays: listOf(shape<DaysOutput['weekdays'][number]>({ weekday: oneOf([1, 2, 3, 4, 5, 6, 7]), average: int })),
});

export const isFindOutput = shape<FindOutput>({
  period: isResolvedPeriod,
  period_total: optional(int),
  period_count: optional(int),
  limit: int,
  applied: isApplied,
  movements: listOf(isChatMovement),
});

const isSaved = shape<Extract<LogExpenseResult, { status: 'saved' }>>({
  status: oneOf(['saved']),
  movement: isChatMovement,
  needs_review: listOf(str),
});
const isNotSaved = shape<Extract<LogExpenseResult, { status: 'not_saved' }>>({ status: oneOf(['not_saved']), reason: str });

export const isLogExpenseResult = (x: unknown): x is LogExpenseResult => isSaved(x) || isNotSaved(x);

export const isToolError = shape<ToolError>({ error: oneOf(TOOL_ERROR_CODES), hint: str });

// ─── fixtures ────────────────────────────────────────────────────────────────
// Invented data. The contract test checks that the tools return exactly these.

const MOVEMENT: ChatMovement = {
  id: '00000000-0000-4000-8000-000000000001',
  date: '2026-12-01',
  amount: 20000,
  category: 'Food',
  payment_method: 'Cash',
  description: 'Tacos',
};

const PERIOD: ResolvedPeriod = { from: '2026-12-01', to: '2026-12-10', prevFrom: '2026-11-01', prevTo: '2026-11-10' };

const NO_FILTERS: Applied = { categories: null, payment_methods: null, search: null, sort: null };

export const FIXTURES: {
  summary: SummaryOutput;
  trend: TrendOutput;
  months: MonthsOutput;
  payments: PaymentsOutput;
  pace: PaceOutput;
  days: DaysOutput;
  find: FindOutput;
  saved: LogExpenseResult;
  notSaved: LogExpenseResult;
  error: ToolError;
} = {
  summary: {
    period: PERIOD,
    applied: { categories: ['Food', 'Transport'], payment_methods: null, search: null, sort: null },
    summary: {
      total: 125050,
      count: 3,
      previous_total: 100000,
      previous_count: 2,
      by_category: [
        { category: 'Food', total: 100000, count: 2, previous_total: 80000 },
        { category: 'Transport', total: 25050, count: 1, previous_total: 0 },
      ],
      dropped_categories: [{ category: 'Health', previous_total: 20000 }],
    },
  },
  trend: {
    applied: { categories: ['Food'], payment_methods: null, search: null, sort: null },
    weeks: [
      { from: '2026-11-23', to: '2026-11-29', total: 80000, count: 3, in_progress: false },
      { from: '2026-11-30', to: '2026-12-06', total: 45000, count: 2, in_progress: false },
      { from: '2026-12-07', to: '2026-12-10', total: 20000, count: 1, in_progress: true },
    ],
  },
  months: {
    applied: NO_FILTERS,
    months: [
      { from: '2026-10-01', to: '2026-10-31', total: 300000, count: 12, in_progress: false },
      { from: '2026-11-01', to: '2026-11-30', total: 420000, count: 15, in_progress: false },
      { from: '2026-12-01', to: '2026-12-10', total: 125050, count: 3, in_progress: true },
    ],
  },
  payments: {
    period: PERIOD,
    applied: { ...NO_FILTERS, categories: ['Food'] },
    total: 100000,
    count: 4,
    by_method: [
      { payment_method: 'Credit', total: 75000, count: 1 },
      { payment_method: 'Cash', total: 25000, count: 3 },
    ],
  },
  pace: {
    period: { from: '2026-12-01', to: '2026-12-10' },
    applied: { ...NO_FILTERS, categories: ['Food'] },
    total: 80000,
    count: 2,
    typical_total: 100000,
    months: [
      { from: '2026-10-01', to: '2026-10-10', total: 90000, count: 3 },
      { from: '2026-11-01', to: '2026-11-10', total: 110000, count: 4 },
    ],
  },
  days: {
    applied: NO_FILTERS,
    // Monday 2026-11-16 to Thursday 2026-12-10: spending on one Friday and on today, which isn't over.
    days: Array.from({ length: 25 }, (_, i) => {
      const date = new Date(Date.UTC(2026, 10, 16 + i)).toISOString().slice(0, 10);
      const total = date === '2026-12-04' ? 60000 : date === '2026-12-10' ? 5000 : 0;
      return { date, total, count: total ? 1 : 0 };
    }),
    weekdays: [0, 0, 0, 0, 60000, 0, 0].map((average, i) => ({ weekday: i + 1, average })),
  },
  find: {
    period: PERIOD,
    limit: 5,
    applied: { categories: null, payment_methods: ['Cash'], search: 'tacos', sort: 'largest' },
    movements: [MOVEMENT],
  },
  saved: { status: 'saved', movement: MOVEMENT, needs_review: [] },
  notSaved: { status: 'not_saved', reason: 'future_date' },
  error: { error: 'invalid_input', hint: "The text must be the user's words for one expense, 1 to 200 characters." },
};
