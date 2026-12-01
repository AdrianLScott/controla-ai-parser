import { findAmounts } from '../amounts.js';

/**
 * The chat's write gate, enforced in code rather than in the prompt. A chat request may save an expense only when
 * every amount in it was said by the user **in their latest message**, compared by value. So text injected through
 * history, a stored description or a tool result can't create an expense the user didn't ask for, whatever the model
 * is talked into.
 *
 * Saves per request are also capped at the number of amounts the user said (at most {@link MAX_WRITES}), so one
 * message can't fan out into many rows.
 */

export const MAX_WRITES = 5;

export type WriteCheck = { ok: true } | { ok: false; rejected: 'not_from_user' | 'limit' };

export interface WriteGate {
  /** Checks one save and, when it passes, counts it. */
  check(text: string): WriteCheck;
  /** How many saves this request may still make. */
  readonly remaining: number;
}

export function createWriteGate(latestUserText: string): WriteGate {
  const said = findAmounts(latestUserText);
  const allowed = new Set(said.flatMap((m) => m.values));
  const cap = Math.min(MAX_WRITES, said.length);
  let used = 0;
  return {
    check(text) {
      if (used >= cap) return { ok: false, rejected: 'limit' };
      const amounts = findAmounts(text);
      // An expense needs an amount, and each one must be a value the user said: one reading in common is enough.
      if (!amounts.length || !amounts.every((m) => m.values.some((v) => allowed.has(v)))) {
        return { ok: false, rejected: 'not_from_user' };
      }
      used++;
      return { ok: true };
    },
    get remaining() {
      return cap - used;
    },
  };
}
