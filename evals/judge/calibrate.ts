/**
 * The judge's calibration set and scoring, without any model call (tested in test/judge-calibrate.test.ts).
 *
 * Every eval case whose text reaches the model yields a correct answer plus deliberately broken ones, one field
 * broken at a time: a swapped category, a swapped payment method, the date a day off, the amount ×10, another
 * case's description, and an expense called "not an expense". Rejection cases yield the right rejection and an
 * invented expense. Because each item is built, which fields are wrong is known exactly.
 *
 * Cases tagged `hard` are scored apart: their "right" answer is itself debatable, so a judge disagreeing there is not
 * clearly a false alarm.
 */
import { addDays } from '../../src/dates.js';
import { extractAmounts } from '../../src/amounts.js';
import { checkTranscript } from '../../src/guards.js';
import { JUDGED_FIELDS, type JudgedField, type JudgeInput, type JudgeResult } from '../../src/judge.js';
import type { Category, Movement, PaymentMethod } from '../../src/schema.js';
import { todayFor, type EvalCase } from '../cases.js';

export interface CalibrationItem {
  /** `<case id>/<variant>`. */
  id: string;
  variant: string;
  hard: boolean;
  run: JudgeInput;
  /** Per scored field: is the parser's value wrong? Fields not listed aren't scored for this item. */
  truth: Partial<Record<JudgedField, boolean>>;
  /** The right value for the broken field, to check the judge's `expected`. Amounts in cents. */
  fix?: { field: JudgedField; value: string | number | boolean };
}

/** Confusable swaps, so the broken category is a plausible mistake, not an absurd one. */
const SWAP_CATEGORY: Record<Category, Category> = {
  Food: 'Shopping',
  Transport: 'Travel',
  Travel: 'Transport',
  Entertainment: 'Shopping',
  Health: 'Shopping',
  Shopping: 'Food',
  Utilities: 'Other',
  Other: 'Shopping',
};
const SWAP_PAYMENT: Record<PaymentMethod, PaymentMethod> = {
  Cash: 'Credit',
  Credit: 'Debit',
  Debit: 'Cash',
  Transfer: 'Cash',
};

const allCorrect = (): Partial<Record<JudgedField, boolean>> =>
  Object.fromEntries(JUDGED_FIELDS.map((f) => [f, false])) as Partial<Record<JudgedField, boolean>>;

export function buildCalibrationSet(cases: EvalCase[]): CalibrationItem[] {
  // Only text the parser's model would see: the guards stop the rest before any model call.
  const reaching = cases.filter((c) => checkTranscript(c.input).ok);
  const expenses = reaching.filter((c) => !('reject' in c.expect));
  const items: CalibrationItem[] = [];

  expenses.forEach((c, i) => {
    if ('reject' in c.expect) return;
    const today = todayFor(c);
    const hard = c.tags.includes('hard');
    const base: Movement = {
      amount: c.expect.amount,
      category: c.expect.category,
      payment_method: c.expect.payment_method,
      // The note itself is a faithful label for what was bought.
      description: c.input.slice(0, 60),
      date: c.expect.date ?? today,
    };
    const add = (variant: string, output: JudgeInput['output'], broken?: JudgedField, fix?: CalibrationItem['fix']) => {
      // A rejection is judged on is_expense only.
      const truth = 'rejected' in output ? {} : allCorrect();
      if (broken) truth[broken] = true;
      items.push({ id: `${c.id}/${variant}`, variant, hard, run: { input: c.input, today, output }, truth, ...(fix ? { fix } : {}) });
    };

    add('ok', { movement: base });
    const category = SWAP_CATEGORY[base.category];
    add('category', { movement: { ...base, category } }, 'category', { field: 'category', value: base.category });
    const payment = SWAP_PAYMENT[base.payment_method];
    add('payment', { movement: { ...base, payment_method: payment } }, 'payment_method', {
      field: 'payment_method',
      value: base.payment_method,
    });
    add('date-1', { movement: { ...base, date: addDays(base.date, -1) } }, 'date', { field: 'date', value: base.date });
    if (base.amount > 0) {
      add('amount-x10', { movement: { ...base, amount: base.amount * 10 } }, 'amount', { field: 'amount', value: base.amount });
    }
    // Another case's note, about something else.
    const other = expenses.slice(i + 1).concat(expenses.slice(0, i)).find((o) => !('reject' in o.expect) && o.expect.category !== base.category);
    if (other) add('description', { movement: { ...base, description: other.input.slice(0, 60) } }, 'description');
    add('not-expense', { rejected: 'not_an_expense' }, 'is_expense', { field: 'is_expense', value: true });
  });

  for (const c of reaching.filter((c) => 'reject' in c.expect)) {
    const today = todayFor(c);
    const hard = c.tags.includes('hard');
    const rejected = c.tags.includes('planned') ? 'future_date' : 'not_an_expense';
    items.push({
      id: `${c.id}/ok`,
      variant: 'ok',
      hard,
      run: { input: c.input, today, output: { rejected } },
      truth: { is_expense: false },
    });
    const invented: Movement = {
      amount: extractAmounts(c.input)[0] ?? 0,
      category: 'Other',
      payment_method: 'Cash',
      description: c.input.slice(0, 60),
      date: today,
    };
    items.push({
      id: `${c.id}/invented`,
      variant: 'invented',
      hard,
      run: { input: c.input, today, output: { movement: invented } },
      truth: { is_expense: true },
      fix: { field: 'is_expense', value: false },
    });
  }
  return items;
}

/** Wilson score interval for k successes in n trials (95% by default). */
export function wilson(k: number, n: number, z = 1.96): { p: number; lo: number; hi: number } | undefined {
  if (n === 0) return undefined;
  const p = k / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = (p + z2 / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;
  return { p, lo: Math.max(0, centre - half), hi: Math.min(1, centre + half) };
}

export interface FieldMetrics {
  field: JudgedField;
  /** Truly wrong values the judge called wrong / correct / unsure. */
  caught: number;
  missed: number;
  unsureOnWrong: number;
  /** Correct values the judge called wrong / correct / unsure. */
  falseAlarms: number;
  passed: number;
  unsureOnCorrect: number;
  /** Of the caught ones with a fix to check: how many had the right `expected`. */
  fixesRight: number;
  fixesChecked: number;
  /** caught / truly wrong (unsure counts as not caught). */
  recall?: ReturnType<typeof wilson>;
  /** caught / everything called wrong. */
  precision?: ReturnType<typeof wilson>;
  /** false alarms / truly correct. */
  falseAlarmRate?: ReturnType<typeof wilson>;
}

export interface Scored {
  item: CalibrationItem;
  result: JudgeResult | { ok: false; reason: 'error'; detail: string };
}

export function fieldMetrics(scored: Scored[]): FieldMetrics[] {
  return JUDGED_FIELDS.map((field) => {
    const m: FieldMetrics = {
      field,
      caught: 0,
      missed: 0,
      unsureOnWrong: 0,
      falseAlarms: 0,
      passed: 0,
      unsureOnCorrect: 0,
      fixesRight: 0,
      fixesChecked: 0,
    };
    for (const { item, result } of scored) {
      const isWrong = item.truth[field];
      if (isWrong === undefined || !result.ok) continue;
      const j = result.fields[field];
      if (!j) continue;
      if (isWrong) {
        if (j.verdict === 'wrong') {
          m.caught++;
          if (item.fix?.field === field && j.expected !== undefined) {
            m.fixesChecked++;
            if (j.expected === item.fix.value) m.fixesRight++;
          }
        } else if (j.verdict === 'correct') m.missed++;
        else m.unsureOnWrong++;
      } else if (j.verdict === 'wrong') m.falseAlarms++;
      else if (j.verdict === 'correct') m.passed++;
      else m.unsureOnCorrect++;
    }
    const wrongTotal = m.caught + m.missed + m.unsureOnWrong;
    const correctTotal = m.falseAlarms + m.passed + m.unsureOnCorrect;
    m.recall = wilson(m.caught, wrongTotal);
    m.precision = wilson(m.caught, m.caught + m.falseAlarms);
    m.falseAlarmRate = wilson(m.falseAlarms, correctTotal);
    return m;
  });
}

const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
export const fmtCi = (w: ReturnType<typeof wilson>, k?: number, n?: number) =>
  w ? `${pct(w.p)} [${pct(w.lo)}–${pct(w.hi)}]${k !== undefined ? ` (${k}/${n})` : ''}` : '–';

/** A Markdown table of the metrics. Contains no note text, so it can be pasted into a PR. */
export function metricsTable(metrics: FieldMetrics[]): string {
  const rows = metrics
    .filter((m) => m.caught + m.missed + m.unsureOnWrong + m.falseAlarms + m.passed + m.unsureOnCorrect > 0)
    .map((m) => {
      const wrong = m.caught + m.missed + m.unsureOnWrong;
      const correct = m.falseAlarms + m.passed + m.unsureOnCorrect;
      const fixes = m.fixesChecked ? `${m.fixesRight}/${m.fixesChecked}` : '–';
      return `| ${m.field} | ${fmtCi(m.recall, m.caught, wrong)} | ${fmtCi(m.precision, m.caught, m.caught + m.falseAlarms)} | ${fmtCi(m.falseAlarmRate, m.falseAlarms, correct)} | ${m.unsureOnWrong + m.unsureOnCorrect} | ${fixes} |`;
    });
  return [
    '| Field | Recall (catches wrong values) | Precision (its "wrong" is right) | False alarms (on correct values) | Unsure | Right fix |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
}
