/**
 * Grounding: every number in a chat reply should be one the model actually saw. agent:eval gates on it (0 failures),
 * and the backend records it per real chat turn (ai_runs).
 */
import { extractAmounts } from '../amounts.js';

/** Numbers written with digits, by value: "1,250.50" → 1250.5. Words and list numbering ("6. ") are ignored. */
export function numbersIn(text: string): number[] {
  const unlisted = text.replace(/^\s*\d+[.)]\s/gm, '');
  return [...unlisted.matchAll(/\d[\d,]*(?:\.\d+)?/g)].map((m) => Number(m[0].replace(/,/g, ''))).filter(Number.isFinite);
}

/**
 * Every number in the reply must be one the model saw: a tool's *_text value, a number the user said, or a date part.
 * Rounding to whole pesos passes ("$1,250.50" said as "1,250" or "1,251").
 */
export function ungrounded(reply: string, seen: string, userTexts: string[] = []): number[] {
  const allowed = new Set<number>();
  // Amounts the user said in words ("doscientos 50") may come back as digits ("250").
  const spoken = userTexts.flatMap((t) => extractAmounts(t).map((c) => c / 100));
  for (const n of [...numbersIn(seen), ...spoken]) {
    allowed.add(n);
    allowed.add(Math.round(n));
    allowed.add(Math.floor(n));
  }
  return numbersIn(reply).filter((n) => !allowed.has(n));
}
