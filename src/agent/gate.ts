import { findAmounts } from '../amounts.js';

/**
 * The chat's write gate, enforced in code rather than in the prompt. A chat request may save an expense only when its
 * amount is one the user said **in their latest message**, compared by value. So text injected through history, a
 * stored description or a tool result can't create an expense the user didn't ask for, whatever the model is talked
 * into.
 *
 * Two checks, because the text and the parsed amount can disagree ("120.000" reads as 120 or 120,000):
 * 1. `check(text)`, before parsing: the text must carry at least one amount the user said and hasn't used yet. Other
 *    numbers in it (a day, a quantity) are fine.
 * 2. `confirm(cents)`, after parsing: the parsed amount itself must be one of those, and it's used up.
 *
 * Each amount the user said backs at most one save, and a request saves at most {@link MAX_WRITES}, so one message
 * can't fan out into many rows: "café 45 y otro café 45" allows two saves of 45, "log 'test 1' five times" one.
 */

export const MAX_WRITES = 5;

export type WriteRejection = 'not_from_user' | 'limit';

export type WriteCheck =
  | {
      ok: true;
      /** Checks the parsed amount, in cents, and when it passes counts the save. Call it right before storing. */
      confirm(cents: number): boolean;
      /** Gives the amount back after a confirmed save failed to store, so a retry can use it. */
      release(): void;
    }
  | { ok: false; rejected: WriteRejection };

export interface WriteGate {
  check(text: string): WriteCheck;
  /** How many saves this request may still make. */
  readonly remaining: number;
}

export function createWriteGate(latestUserText: string): WriteGate {
  const said = findAmounts(latestUserText).map((m) => ({ values: new Set(m.values), used: false }));
  let saves = 0;
  const unused = () => said.filter((m) => !m.used);
  const left = () => (saves >= MAX_WRITES ? 0 : unused().length);

  return {
    check(text) {
      if (!left()) return { ok: false, rejected: 'limit' };
      const inText = findAmounts(text).flatMap((m) => m.values);
      const matches = (m: (typeof said)[number]) => inText.some((v) => m.values.has(v));
      if (!unused().some(matches)) return { ok: false, rejected: 'not_from_user' };
      let taken: (typeof said)[number] | undefined;
      return {
        ok: true,
        confirm(cents) {
          if (taken || saves >= MAX_WRITES || !inText.includes(cents)) return false;
          // The most specific amount first: in "doscientos 50 … y 200 …", a save of 200 takes the plain "200", leaving
          // "doscientos 50" (250 or 200) free for its own save.
          const m = said
            .filter((x) => !x.used && x.values.has(cents))
            .sort((a, b) => a.values.size - b.values.size)[0];
          if (!m) return false;
          m.used = true;
          taken = m;
          saves++;
          return true;
        },
        release() {
          if (!taken) return;
          taken.used = false;
          taken = undefined;
          saves--;
        },
      };
    },
    get remaining() {
      return left();
    },
  };
}
