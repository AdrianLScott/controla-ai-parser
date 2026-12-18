#!/usr/bin/env node
/**
 * CI guard for factory PRs (label `factory`, or opened by an author in .github/factory/policy.json).
 *
 *   node scripts/factory/guard.mjs             # full check (factory-guard.yml)
 *   node scripts/factory/guard.mjs --offline   # paths and contents only, no API, no secrets (factory-evals.yml)
 *
 * --offline also fails on any path outside rung 1 (data only: eval cases and threshold numbers), because
 * factory-evals.yml runs the PR's code with OPENAI_API_KEY next. Code rungs need a reviewed way to run evals first.
 *
 * Runs from a checkout of the BASE branch, so the policy and this script are the base's, never the PR's; the PR's
 * commit is only read with git, never executed. Env: BASE_SHA, HEAD_SHA, and for the full check PR_NUMBER,
 * GITHUB_REPOSITORY, GITHUB_TOKEN, FACTORY_NGRAM_KEY, FACTORY_NGRAM_HASHES.
 *
 * A PR that isn't a factory PR passes at once. A factory PR fails when:
 * - it touches a path outside its rung's allowlist, or deletes or renames one;
 * - it changes anything but numbers in src/thresholds.ts, or removes or edits an existing case in evals/cases.json;
 * - another factory PR opened before it is still open (one at a time);
 * - its title, body, commit messages, new cases or added lines contain a real user input (keyed n-gram hashes);
 *   with no key or hash list configured, or a list older than policy.hashesMaxAgeDays, it fails closed.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import {
  addedLines,
  checkCases,
  checkHashAge,
  checkPaths,
  keySafePaths,
  earlierFactoryPrs,
  findRawText,
  isFactoryPr,
  onlyNumbersChanged,
  parseHashList,
} from './lib.mjs';

const offline = process.argv.includes('--offline');
const policy = JSON.parse(readFileSync(new URL('../../.github/factory/policy.json', import.meta.url), 'utf8'));
const env = (name) => {
  const v = process.env[name];
  if (!v) fail([`${name} is not set`]);
  return v;
};
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function report(title, lines) {
  const text = [`### ${title}`, ...lines.map((l) => `- ${l}`)].join('\n');
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
}

function fail(errors) {
  report('Factory guard: failed', errors);
  process.exit(1);
}

async function api(path) {
  const res = await fetch(`https://api.github.com/repos/${env('GITHUB_REPOSITORY')}${path}`, {
    headers: { authorization: `Bearer ${env('GITHUB_TOKEN')}`, accept: 'application/vnd.github+json' },
  });
  if (!res.ok) fail([`GitHub API ${path}: ${res.status}`]);
  return res.json();
}

const head = env('HEAD_SHA');
const base = git('merge-base', env('BASE_SHA'), head).trim();

let pr = null;
if (!offline) {
  pr = await api(`/pulls/${env('PR_NUMBER')}`);
  if (!isFactoryPr(pr, policy)) {
    report('Factory guard: not a factory PR', ['nothing to check']);
    process.exit(0);
  }
}

const errors = [];
if (pr && !pr.labels.some((l) => l.name === policy.label)) errors.push(`factory PRs must carry the label ${policy.label}`);

// Paths.
const changes = git('diff', '--name-status', '--no-renames', base, head)
  .split('\n')
  .filter(Boolean)
  .map((l) => {
    const [status, path] = l.split('\t');
    return { status, path };
  });
if (!changes.length) errors.push('the PR changes nothing');
errors.push(...checkPaths(changes, policy));
if (offline) errors.push(...keySafePaths(changes, policy));

// Contents.
const show = (sha, path) => git('show', `${sha}:${path}`);
const changed = new Set(changes.filter((c) => c.status === 'M').map((c) => c.path));
let newCases = [];
if (changed.has('src/thresholds.ts') && !onlyNumbersChanged(show(base, 'src/thresholds.ts'), show(head, 'src/thresholds.ts'))) {
  errors.push('src/thresholds.ts: only the numbers may change');
}
if (changed.has('evals/cases.json')) {
  const r = checkCases(show(base, 'evals/cases.json'), show(head, 'evals/cases.json'));
  errors.push(...r.errors);
  newCases = r.added;
}

if (!offline) {
  // One factory PR at a time.
  const open = [];
  for (let page = 1; ; page++) {
    const batch = await api(`/pulls?state=open&per_page=100&page=${page}`);
    open.push(...batch);
    if (batch.length < 100) break;
  }
  const earlier = earlierFactoryPrs(pr.number, open, policy);
  if (earlier.length) errors.push(`factory PR #${earlier[0]} is still open: one factory PR at a time`);

  // No raw user text.
  const key = process.env.FACTORY_NGRAM_KEY;
  const list = process.env.FACTORY_NGRAM_HASHES;
  if (!key || !list) {
    errors.push('FACTORY_NGRAM_KEY or FACTORY_NGRAM_HASHES is not configured: the no-raw-text check fails closed');
  } else {
    let parsed;
    try {
      parsed = parseHashList(list);
    } catch (err) {
      fail([...errors, `FACTORY_NGRAM_HASHES: ${err.message}`]);
    }
    const { builtAt, hashes } = parsed;
    errors.push(...checkHashAge(builtAt, policy.hashesMaxAgeDays ?? 7));
    const pieces = [
      { where: 'PR title', text: pr.title ?? '' },
      { where: 'PR body', text: pr.body ?? '' },
      ...git('log', '--format=%H%x00%B%x01', `${base}..${head}`)
        .split('\x01')
        .filter((s) => s.trim())
        .map((s) => {
          const [sha, msg] = s.trim().split('\x00');
          return { where: `commit ${sha.slice(0, 7)}`, text: msg ?? '' };
        }),
      ...newCases.map((c) => ({ where: `evals/cases.json case ${c.id}`, text: String(c.input ?? '') })),
      // cases.json is checked case by case above, so a reformatted file doesn't flag the existing cases.
      ...addedLines(git('diff', '-U0', '--no-renames', base, head, '--', '.', ':(exclude)evals/cases.json')),
    ];
    const hits = findRawText(pieces, key, hashes);
    if (hits.length) errors.push(...hits.map((w) => `${w}: matches a real user input (text not shown)`));
  }
}

if (errors.length) fail(errors);
report(`Factory guard: passed (rung ${policy.rung}${offline ? ', offline' : ''})`, changes.map((c) => `${c.status} ${c.path}`));
