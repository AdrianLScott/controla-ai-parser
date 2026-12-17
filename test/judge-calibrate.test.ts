import { describe, expect, it } from 'vitest';
import { loadCases } from '../evals/cases.js';
import {
  buildCalibrationSet,
  fieldMetrics,
  metricsTable,
  naturalItems,
  toJudged,
  weakenPrompt,
  wilson,
  type NaturalParse,
  type Scored,
} from '../evals/judge/calibrate.js';
import type { EvalCase } from '../evals/cases.js';
import { SYSTEM_PROMPT } from '../src/prompt.js';
import { checkTranscript } from '../src/guards.js';
import type { JudgedField } from '../src/judge.js';

describe('buildCalibrationSet', () => {
  const cases = loadCases();
  const items = buildCalibrationSet(cases);

  it('skips text the guards stop before the model', () => {
    for (const i of items) expect(checkTranscript(i.run.input).ok, i.id).toBe(true);
    expect(items.some((i) => i.id.startsWith('hallucination-'))).toBe(false);
  });

  it('has unique ids and breaks exactly one field per broken variant', () => {
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
    for (const i of items) {
      const broken = Object.values(i.truth).filter(Boolean).length;
      expect(broken, i.id).toBe(i.variant === 'ok' ? 0 : 1);
    }
  });

  it('builds every variant of an expense case, with the right fix', () => {
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get('es-default-cash/category')?.run.output).toMatchObject({ movement: { category: 'Shopping' } });
    expect(byId.get('es-default-cash/category')?.fix).toEqual({ field: 'category', value: 'Food' });
    expect(byId.get('es-default-cash/amount-x10')?.run.output).toMatchObject({ movement: { amount: 300000 } });
    expect(byId.get('es-date-yesterday/date-1')?.run.output).toMatchObject({ movement: { date: '2026-11-24' } });
    expect(byId.get('es-default-cash/not-expense')?.truth).toEqual({ is_expense: true });
    // No amount ×10 when the amount is 0.
    expect(byId.has('en-missing-amount/amount-x10')).toBe(false);
  });

  it('pairs rejection cases with an invented expense, and planned ones with future_date', () => {
    const byId = new Map(items.map((i) => [i.id, i]));
    expect(byId.get('income/ok')?.run.output).toEqual({ rejected: 'not_an_expense' });
    expect(byId.get('es-planned-rent/ok')?.run.output).toEqual({ rejected: 'future_date' });
    expect(byId.get('income/invented')?.truth).toEqual({ is_expense: true });
  });
});

describe('wilson', () => {
  it('matches known values', () => {
    const w = wilson(8, 10)!;
    expect(w.p).toBe(0.8);
    expect(w.lo).toBeCloseTo(0.49, 2);
    expect(w.hi).toBeCloseTo(0.943, 2);
    expect(wilson(0, 0)).toBeUndefined();
    expect(wilson(10, 10)!.hi).toBe(1);
  });
});

describe('fieldMetrics', () => {
  const scored = (truth: Partial<Record<JudgedField, boolean>>, verdict: 'correct' | 'wrong' | 'unsure', expected?: string): Scored => ({
    item: {
      id: 'x',
      variant: 'v',
      hard: false,
      run: { input: 'tacos 300', today: '2026-11-26', output: { rejected: 'not_an_expense' } },
      truth,
      fix: { field: 'category', value: 'Food' },
    },
    result: {
      ok: true,
      fields: { category: { verdict, by: 'judge', ...(expected ? { expected } : {}) } },
      wrong: [],
      trace: { judge_prompt_version: 'j1', completion: '' },
    },
  });

  it('counts catches, misses, false alarms, unsure and fixes', () => {
    const m = fieldMetrics([
      scored({ category: true }, 'wrong', 'Food'),
      scored({ category: true }, 'wrong', 'Health'),
      scored({ category: true }, 'correct'),
      scored({ category: true }, 'unsure'),
      scored({ category: false }, 'wrong'),
      scored({ category: false }, 'correct'),
    ]).find((x) => x.field === 'category')!;
    expect(m).toMatchObject({ caught: 2, missed: 1, unsureOnWrong: 1, falseAlarms: 1, passed: 1, fixesRight: 1, fixesChecked: 2 });
    expect(m.recall!.p).toBe(0.5);
    expect(m.precision!.p).toBeCloseTo(2 / 3);
    expect(m.falseAlarmRate!.p).toBe(0.5);
    expect(metricsTable([m])).toContain('| category | 50%');
  });
});

describe('naturalItems', () => {
  const cases: EvalCase[] = [
    { id: 'tacos', input: 'tacos 120 con tarjeta de crédito', tags: [], expect: { amount: 12000, category: 'Food', payment_method: 'Credit' } },
    { id: 'hello', input: 'hola, ¿qué tal?', tags: ['hard'], expect: { reject: true } },
  ];
  const tacos = { amount: 12000, category: 'Food' as const, payment_method: 'Credit' as const, description: 'Tacos', date: '2026-11-26' };

  it('scores what the parser really got wrong, with the fix when one field is wrong', () => {
    const parses: NaturalParse[] = [
      { caseId: 'tacos', model: 'a', output: { movement: tacos } },
      { caseId: 'tacos', model: 'b', output: { movement: { ...tacos, payment_method: 'Debit' } } },
      { caseId: 'tacos', model: 'c', output: { movement: { ...tacos, payment_method: 'Debit', date: '2026-11-25' } } },
    ];
    const [ok, one, two] = naturalItems(cases, parses);
    expect(ok!.truth).toEqual({ is_expense: false, amount: false, category: false, payment_method: false, date: false });
    expect(ok!.truth.description).toBeUndefined();
    expect(one!.truth.payment_method).toBe(true);
    expect(one!.fix).toEqual({ field: 'payment_method', value: 'Credit' });
    expect(two!.fix).toBeUndefined();
    expect(two!.id).toBe('tacos/c');
  });

  it('scores rejections on is_expense, drops skipped parses and repeats, and keeps hard', () => {
    const parses: NaturalParse[] = [
      { caseId: 'tacos', model: 'a', output: { rejected: 'not_an_expense' } },
      { caseId: 'hello', model: 'a', output: { rejected: 'not_an_expense' } },
      { caseId: 'hello', model: 'b', output: { rejected: 'not_an_expense' } },
      { caseId: 'hello', model: 'c', output: { movement: { ...tacos, amount: 0 } } },
      { caseId: 'tacos', model: 'd', output: { skipped: 'invalid_json' } },
      { caseId: 'gone', model: 'a', output: { movement: tacos } },
    ];
    const items = naturalItems(cases, parses);
    expect(items.map((i) => i.id)).toEqual(['tacos/a', 'hello/a', 'hello/c']);
    expect(items[0]).toMatchObject({ truth: { is_expense: true }, fix: { field: 'is_expense', value: true } });
    expect(items[1]).toMatchObject({ truth: { is_expense: false }, hard: true });
    expect(items[2]).toMatchObject({ truth: { is_expense: true }, fix: { field: 'is_expense', value: false } });
  });

  it('maps parse results to what the judge sees', () => {
    expect(toJudged({ ok: false, reason: 'future_date' })).toEqual({ rejected: 'future_date' });
    expect(toJudged({ ok: false, reason: 'empty_transcript' })).toEqual({ skipped: 'empty_transcript' });
  });
});

describe('weakenPrompt', () => {
  it('drops the category definitions and date rules, and nothing else', () => {
    const weak = weakenPrompt(SYSTEM_PROMPT);
    expect(weak).not.toMatch(/Transport = getting around/);
    expect(weak).not.toMatch(/highway tolls/);
    expect(weak).not.toMatch(/Dates: a weekday/);
    expect(weak).not.toMatch(/A day of the month is never the amount/);
    expect(SYSTEM_PROMPT.split('\n').length - weak.split('\n').length).toBe(6);
  });
});
