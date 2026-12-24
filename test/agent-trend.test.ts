import { describe, expect, it } from 'vitest';
import { createAgentTools, createWriteGate, resolveWeeks, type ControlaTools } from '../src/agent/index.js';

const INPUT = { weeks: null, categories: null, payment_methods: null, step: 'week', named_period: null, named_item: null };

/** `totals` are cents per week, oldest first; the last is the current week. */
async function run(totals: number[], input: Partial<Record<keyof typeof INPUT, unknown>> = {}, getTrend?: ControlaTools['getTrend']) {
  const impl = {
    getTrend: getTrend ?? (async ({ weeks }) => weeks.map((w, i) => ({ ...w, total: totals[i] ?? 0, count: totals[i] ? 1 : 0 }))),
  } as ControlaTools;
  const tool = createAgentTools({ impl, gate: createWriteGate(''), today: '2026-12-10' }).get_trend as unknown as {
    execute: (i: unknown, o: object) => Promise<unknown>;
    toModelOutput: (o: object) => { value: Record<string, any> };
  };
  const args = { ...INPUT, weeks: totals.length, ...input };
  const output = await tool.execute(args, {});
  return { output: output as any, view: tool.toModelOutput({ input: args, output }).value };
}

describe('resolveWeeks', () => {
  it('gives Monday-to-Sunday weeks, the last one ending today', () => {
    expect(resolveWeeks('2026-12-10', 3)).toEqual([
      { from: '2026-11-23', to: '2026-11-29' },
      { from: '2026-11-30', to: '2026-12-06' },
      { from: '2026-12-07', to: '2026-12-10' },
    ]);
  });

  it('handles a Monday, a Sunday and a year edge', () => {
    expect(resolveWeeks('2026-12-07', 2)[1]).toEqual({ from: '2026-12-07', to: '2026-12-07' });
    expect(resolveWeeks('2026-12-13', 2)[1]).toEqual({ from: '2026-12-07', to: '2026-12-13' });
    expect(resolveWeeks('2027-01-01', 2)).toEqual([
      { from: '2026-12-21', to: '2026-12-27' },
      { from: '2026-12-28', to: '2027-01-01' },
    ]);
  });

  it('defaults to 8 and clamps to 2..12', () => {
    expect(resolveWeeks('2026-12-10').length).toBe(8);
    expect(resolveWeeks('2026-12-10', null).length).toBe(8);
    expect(resolveWeeks('2026-12-10', 1).length).toBe(2);
    expect(resolveWeeks('2026-12-10', 52).length).toBe(12);
  });
});

describe('get_trend model view', () => {
  it('picks the highest and lowest finished weeks, ignoring the current one and empty weeks before the first spend', async () => {
    const { view } = await run([0, 300, 100, 200, 1]);
    expect(view.highest_week.total_text).toBe('$3.00');
    expect(view.lowest_week.total_text).toBe('$1.00');
    expect(view.weeks.at(-1)).toMatchObject({ in_progress: true, total_text: '$0.01' });
  });

  it('keeps an empty week that comes after spending', async () => {
    const { view } = await run([300, 0, 100, 5]);
    expect(view.lowest_week.total_text).toBe('$0.00');
  });

  it('gives ties to the most recent week', async () => {
    const { view } = await run([300, 100, 300, 100, 0]);
    expect(view.highest_week.week_text).toBe('2026-11-23 to 2026-11-29');
    expect(view.lowest_week.week_text).toBe('2026-11-30 to 2026-12-06');
  });

  it('names no highest or lowest with one finished week, equal weeks or no spending', async () => {
    for (const totals of [[300, 100], [200, 200, 1], [0, 0, 0]]) {
      const { view } = await run(totals);
      expect(view).not.toHaveProperty('highest_week');
      expect(view).not.toHaveProperty('lowest_week');
    }
    expect((await run([0, 0, 0])).view.no_expenses).toBe(true);
  });

  it('says when the asked number of weeks was out of range', async () => {
    const { view } = await run([1, 2], { weeks: 20 });
    expect(view).toMatchObject({ clamped: true, weeks_count_text: '12' });
    expect((await run([1, 2])).view).not.toHaveProperty('clamped');
  });

  it('refuses a past period, another step or a named item, without asking storage', async () => {
    const storage = async () => {
      throw new Error('storage was asked');
    };
    for (const input of [{ named_period: 'octubre' }, { named_period: 'semana a semana en octubre' }, { named_period: 'semana del 5 al 11' }, { named_period: 'weeks of 2025' }, { step: 'month' }, { step: 'day' }, { named_item: 'tacos' }]) {
      const { output, view } = await run([1, 2], input, storage);
      expect(output.error).toBe('trend_not_covered');
      expect(view.error).toBe('trend_not_covered');
    }
  });

  it('answers when the copied fields say nothing new', async () => {
    for (const input of [{ named_period: 'last 4 weeks' }, { named_period: 'las últimas cuatro semanas' }, { named_period: 'null', named_item: ' ' }]) {
      expect((await run([1, 2], input)).output.weeks).toHaveLength(2);
    }
  });

  it('totals the weeks in code', async () => {
    expect((await run([100, 200, 300])).view).toMatchObject({ total_text: '$6.00', count_text: '3' });
  });

  it('fails when storage leaves out a week, never showing zero for it', async () => {
    const { output } = await run([1, 2, 3], {}, async ({ weeks }) => weeks.slice(1).map((w) => ({ ...w, total: 1, count: 1 })));
    expect(output.error).toBe('storage_unavailable');
  });
});
