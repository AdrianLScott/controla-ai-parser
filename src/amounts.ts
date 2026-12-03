/**
 * Finds the money amounts in free text, as integer cents, so two texts can be compared **by value**: "doscientos",
 * "200" and "$200.00" are the same amount. The chat's write gate uses it to check that an expense the model wants to
 * save carries only amounts the user actually said (see `createWriteGate`).
 *
 * Deliberately generous: an ambiguous mention ("1.250", "twelve fifty") yields every reasonable reading, because the
 * gate only asks "did the user say this value?", and the parser does the real interpretation afterwards.
 */

/** One number in the text, with every value it could mean, in cents. */
export interface AmountMention {
  values: number[];
}

/** Every number in `text` and its readings, in order. */
export function findAmounts(text: string): AmountMention[] {
  const tokens = tokenize(text);
  const mentions: AmountMention[] = [];
  let i = 0;
  while (i < tokens.length) {
    const t = tokens[i]!;
    if (t.kind === 'digits') {
      const values = readDigits(t.text);
      i++;
      // "mil 200" / "doscientos 50" are handled by the word reader; here: "12 dollars and 50 cents".
      const cents = centsTail(tokens, i);
      mentions.push({ values: unique(cents ? withCents(values, cents.cents) : values) });
      if (cents) i = cents.next;
      continue;
    }
    if (t.kind === 'word' && startsNumber(tokens, i)) {
      const read = readWords(tokens, i);
      if (read) {
        i = read.next;
        const last = read.mentions[read.mentions.length - 1];
        const cents = last ? centsTail(tokens, i) : undefined;
        if (last && cents) {
          last.values = unique(withCents(last.values, cents.cents));
          i = cents.next;
        }
        for (const m of read.mentions) mentions.push(m);
        continue;
      }
    }
    i++;
  }
  return mentions;
}

/** Every value any number in `text` could mean, in cents. */
export function extractAmounts(text: string): number[] {
  return unique(findAmounts(text).flatMap((m) => m.values));
}

// ─── tokens ──────────────────────────────────────────────────────────────────

/** `pause`: punctuation (a comma, a period, a dash…) sits between this token and the previous one. */
type Token = { kind: 'digits' | 'word'; text: string; pause: boolean };

function tokenize(text: string): Token[] {
  const out: Token[] = [];
  const src = text.normalize('NFC');
  // Digits with inner separators ("1,250.50", "1.250,50"), an optional "k", or words with letters (accents included).
  const re = /(\d(?:[\d.,]*\d)?)(k\b)?|([\p{L}]+)/giu;
  let end = 0;
  for (const m of src.matchAll(re)) {
    const pause = /[^\s]/u.test(src.slice(end, m.index));
    end = m.index + m[0].length;
    if (m[1]) out.push({ kind: 'digits', text: m[2] ? `${m[1]}k` : m[1], pause });
    else out.push({ kind: 'word', text: m[3]!.toLowerCase(), pause });
  }
  return out;
}

// ─── digits ──────────────────────────────────────────────────────────────────

function readDigits(raw: string): number[] {
  const k = raw.endsWith('k');
  const s = k ? raw.slice(0, -1) : raw;
  const readings = numberReadings(s);
  return unique(readings.map((n) => Math.round(n * (k ? 1000 : 1) * 100)));
}

/** "1,250.50" → 1250.5; "1.250,50" → 1250.5; "1.250" → 1250 or 1.25; "12,50" → 12.5. */
function numberReadings(s: string): number[] {
  const dots = count(s, '.');
  const commas = count(s, ',');
  if (!dots && !commas) return [Number(s)];
  if (dots && commas) {
    const dec = s.lastIndexOf('.') > s.lastIndexOf(',') ? '.' : ',';
    const thou = dec === '.' ? ',' : '.';
    return [Number(s.split(thou).join('').replace(dec, '.'))];
  }
  const sep = dots ? '.' : ',';
  if (dots + commas > 1) return [Number(s.split(sep).join(''))]; // only thousands separators repeat
  const after = s.length - s.indexOf(sep) - 1;
  const asDecimal = Number(s.replace(sep, '.'));
  const asThousands = Number(s.replace(sep, ''));
  return after === 3 ? [asThousands, asDecimal] : [asDecimal];
}

const CURRENCY = new Set(CURRENCY_WORDS());
const CENTS = new Set(['cents', 'cent', 'centavos', 'centavo', 'centimos', 'céntimos']);
const AND = new Set(['and', 'y', 'con', 'with']);

/** Each reading, with and without the cents: "1.250 pesos con 50 centavos" → 1250.50 or 1.75. */
function withCents(values: number[], cents: number): number[] {
  return [...values, ...values.map((v) => v + cents)];
}

/** After a number: "dollars and 50 cents" / "pesos con 50 centavos" → 50 cents. */
function centsTail(tokens: Token[], i: number): { cents: number; next: number } | undefined {
  if (!CURRENCY.has(tokens[i]?.text ?? '') || !AND.has(tokens[i + 1]?.text ?? '')) return undefined;
  const n = tokens[i + 2];
  let value: number | undefined;
  let next = i + 3;
  if (n?.kind === 'digits' && /^\d{1,2}$/.test(n.text)) value = Number(n.text);
  else if (n?.kind === 'word') {
    const read = readWords(tokens, i + 2);
    const only = read?.mentions.length === 1 ? read.mentions[0]!.values[0]! / 100 : undefined;
    if (only !== undefined && only < 100) {
      value = only;
      next = read!.next;
    }
  }
  if (value === undefined || !CENTS.has(tokens[next]?.text ?? '')) return undefined;
  return { cents: value, next: next + 1 };
}

// ─── words ───────────────────────────────────────────────────────────────────

/** Units, teens and tens: added to the current group. */
const SMALL: Record<string, number> = {
  // Spanish
  cero: 0, uno: 1, una: 1, un: 1, dos: 2, tres: 3, cuatro: 4, cinco: 5, seis: 6, siete: 7, ocho: 8, nueve: 9,
  diez: 10, once: 11, doce: 12, trece: 13, catorce: 14, quince: 15, dieciséis: 16, dieciseis: 16, diecisiete: 17,
  dieciocho: 18, diecinueve: 19, veinte: 20, veintiuno: 21, veintiún: 21, veintiun: 21, veintiuna: 21,
  veintidós: 22, veintidos: 22, veintitrés: 23, veintitres: 23, veinticuatro: 24, veinticinco: 25,
  veintiséis: 26, veintiseis: 26, veintisiete: 27, veintiocho: 28, veintinueve: 29, treinta: 30, cuarenta: 40,
  cincuenta: 50, sesenta: 60, setenta: 70, ochenta: 80, noventa: 90,
  // English
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11,
  twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

/** Spanish hundreds are words of their own: added, not multiplied. */
const HUNDREDS: Record<string, number> = {
  cien: 100, ciento: 100, doscientos: 200, doscientas: 200, trescientos: 300, trescientas: 300,
  cuatrocientos: 400, cuatrocientas: 400, quinientos: 500, quinientas: 500, seiscientos: 600, seiscientas: 600,
  setecientos: 700, setecientas: 700, ochocientos: 800, ochocientas: 800, novecientos: 900, novecientas: 900,
};

/** Multipliers. */
const SCALES: Record<string, number> = {
  hundred: 100, mil: 1000, thousand: 1000, millón: 1e6, millon: 1e6, millones: 1e6, million: 1e6, millions: 1e6,
};

/**
 * Words that are numbers only with money next to them when they stand alone: English "once", "mil gracias".
 * "once pesos", "mil de renta" and "once mil" still count.
 */
const LONE_NEEDS_MONEY = new Set(['once', 'mil']);
const MONEY_AFTER = new Set([...CURRENCY_WORDS(), 'de', 'en']);
function CURRENCY_WORDS(): string[] {
  return ['pesos', 'peso', 'dollars', 'dollar', 'dólares', 'dolares', 'dólar', 'dolar', 'bucks', 'mxn', 'usd'];
}

/** Words that are only numbers before a scale: "un café" isn't an amount, "un millón" is. */
const ONLY_BEFORE_SCALE = new Set(['un', 'una', 'a']);

function isNumberWord(w: string): boolean {
  return w in SMALL || w in HUNDREDS || w in SCALES;
}

function startsNumber(tokens: Token[], i: number): boolean {
  const w = tokens[i]!.text;
  if (ONLY_BEFORE_SCALE.has(w)) return (tokens[i + 1]?.text ?? '') in SCALES;
  return isNumberWord(w);
}

/**
 * Reads the run of number words starting at `i`, plus a trailing bare number ("doscientos 50"). A run can hold more
 * than one number ("twelve fifty", "dos tacos" aside): a group breaks when a word can't extend it, and a pair like
 * "twelve fifty" also yields the colloquial readings 1250 and 12.50.
 */
function readWords(tokens: Token[], start: number): { mentions: AmountMention[]; next: number } | undefined {
  // Each group is one number; `parts` keeps a joined bare number apart ("doscientos 50" → 200 and 50 as alternatives).
  const groups: { value: number; words: number; parts?: [number, number] }[] = [];
  let total = 0; // completed thousands/millions
  let cur = 0; // the part under 1000
  let words = 0;
  let parts: [number, number] | undefined;
  let i = start;

  const close = () => {
    if (words) groups.push({ value: total + cur, words, parts });
    total = 0;
    cur = 0;
    words = 0;
    parts = undefined;
  };

  while (i < tokens.length) {
    const t = tokens[i]!;
    const w = t.text;
    // Punctuation ends a number: "doscientos, 50" is two amounts.
    if (words && t.pause) break;
    if (words && (w === 'y' || w === 'and')) {
      const next = tokens[i + 1];
      const nv = next?.kind === 'word' && !next.pause ? SMALL[next.text] : undefined;
      const low = cur % 100;
      // "treinta y cinco": tens, then a unit. "one hundred and twenty": after hundred or thousand.
      const spanish = w === 'y' && low >= 20 && low % 10 === 0 && nv !== undefined && nv >= 1 && nv <= 9;
      const english = w === 'and' && low === 0 && (cur > 0 || total > 0) && (nv !== undefined || (next?.text ?? '') in SCALES);
      if (spanish || english) {
        i++;
        continue;
      }
      break;
    }
    if (t.kind === 'digits') {
      // "doscientos 50", "mil 200": a bare whole number under the group's last scale may belong to it.
      const n = /^\d{1,3}$/.test(w) ? Number(w) : undefined;
      const room = cur === 0 && total > 0 ? 1000 : cur > 0 && cur % 100 === 0 ? 100 : 0;
      if (words && n !== undefined && n < room) {
        parts = [total + cur, n];
        cur += n;
        words++;
        i++;
      }
      break;
    }
    if (ONLY_BEFORE_SCALE.has(w) && !((tokens[i + 1]?.text ?? '') in SCALES)) break;
    if (w in SCALES) {
      const s = SCALES[w]!;
      if (s === 100) {
        cur = (cur || 1) * 100;
      } else {
        total += (cur || 1) * s;
        cur = 0;
      }
      words++;
      i++;
      continue;
    }
    if (w in HUNDREDS) {
      if (cur !== 0) close();
      cur = HUNDREDS[w]!;
      words++;
      i++;
      continue;
    }
    if (w in SMALL) {
      const v = SMALL[w]!;
      const low = cur % 100;
      // Extends "twenty" with "five", or "doscientos" with "treinta"; anything else starts a new number.
      const fits = low === 0 || (low >= 20 && low % 10 === 0 && v < 10 && v > 0);
      if (!fits) close();
      cur += v;
      words++;
      i++;
      continue;
    }
    break;
  }
  close();

  // A lone "once" or "mil" is a number only with money after it.
  const kept = groups.filter((g) => {
    if (g.words !== 1 || groups.length !== 1) return true;
    const word = tokens[start]!.text;
    return !LONE_NEEDS_MONEY.has(word) || MONEY_AFTER.has(tokens[i]?.text ?? '');
  });
  if (!kept.length) return groups.length ? { mentions: [], next: i } : undefined;

  const mentions: AmountMention[] = [];
  const own: AmountMention[] = []; // each kept group's own mention
  for (const g of kept) {
    const m = { values: [g.value * 100, ...(g.parts ? [g.parts[0] * 100] : [])] };
    mentions.push(m);
    own.push(m);
    if (g.parts) mentions.push({ values: [g.parts[1] * 100] });
  }
  // "twelve fifty" / "doce cincuenta": two small groups with nothing between them read as one price.
  for (let g = 0; g + 1 < kept.length; g++) {
    const a = kept[g]!.value;
    const b = kept[g + 1]!.value;
    if (!kept[g]!.parts && a >= 1 && a < 100 && b >= 10 && b < 100) {
      own[g]!.values.push((a * 100 + b) * 100, a * 100 + b);
    }
  }
  for (const m of mentions) m.values = unique(m.values);
  return { mentions, next: i };
}

// ─── utils ───────────────────────────────────────────────────────────────────

function count(s: string, ch: string): number {
  return s.split(ch).length - 1;
}

function unique(xs: number[]): number[] {
  return [...new Set(xs.filter((x) => Number.isFinite(x)))];
}
