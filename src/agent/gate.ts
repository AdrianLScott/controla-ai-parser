import { findAmounts } from '../amounts.js';

/**
 * The chat's write gate, enforced in code rather than in the prompt. A chat request may save an expense only when
 * every amount in it was said by the user **in their latest message**, compared by value. So text injected through
 * history, a stored description or a tool result can't create an expense the user didn't ask for, whatever the model
 * is talked into.
 *
 * Each amount the user said backs at most one save, and a request saves at most {@link MAX_WRITES}, so one message
 * can't fan out into many rows: "café 45 y otro café 45" allows two saves of 45, "log 'test 1' five times" one.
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
  const said = findAmounts(latestUserText).map((m) => ({ values: new Set(m.values), used: false }));
  let saves = 0;
  const left = () => (saves >= MAX_WRITES ? 0 : said.filter((m) => !m.used).length);
  return {
    check(text) {
      if (!left()) return { ok: false, rejected: 'limit' };
      const amounts = findAmounts(text);
      if (!amounts.length) return { ok: false, rejected: 'not_from_user' };
      // Each amount in the save takes one unused amount the user said with a reading in common.
      const taken: (typeof said)[number][] = [];
      for (const a of amounts) {
        const match = said.find((m) => !m.used && !taken.includes(m) && a.values.some((v) => m.values.has(v)));
        if (!match) return { ok: false, rejected: 'not_from_user' };
        taken.push(match);
      }
      for (const m of taken) m.used = true;
      saves++;
      return { ok: true };
    },
    get remaining() {
      return Math.min(left(), MAX_WRITES - saves);
    },
  };
}
