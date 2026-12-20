/**
 * Pure checks behind the factory CI guard (guard.mjs). No dependencies: the guard runs from a checkout of the base
 * branch without `npm ci`, so nothing from the PR is ever executed.
 */
import { createHmac } from 'node:crypto';

/** Paths a factory PR may touch at `rung`: those of every rung up to it. */
export function allowedPaths(policy, rung = policy.rung) {
  return Object.entries(policy.rungs)
    .filter(([r]) => Number(r) <= rung)
    .flatMap(([, paths]) => paths);
}

/**
 * Checks `git diff --name-status` entries ({ status, path }) against the policy. Only modifications (and additions)
 * of allowed paths pass: deletions and renames never do.
 */
export function checkPaths(changes, policy) {
  const allowed = new Set(allowedPaths(policy));
  const errors = [];
  for (const { status, path } of changes) {
    if (!allowed.has(path)) errors.push(`${path}: not allowed at rung ${policy.rung}`);
    else if (status !== 'M' && status !== 'A') errors.push(`${path}: status ${status} (only edits are allowed)`);
  }
  return errors;
}

/**
 * Paths that are safe to run with OPENAI_API_KEY in CI: rung 1's, which are data (eval cases) or numbers only
 * (thresholds, checked by onlyNumbersChanged). Any other change would run code from the PR with the key.
 */
export function keySafePaths(changes, policy) {
  const safe = new Set(allowedPaths(policy, 1));
  return changes
    .filter(({ path }) => !safe.has(path))
    .map(({ path }) => `${path}: code change, so the evals won't run it with OPENAI_API_KEY (set up a reviewed environment first)`);
}

const NUMBER = /\d+(?:\.\d+)?/g;

/** True when `after` differs from `before` only in its numbers (src/thresholds.ts). */
export const onlyNumbersChanged = (before, after) => before.replace(NUMBER, '#') === after.replace(NUMBER, '#');

const canonical = (v) =>
  Array.isArray(v)
    ? `[${v.map(canonical).join(',')}]`
    : v && typeof v === 'object'
      ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`).join(',')}}`
      : JSON.stringify(v);

/**
 * evals/cases.json may only grow: every existing case must still be there, unchanged, so a factory PR can't pass the
 * gates by dropping or softening the cases it fails. Returns the errors and the new cases.
 */
export function checkCases(beforeText, afterText) {
  let after;
  try {
    after = JSON.parse(afterText);
  } catch {
    return { errors: ['evals/cases.json: not valid JSON'], added: [] };
  }
  if (!Array.isArray(after) || after.some((c) => !c || typeof c.id !== 'string')) {
    return { errors: ['evals/cases.json: must be an array of cases with string ids'], added: [] };
  }
  const errors = [];
  const byId = new Map();
  for (const c of after) {
    if (byId.has(c.id)) errors.push(`evals/cases.json: duplicate id ${c.id}`);
    byId.set(c.id, c);
  }
  const before = JSON.parse(beforeText);
  const beforeIds = new Set(before.map((c) => c.id));
  for (const c of before) {
    const now = byId.get(c.id);
    if (!now) errors.push(`evals/cases.json: case ${c.id} was removed`);
    else if (canonical(now) !== canonical(c)) errors.push(`evals/cases.json: case ${c.id} was changed`);
  }
  return { errors, added: after.filter((c) => !beforeIds.has(c.id)) };
}

// --- No-raw-text check ------------------------------------------------------------------------------------------
// The repo is public, so a pushed branch is already published. Real user inputs are turned into keyed n-gram hashes
// (HMAC-SHA256 with a secret key, truncated to 8 bytes) outside the repo; the guard hashes the PR's text the same way
// and fails on any match. Neither the texts nor the key are ever in the repo, and without the key the hashes can't
// be tested against guesses.

/** Longest n-gram, in words. A user input of 2..N words is hashed whole; a longer one as its N-word windows. */
export const NGRAM = 4;
const MIN_WORDS = 2;

export function words(text) {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** The grams stored for one user input. */
export function inputGrams(text) {
  const w = words(text);
  if (w.length < MIN_WORDS) return [];
  if (w.length <= NGRAM) return [w.join(' ')];
  return Array.from({ length: w.length - NGRAM + 1 }, (_, i) => w.slice(i, i + NGRAM).join(' '));
}

/** Every window of 2..N words in a piece of PR text, so it meets both kinds of stored gram. */
export function textGrams(text) {
  const w = words(text);
  const grams = [];
  for (let n = MIN_WORDS; n <= NGRAM; n++) {
    for (let i = 0; i + n <= w.length; i++) grams.push(w.slice(i, i + n).join(' '));
  }
  return grams;
}

export const hashGram = (key, gram) => createHmac('sha256', key).update(gram).digest().subarray(0, 8).toString('hex');

/** The hashes as stored: base64 of the sorted, unique 8-byte hashes, concatenated. */
export function encodeHashes(hexes) {
  return Buffer.from([...new Set(hexes)].sort().join(''), 'hex').toString('base64');
}

/**
 * The secret FACTORY_NGRAM_HASHES: `<ISO build time>|<encodeHashes()>`. The build time is in the value because a
 * workflow's token can't read a secret's metadata, and the guard refuses a list older than the policy allows.
 */
export const formatHashList = (hexes, builtAt = new Date()) => `${builtAt.toISOString()}|${encodeHashes(hexes)}`;

export function parseHashList(value) {
  const [stamp, b64, ...rest] = value.trim().split('|');
  const builtAt = new Date(stamp);
  if (b64 === undefined || rest.length || !/^\d{4}-\d{2}-\d{2}T/.test(stamp) || Number.isNaN(builtAt.getTime())) {
    throw new Error('the hash list has no build time: rebuild it with npm run runs:ngrams');
  }
  const hashes = decodeHashes(b64);
  // An empty list would let every text through while looking configured: fail closed instead.
  if (!hashes.size) throw new Error('the hash list is empty: rebuild it with npm run runs:ngrams');
  return { builtAt, hashes };
}

/** Errors when the list is older than `maxDays`, or claims to be from the future. */
export function checkHashAge(builtAt, maxDays, now = new Date()) {
  const days = (now.getTime() - builtAt.getTime()) / 86_400_000;
  if (days > maxDays) return [`FACTORY_NGRAM_HASHES was built ${Math.floor(days)} days ago (limit ${maxDays}): rebuild it with npm run runs:ngrams`];
  if (days < -1 / 24) return ['FACTORY_NGRAM_HASHES has a build time in the future'];
  return [];
}

export function decodeHashes(b64) {
  const buf = Buffer.from(b64.replace(/\s+/g, ''), 'base64');
  if (buf.length % 8) throw new Error('hash list length is not a multiple of 8 bytes');
  const set = new Set();
  for (let i = 0; i < buf.length; i += 8) set.add(buf.subarray(i, i + 8).toString('hex'));
  return set;
}

/**
 * Pieces of PR text ({ where, text }) that contain a stored gram. Returns only where they are, never the text: the
 * guard's log is public too.
 */
export function findRawText(pieces, key, hashes) {
  const hits = [];
  for (const { where, text } of pieces) {
    if (textGrams(text).some((g) => hashes.has(hashGram(key, g)))) hits.push(where);
  }
  return hits;
}

/** Added lines per file from `git diff -U0` output: [{ where: 'file:line', text }]. */
export function addedLines(diff) {
  const out = [];
  let file = null;
  let line = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('+++ ')) file = l.slice(4).replace(/^b\//, '');
    else if (l.startsWith('@@')) line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
    else if (l.startsWith('+') && file) out.push({ where: `${file}:${line++}`, text: l.slice(1) });
  }
  return out;
}

/** Other open factory PRs that came first: the newer PR waits. */
export function earlierFactoryPrs(number, openPrs, policy) {
  return openPrs
    .filter((p) => p.number < number && isFactoryPr(p, policy))
    .map((p) => p.number)
    .sort((a, b) => a - b);
}

export function isFactoryPr(pr, policy) {
  return pr.labels.some((l) => l.name === policy.label) || policy.authors.includes(pr.user.login);
}
