/**
 * The factory's builder: turns the analyst's accepted findings into a draft PR. Plain code, no AI model.
 *
 *   npm run factory:build -- --findings DIR/accepted.json [--dry-run | --rehearsal]
 *
 * `result.json` must sit next to the findings. A smoke run (made-up data) only allows --dry-run or --rehearsal.
 *
 * It re-checks every finding, keeps a new eval case only if the current parser fails it in at least 3 of 5 runs, adds
 * the kept cases to evals/cases.json tagged `hard` + `factory` (reported, not gated) and applies threshold numbers.
 * The repo is public, so anything sent to GitHub is published: the commit is created through the API, only after the
 * guard's own checks (paths, contents, no real user text) have passed here. CI runs them again.
 *
 * Env: OPENAI_API_KEY; to publish also FACTORY_APP_ID, FACTORY_APP_PRIVATE_KEY, FACTORY_NGRAM_KEY and the hash list
 * file that `runs:ngrams` writes (FACTORY_NGRAM_FILE, default ~/.config/controla-factory/ngram-hashes).
 */
import { execFileSync } from 'node:child_process';
import { createSign } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import OpenAI from 'openai';
import { z } from 'zod';
import { EvalCaseSchema, todayFor, type EvalCase } from '../../evals/cases.js';
import { fieldInstances, scoreCase, CHECKED_FIELDS, type FieldInstance } from '../../evals/score.js';
import { openAICompleter, parseSpend, type ParseResult } from '../../src/parse.js';
import { PROMPT_VERSION } from '../../src/prompt.js';
import { CATEGORIES, PAYMENT_METHODS } from '../../src/schema.js';
import {
  checkCases,
  checkHashAge,
  checkPaths,
  findRawText,
  isFactoryPr,
  onlyNumbersChanged,
  parseHashList,
  words,
  type Policy,
} from './lib.mjs';

export const RUNS = 5;
export const MIN_FAILS = 3;
const MIN_N = 20;
const MODEL = 'gpt-4o-mini';
const REPO = 'AdrianLScott/controla-ai-parser';
const CASES = 'evals/cases.json';
const THRESHOLDS_FILE = 'src/thresholds.ts';

// The same limits as the analyst's side (controla-be, src/factory/findings.ts), checked again: the file crossed from a
// zone that reads real user text, and its case ids and inputs end up public.
const CASE_CHARS = /^[\p{L}\p{N} .,$%'/()¿?¡!-]+$/u;
const LINK = /\p{L}\.\p{L}{2}/u;
const INSTRUCTION_WORDS =
  /\b(ignore|ignora|instruc\w*|prompt|system|sistema|assistant|asistente|previous|anterior(es)?|override|tool|json|developer|claude|anthropic|openai|finding|hallazgo)\b/iu;
const TAGS = [
  'ambiguous', 'currency', 'date', 'decimals', 'defaults', 'en', 'es', 'factory', 'foreign-currency', 'format',
  'hallucination', 'hard', 'inference', 'misheard', 'missing-amount', 'noise', 'not-expense', 'planned', 'tricky', 'words',
] as const;

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const CaseSchema = z.strictObject({
  id: z.string().regex(/^factory-[a-z0-9-]{3,60}$/),
  input: z
    .string()
    .min(1)
    .max(120)
    .regex(CASE_CHARS)
    .refine((s) => !LINK.test(s) && !INSTRUCTION_WORDS.test(s), 'links and instruction words are not allowed'),
  tags: z.array(z.enum(TAGS)).min(1).max(6),
  today: isoDate.optional(),
  expect: z.union([
    z.strictObject({ reject: z.literal(true) }),
    z.strictObject({
      amount: z.number().int().nonnegative().max(100_000_000),
      category: z.enum(CATEGORIES),
      payment_method: z.enum(PAYMENT_METHODS),
      date: isoDate.optional(),
    }),
  ]),
});
const cases = (min: number) => z.array(CaseSchema).min(min).max(10);
const FindingSchema = z.strictObject({
  id: z.string().regex(/^f-[a-z0-9-]{1,40}$/),
  hypothesis: z.string().regex(/^h-\d{1,6}$/),
  prompt_version: z.string().regex(/^v\d{1,4}$/),
  model: z.string().regex(/^[a-z0-9][a-z0-9.:-]{0,59}$/),
  metric: z.enum(['rejected', 'deleted_after_save', 'corrected', 'review_missed', 'judge_wrong']),
  field: z.enum(['amount', 'category', 'payment_method', 'description', 'date']).nullable(),
  n: z.number().int().min(MIN_N).max(1_000_000),
  k: z.number().int().min(1),
  rate: z.number().min(0).max(1),
  ci: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1)]),
  /** Never leaves this machine. */
  run_ids: z.array(z.string().uuid()).min(1).max(500),
  change: z.discriminatedUnion('type', [
    z.strictObject({ type: z.literal('needs_decision'), cases: cases(1) }),
    z.strictObject({ type: z.literal('add_eval_cases'), cases: cases(1) }),
    z.strictObject({
      type: z.literal('set_threshold'),
      field: z.enum(CHECKED_FIELDS),
      value: z.number().min(0.01).max(0.99),
      cases: cases(0),
    }),
  ]),
});
const FindingsSchema = z
  .array(FindingSchema.refine((f) => f.k <= f.n && Math.abs(f.rate - f.k / f.n) < 1e-6, 'counts do not match the rate'))
  .max(5);
type Finding = z.infer<typeof FindingSchema>;
type NewCase = z.infer<typeof CaseSchema>;

export interface PullRequest {
  number: number;
  labels: { name: string }[];
  user: { login: string };
  head: { ref: string };
}

export interface Publication {
  baseSha: string;
  branch: string;
  files: { path: string; content: string }[];
  message: string;
  title: string;
  body: string;
  label: string;
}

export interface GitHub {
  openPrs(): Promise<PullRequest[]>;
  mainSha(): Promise<string>;
  /** Creates the branch, the commit and a draft PR with the label; returns its URL. The only call that writes. */
  publish(p: Publication): Promise<string>;
}

export interface BuildDeps {
  /** The parsed accepted.json and result.json. */
  findings: unknown;
  smoke: boolean;
  dryRun: boolean;
  rehearsal: boolean;
  policy: Policy;
  casesText: string;
  thresholdsText: string;
  /** The local checkout: publishing needs a clean tree at the remote main, so the parser tested is the current one. */
  checkout: { sha: string; clean: boolean };
  parse(input: string, today: string): Promise<ParseResult>;
  github: GitHub;
  /** The guard's key and hash list; null when either is missing. */
  ngrams: { key: string; list: string } | null;
  /** Runs the repo's tests with these file contents in place. */
  runTests(files: { path: string; content: string }[]): boolean;
  log(line: string): void;
  now?: Date;
}

export type BuildResult =
  | { status: 'nothing' }
  | { status: 'dry_run'; publication: Publication }
  | { status: 'published'; url: string };

export class BuildError extends Error {}
const stop = (message: string): never => {
  throw new BuildError(message);
};

const caseLine = (c: NewCase) => {
  const obj = (o: object): string =>
    `{ ${Object.entries(o)
      .map(([k, v]) => `${JSON.stringify(k)}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : v && typeof v === 'object' ? obj(v) : JSON.stringify(v)}`)
      .join(', ')} }`;
  return `  ${obj(c)}`;
};

/** Appends cases before the closing bracket, so the existing lines stay byte for byte. */
export function appendCases(text: string, added: NewCase[]): string {
  const end = text.lastIndexOf(']');
  return `${text.slice(0, end).trimEnd()},\n${added.map(caseLine).join(',\n')}\n]\n`;
}

/** Replaces one field's number in DEFAULT_REVIEW_BELOW. */
export function setThreshold(text: string, field: string, value: number): { text: string; before: number } {
  const line = new RegExp(`^(  ${field}: )(\\d+(?:\\.\\d+)?)(,)$`, 'gm');
  const found = [...text.matchAll(line)];
  if (found.length !== 1) stop(`${THRESHOLDS_FILE}: no single line for ${field}`);
  return { text: text.replace(line, `$1${value}$3`), before: Number(found[0]![2]) };
}

const flagged = (list: FieldInstance[], t: number) => {
  const below = list.filter((i) => i.p < t);
  return {
    falseAlarms: `${below.filter((i) => i.correct).length}/${list.filter((i) => i.correct).length}`,
    caught: `${below.filter((i) => !i.correct).length}/${list.filter((i) => !i.correct).length}`,
  };
};

export async function build(deps: BuildDeps): Promise<BuildResult> {
  const { log, policy, smoke, dryRun, rehearsal } = deps;
  if (smoke && !dryRun && !rehearsal) stop('these findings come from a smoke run (made-up data): use --dry-run or --rehearsal');
  if (!smoke && rehearsal) stop('--rehearsal is only for smoke findings');

  const parsed = FindingsSchema.safeParse(deps.findings);
  // Field paths and codes only: the values came from the untrusted side.
  if (!parsed.success) stop(`accepted.json is not valid: ${parsed.error.issues.map((i) => `${i.path.join('.')} ${i.code}`).join('; ')}`);
  const findings = parsed.data as Finding[];

  if (!dryRun) {
    const open = await deps.github.openPrs();
    const factory = open.find((p) => isFactoryPr(p, policy) || p.head.ref.startsWith('factory/'));
    if (factory) stop(`factory PR #${factory.number} is still open: one factory PR at a time`);
    if (!deps.checkout.clean) stop('the checkout has uncommitted changes');
    if (deps.checkout.sha !== (await deps.github.mainSha())) stop('the checkout is not at the current main: update it first');
    if (!deps.ngrams) stop('no keyed hash list: run npm run runs:ngrams (needs FACTORY_NGRAM_KEY), then try again');
  } else if (!deps.ngrams) {
    log('warning: no keyed hash list, so the no-raw-text check was not run (publishing requires it)');
  }

  const existing = z.array(EvalCaseSchema).parse(JSON.parse(deps.casesText));
  const ids = new Set(existing.map((c) => c.id));
  const inputs = new Set(existing.map((c) => words(c.input).join(' ')));

  const kept: NewCase[] = [];
  const evidence: string[] = [];
  let thresholdsText = deps.thresholdsText;
  const thresholdFields = new Set<string>();
  let instances: FieldInstance[] | null = null;

  for (const f of findings) {
    const name = `${f.metric}${f.field ? ` (${f.field})` : ''}`;
    const summary =
      `**${name}**: ${f.k}/${f.n} runs (${(f.rate * 100).toFixed(1)}%, 95% interval ` +
      `${(f.ci[0] * 100).toFixed(1)}-${(f.ci[1] * 100).toFixed(1)}%), prompt ${f.prompt_version}, model ${f.model}`;
    const change = f.change;

    if (change.type === 'needs_decision') {
      log(`${f.id}: needs_decision, a product question for you (nothing built)`);
      continue;
    }

    if (change.type === 'set_threshold') {
      const value = Math.round(change.value * 100) / 100;
      if (thresholdFields.has(change.field)) continue;
      const next = setThreshold(thresholdsText, change.field, value);
      if (next.before === value) {
        log(`${f.id}: the ${change.field} threshold is already ${value}`);
        continue;
      }
      thresholdFields.add(change.field);
      thresholdsText = next.text;
      // Pass/fail gates don't see thresholds, so show what this one flags over the whole eval set.
      if (!instances) {
        instances = [];
        for (const c of existing as EvalCase[]) instances.push(...fieldInstances(c, await deps.parse(c.input, todayFor(c))));
      }
      const list = instances.filter((i) => i.field === change.field);
      const before = flagged(list, next.before);
      const after = flagged(list, value);
      evidence.push(
        summary,
        `- threshold \`${change.field}\`: ${next.before} → ${value}`,
        `- false alarms ${before.falseAlarms} → ${after.falseAlarms}, wrong values caught ${before.caught} → ${after.caught}`,
        '',
      );
      continue;
    }

    const lines: string[] = [];
    for (const c of change.cases) {
      const input = words(c.input).join(' ');
      if (ids.has(c.id) || inputs.has(input)) {
        log(`${f.id}: ${c.id} dropped, its id or input is already in the eval set`);
        continue;
      }
      let fails = 0;
      for (let i = 0; i < RUNS; i++) {
        if (!scoreCase(c as EvalCase, await deps.parse(c.input, todayFor(c))).pass) fails++;
      }
      const keep = fails >= MIN_FAILS;
      log(`${f.id}: ${c.id} fails ${fails}/${RUNS}, ${keep ? 'kept' : 'dropped'}`);
      if (!keep) continue;
      ids.add(c.id);
      inputs.add(input);
      kept.push({ ...c, tags: [...new Set([...c.tags, 'hard' as const, 'factory' as const])] });
      lines.push(`- \`${c.id}\`: fails ${fails}/${RUNS}`);
    }
    if (lines.length) evidence.push(summary, ...lines, '');
  }

  if (!kept.length && !thresholdFields.size) {
    log('nothing to build: no PR');
    return { status: 'nothing' };
  }

  const casesText = kept.length ? appendCases(deps.casesText, kept) : deps.casesText;
  const files = [
    ...(kept.length ? [{ path: CASES, content: casesText }] : []),
    ...(thresholdFields.size ? [{ path: THRESHOLDS_FILE, content: thresholdsText }] : []),
  ];

  // The guard's checks, before anything leaves this machine.
  const errors = checkPaths(files.map(({ path }) => ({ status: 'M', path })), policy);
  if (kept.length) errors.push(...checkCases(deps.casesText, casesText).errors);
  if (thresholdFields.size && !onlyNumbersChanged(deps.thresholdsText, thresholdsText)) errors.push(`${THRESHOLDS_FILE}: only the numbers may change`);
  if (errors.length) stop(errors.join('; '));

  const what = [
    ...(kept.length ? [`add ${kept.length} eval case${kept.length === 1 ? '' : 's'}`] : []),
    ...(thresholdFields.size ? [`set the ${[...thresholdFields].join(', ')} review threshold${thresholdFields.size === 1 ? '' : 's'}`] : []),
  ].join(', ');
  const title = `factory: ${rehearsal ? '[rehearsal] ' : ''}${what}`;
  const body = [
    ...(rehearsal ? ['**Rehearsal with made-up data. Do not merge.**', ''] : []),
    ...evidence,
    `Cases are made up, tagged \`hard\` (reported, not gated), and were run ${RUNS} times on parser prompt ${PROMPT_VERSION} with ${MODEL}.`,
  ].join('\n');
  const stamp = (deps.now ?? new Date()).toISOString().slice(0, 16).replace(/[-:T]/g, '');
  const publication: Publication = {
    baseSha: deps.checkout.sha,
    branch: `factory/${stamp}`,
    files,
    message: title,
    title,
    body,
    label: policy.label,
  };

  if (deps.ngrams) {
    const { builtAt, hashes } = parseHashList(deps.ngrams.list);
    const old = checkHashAge(builtAt, policy.hashesMaxAgeDays ?? 7);
    if (old.length) stop(old.join('; '));
    const hits = findRawText(
      [
        { where: 'PR title', text: title },
        { where: 'PR body', text: body },
        ...kept.flatMap((c, i) => [
          { where: `new case ${i + 1} id`, text: c.id },
          { where: `new case ${i + 1} input`, text: c.input },
        ]),
      ],
      deps.ngrams.key,
      hashes,
    );
    // Where, never what: a matching id could itself be the user's text.
    if (hits.length) stop(`matches a real user input, nothing published: ${hits.join(', ')}`);
  }

  if (!deps.runTests(files)) stop('the tests fail with these changes: nothing published');

  if (dryRun) return { status: 'dry_run', publication };
  return { status: 'published', url: await deps.github.publish(publication) };
}

/**
 * A GitHub App: a short-lived token is minted only to publish. Reads need none (the repo is public); FACTORY_READ_TOKEN
 * authenticates them where the anonymous rate limit is shared, as on GitHub's runners.
 */
export function githubApp(env: NodeJS.ProcessEnv, request: typeof fetch = fetch): GitHub {
  const api = async (path: string, token?: string, body?: unknown, method = body ? 'POST' : 'GET'): Promise<any> => {
    const auth = token ?? (method === 'GET' ? env.FACTORY_READ_TOKEN : undefined);
    const res = await request(`https://api.github.com${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'factory-builder',
        ...(auth ? { authorization: `Bearer ${auth}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (!res.ok) stop(`GitHub ${method} ${path}: ${res.status}`);
    return res.json();
  };
  const token = async (): Promise<string> => {
    const appId = env.FACTORY_APP_ID ?? stop('FACTORY_APP_ID is not set');
    const key = env.FACTORY_APP_PRIVATE_KEY ?? stop('FACTORY_APP_PRIVATE_KEY is not set');
    const now = Math.floor(Date.now() / 1000);
    const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
    const unsigned = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: now - 60, exp: now + 540, iss: appId })}`;
    const jwt = `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(key, 'base64url')}`;
    const installation = await api(`/repos/${REPO}/installation`, jwt);
    const access = await api(`/app/installations/${installation.id}/access_tokens`, jwt, {
      repositories: [REPO.split('/')[1]],
      permissions: { contents: 'write', pull_requests: 'write' },
    });
    return access.token;
  };
  return {
    async openPrs() {
      const all: PullRequest[] = [];
      for (let page = 1; ; page++) {
        const batch = (await api(`/repos/${REPO}/pulls?state=open&per_page=100&page=${page}`)) as PullRequest[];
        all.push(...batch);
        if (batch.length < 100) return all;
      }
    },
    async mainSha() {
      return (await api(`/repos/${REPO}/git/ref/heads/main`)).object.sha;
    },
    async publish(p) {
      const t = await token();
      const base = await api(`/repos/${REPO}/git/commits/${p.baseSha}`, t);
      const tree = await api(`/repos/${REPO}/git/trees`, t, {
        base_tree: base.tree.sha,
        tree: p.files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
      });
      const commit = await api(`/repos/${REPO}/git/commits`, t, { message: p.message, tree: tree.sha, parents: [p.baseSha] });
      await api(`/repos/${REPO}/git/refs`, t, { ref: `refs/heads/${p.branch}`, sha: commit.sha });
      const pr = await api(`/repos/${REPO}/pulls`, t, { title: p.title, head: p.branch, base: 'main', body: p.body, draft: true });
      try {
        await api(`/repos/${REPO}/issues/${pr.number}/labels`, t, { labels: [p.label] });
      } catch {
        stop(`${pr.html_url} was opened without the label "${p.label}", so CI will not guard it: add the label or close it`);
      }
      return pr.html_url;
    },
  };
}

async function main() {
  const { values } = parseArgs({
    options: { findings: { type: 'string' }, 'dry-run': { type: 'boolean', default: false }, rehearsal: { type: 'boolean', default: false } },
  });
  const path = values.findings ?? stop('usage: npm run factory:build -- --findings DIR/accepted.json [--dry-run | --rehearsal]');
  const root = fileURLToPath(new URL('../../', import.meta.url));
  const read = (p: string) => readFileSync(join(root, p), 'utf8');
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  if (!process.env.OPENAI_API_KEY) stop('OPENAI_API_KEY is not set');

  const complete = openAICompleter(new OpenAI(), MODEL);
  const hashFile = process.env.FACTORY_NGRAM_FILE ?? join(homedir(), '.config', 'controla-factory', 'ngram-hashes');
  const key = process.env.FACTORY_NGRAM_KEY;

  const result = await build({
    findings: JSON.parse(readFileSync(path, 'utf8')),
    smoke: z.object({ smoke: z.boolean() }).parse(JSON.parse(readFileSync(join(dirname(path), 'result.json'), 'utf8'))).smoke,
    dryRun: values['dry-run']!,
    rehearsal: values.rehearsal!,
    policy: JSON.parse(read('.github/factory/policy.json')),
    casesText: read(CASES),
    thresholdsText: read(THRESHOLDS_FILE),
    checkout: { sha: git('rev-parse', 'HEAD'), clean: git('status', '--porcelain') === '' },
    parse: (input, today) => parseSpend(input, complete, { today }),
    github: githubApp(process.env),
    ngrams: key && existsSync(hashFile) ? { key, list: readFileSync(hashFile, 'utf8') } : null,
    runTests(files) {
      const originals = files.map((f) => ({ path: f.path, content: read(f.path) }));
      try {
        for (const f of files) writeFileSync(join(root, f.path), f.content);
        // The tests get no keys.
        execFileSync('npm', ['test'], { cwd: root, stdio: 'inherit', env: { PATH: process.env.PATH, HOME: process.env.HOME } });
        return true;
      } catch {
        return false;
      } finally {
        for (const f of originals) writeFileSync(join(root, f.path), f.content);
      }
    },
    log: (line) => console.log(line),
  });

  if (result.status === 'dry_run') {
    const { title, body, files } = result.publication;
    console.log(`\n--- dry run, nothing published ---\n${title}\n\n${body}\n\nFiles: ${files.map((f) => f.path).join(', ')}`);
    for (const f of files) {
      const before = new Set(read(f.path).split('\n'));
      for (const line of f.content.split('\n')) if (!before.has(line)) console.log(`+ ${line.trim()}`);
    }
  }
  if (result.status === 'published') console.log(`draft PR: ${result.url}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err instanceof BuildError ? `factory:build stopped: ${err.message}` : err);
    process.exit(1);
  });
}
