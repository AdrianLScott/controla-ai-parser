import { describe, expect, it } from 'vitest';
import { fullerText } from '../src/agent/said.js';

const full = (text: string, said?: string) => fullerText(text, said, 200);

describe('fullerText', () => {
  it.each([
    ['Zafiro Cine 1900.17 con tarjeta de crédito', 'Zafiro Cine 1900.17 con tarjeta de crédito ayer'],
    ['farmacia 350', 'farmacia 350 en efectivo hace 3 días'],
    ['farmacia 350', 'farmacia 350 hace dos semanas'],
    ['movie tickets 210', 'movie tickets 210 yesterday with my card'],
    ['2 tacos 120', '2 tacos 120 el viernes'],
    ['uber 90', 'el 20 de noviembre uber 90'],
    ['cena doscientos', 'cena doscientos el sábado'],
    ['cafe 45', 'Café 45, antier'],
    ['Zafiro Cine $1,900.17', 'Zafiro Cine 1900.17 ayer'],
    ['movie tickets 210', 'movie tickets 210 may 3rd'],
    ['tacos 120', 'tacos 120 el 20'],
    ['tacos 120', 'tacos 120 el 3 de este mes'],
  ])('uses the whole message when %j lost its date or payment', (text, said) => {
    expect(full(text, said)).toBe(said);
  });

  it.each([
    ['another expense in the message', 'tacos 120', 'tacos 120 y uber 90 ayer'],
    ['another expense of the same amount', 'café 45', 'café 45 y otro café 45 ayer'],
    ['words from an earlier message', 'café en el oxxo 85', '85 ayer'],
    ['an amount from an earlier message', 'café 85', 'el café fue ayer'],
    ['a question', 'tacos 120', 'tacos 120. ¿cuánto gasté ayer?'],
    ['nothing important left out', 'tacos 120', 'oye anota tacos 120 porfa'],
    ['nothing left out', 'tacos 120 ayer', 'tacos 120 ayer'],
  ])("keeps the model's text: %s", (_, text, said) => {
    expect(full(text, said)).toBe(text);
  });

  it('keeps it without a message, or with one too long to parse', () => {
    expect(full('tacos 120')).toBe('tacos 120');
    expect(full('tacos 120', `tacos 120 ayer ${'x '.repeat(100)}`)).toBe('tacos 120');
  });
});
