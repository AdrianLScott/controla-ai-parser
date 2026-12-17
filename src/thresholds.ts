/**
 * The needs_review thresholds, alone in this file so a factory PR (rung 1) may change their numbers and nothing else:
 * the CI guard (scripts/factory/guard.mjs) rejects any other edit here.
 */
import type { Field } from './confidence.js';

export type ReviewThresholds = Partial<Record<Field | 'transcript' | 'transcript_first_word', number>>;

/**
 * A field is flagged when its probability is below these. `description` has none: its score is a weak signal.
 * Set from the eval runs (see README, "Confidence"): gpt-4o-mini is confident even when wrong, so the category
 * threshold is high. Transcript words are flagged under 30%; the first word under 10%, because the model hesitates
 * over its capitalization (correct first words scored 24–44%, mishearings there 0–3%).
 */
export const DEFAULT_REVIEW_BELOW: Readonly<ReviewThresholds> = {
  amount: 0.8,
  category: 0.9,
  payment_method: 0.8,
  date: 0.8,
  transcript: 0.3,
  transcript_first_word: 0.1,
};
