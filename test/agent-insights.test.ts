import { describe, expect, it } from 'vitest';
import { createAgentTools, createWriteGate, type ControlaTools } from '../src/agent/index.js';
import { daily, pace } from '../src/agent/insights.js';

const ASKED = { named_period: null, named_item: null, categories: null, payment_methods: null };
const month = (m: string, total: number) => ({ from: `2026-${m}-01`, to: `2026-${m}-10`, total, count: total ? 1 : 0 });

async function run(name: 'get_month_pace' | 'get_spending_days' | 'get_payment_split', impl: Partial<ControlaTools>, input: object = {}, latestUserText?: string) {
  const tool = createAgentTools({ impl: impl as ControlaTools, gate: createWriteGate(''), today: '2026-12-10', latestUserText })[name] as unknown as {
    execute: (i: unknown, o: object) => Promise<any>;
    toModelOutput: (o: object) => { value: Record<string, any> };
  };
  const output = await tool.execute({ ...ASKED, ...input }, {});
  return { output, view: tool.toModelOutput({ output }).value };
}

describe('pace', () => {
  it('averages from the first month with spending, counting empty months after it', () => {
    const got = pace([month('09', 0), month('10', 300), month('11', 0), month('12', 50)]);
    expect(got).toMatchObject({ total: 50, typical_total: 150 });
    expect(got.months.map((m) => m.from)).toEqual(['2026-10-01', '2026-11-01']);
  });

  it('has nothing to compare with when no earlier month has spending', async () => {
    const { output, view } = await run('get_month_pace', { getPace: async ({ windows }) => windows.map((w) => ({ ...w, total: w.to === '2026-12-10' ? 500 : 0, count: 0 })) });
    expect(output).toMatchObject({ total: 500, typical_total: null, months: [] });
    expect(view).not.toHaveProperty('usual_by_now_text');
    expect(view.note).toMatch(/no earlier month/);
  });

  it('tells the model which side of usual it is, and never calls it a budget', async () => {
    const { view } = await run('get_month_pace', { getPace: async ({ windows }) => windows.map((w) => ({ ...w, total: w.to === '2026-12-10' ? 8600 : 10000, count: 1 })) });
    expect(view).toMatchObject({ total_text: '$86.00', usual_by_now_text: '$100.00', change_text: '-14%', compared_with: 'below usual', months_count_text: '6' });
  });

  it('refuses another month, but not the current one by name', async () => {
    const getPace: ControlaTools['getPace'] = async ({ windows }) => windows.map((w) => ({ ...w, total: 1, count: 1 }));
    for (const named_period of ['noviembre', 'mes pasado', 'last month', '2025', 'diciembre 2025']) expect((await run('get_month_pace', { getPace }, { named_period })).output.error).toBe('pace_not_covered');
    for (const named_period of ['este mes', 'this month', 'null', 'diciembre', 'December 2026']) expect((await run('get_month_pace', { getPace }, { named_period })).output.total).toBe(1);
  });

  it('fails when storage leaves out a month', async () => {
    expect((await run('get_month_pace', { getPace: async ({ windows }) => windows.slice(1).map((w) => ({ ...w, total: 1, count: 1 })) })).output.error).toBe('storage_unavailable');
  });
});

describe('a category the user named and the model dropped', () => {
  const categoriesFor = async (latestUserText: string, categories: string[] | null = null) => {
    const impl = { getPace: async ({ windows }) => windows.map((w) => ({ ...w, total: 0, count: 0 })) } as Partial<ControlaTools> as ControlaTools;
    const tool = createAgentTools({ impl, gate: createWriteGate(''), today: '2026-12-10', latestUserText }).get_month_pace as unknown as { execute: (i: unknown, o: object) => Promise<any> };
    return (await tool.execute({ ...ASKED, categories }, {})).applied.categories;
  };

  it('becomes the filter', async () => {
    expect(await categoriesFor('¿Voy bien en viajes este mes?')).toEqual(['Travel']);
    expect(await categoriesFor('am I on track on food and in transport?')).toEqual(['Food', 'Transport']);
    expect(await categoriesFor('¿voy bien en comida, viajes y transporte?')).toEqual(['Food', 'Transport', 'Travel']);
    // The model kept only one of the two.
    expect(await categoriesFor('¿voy bien en comida y transporte?', ['Food'])).toEqual(['Food', 'Transport']);
    // Once the list ends, a loose word is loose again.
    expect(await categoriesFor('¿voy bien en comida este mes con mis compras?')).toEqual(['Food']);
  });

  it('is not guessed from a loose word, "other", or an exclusion', async () => {
    for (const text of ['¿voy bien este mes?', '¿cómo van mis compras?', 'compared to spending in other months', '¿voy bien sin contar lo que gasté en comida?']) expect(await categoriesFor(text)).toBeNull();
  });
});

describe('spending days', () => {
  const spent = (...xs: [string, number][]) => xs.map(([date, total]) => ({ date, total, count: 1 }));

  it('fills every day and averages finished days from the first week with spending', () => {
    // Weeks from Monday 2026-11-16; the first spending is on Wednesday the 25th. Today is Thursday 2026-12-10.
    const got = daily('2026-11-16', '2026-12-10', spent(['2026-11-25', 300], ['2026-12-04', 200], ['2026-12-10', 900]));
    expect(got.days).toHaveLength(25);
    expect(got.days.at(-1)).toEqual({ date: '2026-12-10', total: 900, count: 1 });
    // Wednesday: 3 of them (25, 2, 9). Friday: 2 (27, 4). Thursday: today is left out.
    expect(got.weekdays.map((w) => w.average)).toEqual([0, 0, 100, 0, 100, 0, 0]);
  });

  it('has no averages without spending before today', () => {
    expect(daily('2026-11-16', '2026-12-10', spent(['2026-12-10', 900])).weekdays).toEqual([]);
  });

  it('names a weekday only when no other has the same average', async () => {
    const { view } = await run('get_spending_days', { getDays: async () => spent(['2026-11-20', 400], ['2026-11-21', 100]) });
    expect(view.highest_weekday).toEqual({ weekday: 'Friday', average_text: '$1.33' });
    expect(view).not.toHaveProperty('lowest_weekday');
    expect(view.highest_day).toEqual({ date: '2026-11-20', total_text: '$4.00' });
  });

  it('refuses a past period or a named item', async () => {
    const getDays: ControlaTools['getDays'] = async () => [];
    for (const named_period of ['este mes', 'diciembre', 'las últimas 4 semanas', null]) expect((await run('get_spending_days', { getDays }, { named_period })).output.error).toBeUndefined();
    for (const input of [{ named_period: 'octubre' }, { named_period: 'last month' }, { named_period: 'el mes pasado' }, { named_item: 'tacos' }]) expect((await run('get_spending_days', {}, input)).output.error).toBe('days_not_covered');
  });

  it('ignores a "last month" the user never wrote', async () => {
    const error = async (said: string) => (await run('get_spending_days', { getDays: async () => [] }, { named_period: 'last month' }, said)).output.error;
    expect(await error('¿Qué días gasto más?')).toBeUndefined();
    for (const said of ['¿Qué días gasté más el mes pasado?', '¿y en noviembre?', 'which days last month?']) expect(await error(said)).toBe('days_not_covered');
  });
});

describe('payment split', () => {
  it('filters by a category named as the item, ignores the methods compared, and refuses anything else', async () => {
    const period = { preset: 'this_month', month: null, last_days: null, from: null, to: null };
    const split = async (named_item: string) => (await run('get_payment_split', { getPayments: async () => [] }, { period, named_item })).output;
    expect((await split('la comida')).applied.categories).toEqual(['Food']);
    for (const item of ['tarjeta o efectivo', 'con tarjeta, en efectivo', 'gastos']) expect((await split(item)).applied.categories).toBeNull();
    expect((await split('tacos')).error).toBe('payments_not_covered');
    expect((await split('tacos con tarjeta')).error).toBe('payments_not_covered');
  });

  it('uses the month the user named, whatever period the model picked for it', async () => {
    const period = { preset: 'last_month', month: null, last_days: null, from: null, to: null };
    const from = async (named_period: string | null) => (await run('get_payment_split', { getPayments: async () => [] }, { period, named_period })).output.period.from;
    expect(await from('septiembre')).toBe('2026-09-01');
    expect(await from('March 2025')).toBe('2025-03-01');
    for (const other of [null, 'last month', '2025', 'octubre y noviembre']) expect(await from(other)).toBe('2026-11-01');
  });

  it('leaves out unused methods and gives shares by amount', async () => {
    const period = { preset: 'this_month', month: null, last_days: null, from: null, to: null };
    const { output, view } = await run('get_payment_split', { getPayments: async () => [{ payment_method: 'Cash', total: 100, count: 5 }, { payment_method: 'Credit', total: 300, count: 1 }, { payment_method: 'Debit', total: 0, count: 0 }] }, { period });
    expect(output.by_method.map((m: any) => m.payment_method)).toEqual(['Credit', 'Cash']);
    expect(view.by_payment_method[0]).toMatchObject({ pct_text: '75%', count_text: '1' });
    expect((await run('get_payment_split', { getPayments: async () => [] }, { period })).view).toMatchObject({ count_text: '0', by_payment_method: [] });
  });
});
