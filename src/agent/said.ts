import { findAmounts } from '../amounts.js';

/**
 * The model is told to pass the user's words verbatim, but after earlier saves it often drops the last ones: "cine 190 con tarjeta
 * ayer" arrives as "cine 190 con tarjeta", and the expense is stored on the wrong day. These are the words that change what is saved.
 */
const MONTHS =
  'enero febrero marzo abril mayo junio julio agosto septiembre setiembre octubre noviembre diciembre january february march april may june july august september october november december';
const DATE_WORDS = `hoy ayer antier anteayer anoche hace pasado pasada lunes martes miercoles jueves viernes sabado domingo today yesterday ago last monday tuesday wednesday thursday friday saturday sunday ${MONTHS}`;
const PAYMENT_WORDS = 'efectivo tarjeta credito debito transferencia transferi spei cash card credit debit transfer';
const MATTERS = new Set(`${DATE_WORDS} ${PAYMENT_WORDS}`.split(' '));

const MONTH = MONTHS.replaceAll(' ', '|');
/** Numbers that are part of a date, not an amount: "hace 2 días", "el 20", "3 de noviembre", "two weeks ago", "November 3rd". */
const DATE_NUMBERS = new RegExp(
  `\\bhace [a-z0-9]+ (dias?|semanas?|mes(es)?)\\b|\\b[a-z0-9]+ (days?|weeks?|months?) ago\\b|\\b(el )?\\d{1,2} de (${MONTH})\\b|\\bel \\d{1,2}\\b(?![.,]\\d)|\\b(${MONTH}) \\d{1,2}(st|nd|rd|th)?\\b`,
  'g',
);

const plain = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Letters only: amounts are compared by value, because the model may write "1,900.17" for "1900.17". */
const wordsOf = (s: string) => plain(s).match(/[a-z]+/g) ?? [];
const amountsOf = (s: string) => findAmounts(plain(s).replace(DATE_NUMBERS, ' '));

/**
 * What to parse for one expense: the user's whole message when the model left out its date or payment words, else the model's text.
 * Only when the message holds that one expense: every amount in it is in the text, every word of the text comes from it, and it asks nothing.
 */
export function fullerText(text: string, latestUserText: string | undefined, max: number): string {
  const said = latestUserText?.trim();
  if (!said || said.length > max || /[?¿]/.test(said)) return text;
  const inText = new Set(wordsOf(text));
  const inSaid = wordsOf(said);
  const lostDate = (plain(said).match(DATE_NUMBERS) ?? []).some((d) => !plain(text).includes(d.trim()));
  if (!lostDate && !inSaid.some((w) => MATTERS.has(w) && !inText.has(w))) return text;
  const known = new Set(inSaid);
  if ([...inText].some((w) => !known.has(w))) return text; // it joins words from earlier messages: "café" + "85 ayer"
  const left = amountsOf(text);
  for (const m of amountsOf(said)) {
    const i = left.findIndex((x) => x.values.some((v) => m.values.includes(v)));
    if (i < 0) return text; // another expense in the same message
    left.splice(i, 1);
  }
  if (left.length) return text; // an amount from an earlier message
  return said;
}
