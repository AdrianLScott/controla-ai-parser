import { describe, expect, it } from 'vitest';
import { extractAmounts, findAmounts } from '../src/amounts.js';

/** [text, a value (in pesos) that must be among the readings] — real phrasings, voice transcripts included. */
const CONTAINS: [string, number][] = [
  ['spent 25 on uber with credit', 25],
  ['gasté 180 en hamburguesas en efectivo', 180],
  ['tacos 300', 300],
  ['vuelo a cancún 3500 con crédito', 3500],
  ['paid the electricity bill, 850 pesos, bank transfer', 850],
  ['farmacia 345.50 con crédito', 345.5],
  ['coffee at starbucks 4.75', 4.75],
  ['veinticinco pesos de camión', 25],
  ['one hundred and twenty for groceries, debit', 120],
  ['zapatos 1,299 a meses con tarjeta de crédito', 1299],
  ['spent 12 dollars and 50 cents on lunch', 12.5],
  ['spent 12 dollars and fifty cents on lunch', 12.5],
  ['mil doscientos cincuenta de súper con débito', 1250],
  ['Tuve lipis doscientos treinta', 230],
  ['oxxo $85', 85],
  ['oxxo 85.', 85],
  ['súper 1,250.50', 1250.5],
  ['súper 1.250,50', 1250.5],
  ['súper 1.250', 1250],
  ['comida 12,50', 12.5],
  ['renta 8,000', 8000],
  ['laptop 25.000', 25000],
  ['coche 1,200,000', 1200000],
  ['doscientos 50 de gasolina', 250],
  ['mil 200 de despensa', 1200],
  ['dos mil quinientos de renta', 2500],
  ['treinta y cinco de tortillas', 35],
  ['ciento veinte de luz', 120],
  ['cien pesos de propina', 100],
  ['un millón de pesos', 1000000],
  ['quinientas de gasolina', 500],
  ['two hundred on groceries', 200],
  ['twenty five for parking', 25],
  ['a hundred for the gym', 100],
  ['two thousand five hundred rent', 2500],
  ['twelve fifty for lunch', 12.5],
  ['twelve fifty for lunch', 1250],
  ['doce cincuenta de café', 12.5],
  ['setenta y ocho pesos con cincuenta centavos', 78.5],
  ['GASTÉ VEINTIDÓS EN CHICLES', 22],
  ['1.5k de súper', 1500],
  ['2k renta', 2000],
];

describe('extractAmounts', () => {
  it.each(CONTAINS)('%s → %d', (text, pesos) => {
    expect(extractAmounts(text)).toContain(Math.round(pesos * 100));
  });

  it('finds no amount where there is none', () => {
    for (const text of ['', 'tacos', 'hola, probando, probando', 'un café y una dona', '¿cuánto he gastado?', 'a coffee']) {
      expect(extractAmounts(text), text).toEqual([]);
    }
  });

  it('separates two expenses in one message', () => {
    const m = findAmounts('café 45 y otro café 45');
    expect(m).toHaveLength(2);
    expect(findAmounts('tacos 120 y refresco veinte')).toHaveLength(2);
  });

  it('treats "12 dollars and 50 cents" as one mention', () => {
    expect(findAmounts('spent 12 dollars and 50 cents on lunch')).toHaveLength(1);
  });

  it('keeps a lone number with its single reading', () => {
    expect(extractAmounts('85')).toEqual([8500]);
    expect(extractAmounts('ochenta y cinco')).toEqual([8500]);
  });

  it('keeps the parts of a joined number as alternatives', () => {
    const m = findAmounts('doscientos 50 de gasolina');
    expect(m.map((x) => x.values)).toEqual([[25000, 20000], [5000]]);
  });

  it('stops a number at punctuation', () => {
    expect(findAmounts('gasolina doscientos, 50 de propina').map((x) => x.values)).toEqual([[20000], [5000]]);
    expect(findAmounts('dos mil, 200').map((x) => x.values)).toEqual([[200000], [20000]]);
  });

  it('joins with y/and only where numbers are built that way', () => {
    expect(extractAmounts('treinta y cinco')).toEqual([3500]);
    expect(extractAmounts('one hundred and twenty')).toEqual([12000]);
    expect(findAmounts('café cien y cincuenta de pan').map((x) => x.values)).toEqual([[10000], [5000]]);
    expect(findAmounts('café veinte y pan treinta').map((x) => x.values)).toEqual([[2000], [3000]]);
  });

  it('reads lone "once" and "mil" only with money after them', () => {
    expect(extractAmounts('I went once to the gym, paid 45')).toEqual([4500]);
    expect(extractAmounts('mil gracias')).toEqual([]);
    expect(extractAmounts('once pesos de tortillas')).toEqual([1100]);
    expect(extractAmounts('mil de renta')).toEqual([100000]);
    expect(extractAmounts('once mil')).toEqual([1100000]);
  });

  it('adds cents to every reading of an ambiguous amount', () => {
    expect(extractAmounts('1.250 pesos con 50 centavos')).toEqual(expect.arrayContaining([125000, 125, 125050, 175]));
  });

  it('does not read unrelated words as numbers', () => {
    expect(extractAmounts('una pizza y un refresco 150')).toEqual([15000]);
  });
});
