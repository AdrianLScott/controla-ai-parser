/**
 * Calibrates the judge: runs `judgeParse` over the calibration set (eval cases plus deliberately broken answers, see
 * calibrate.ts) and reports, per field, how often it catches a wrong value and how often it raises a false alarm,
 * with 95% Wilson intervals.
 *
 *   npm run judge:calibrate                          # DeepSeek, deepseek-flash, effort high
 *   npm run judge:calibrate -- --model deepseek-v4-pro --effort max
 *   npm run judge:calibrate -- --provider anthropic  # claude-opus-5-5, effort medium
 *   npm run judge:calibrate -- --only es-date --limit 20
 *
 * Credentials: DEEPSEEK_API_KEY for DeepSeek; an `ant auth login` profile or ANTHROPIC_API_KEY for Anthropic.
 * Only the synthetic eval notes are sent.
 * Results go to evals/results/judge-<timestamp>.json.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { JUDGE_ANSWER_JSON_SCHEMA, JUDGE_PROMPT_VERSION, judgeParse, type JudgeCompleter } from '../../src/judge.js';
import { loadCases } from '../cases.js';
import { buildCalibrationSet, fieldMetrics, metricsTable, type Scored } from './calibrate.js';

const PROVIDERS = {
  // DeepSeek takes low, high or max (it maps medium and xhigh to high); thinking is on by default.
  deepseek: { model: 'deepseek-flash', effort: 'high', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
  anthropic: { model: 'claude-opus-5-5', effort: 'medium', efforts: ['low', 'medium', 'high', 'xhigh', 'max'] },
} as const;
type Provider = keyof typeof PROVIDERS;

const { values } = parseArgs({
  options: {
    provider: { type: 'string', default: 'deepseek' },
    model: { type: 'string' },
    effort: { type: 'string' },
    only: { type: 'string' },
    limit: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
  },
});

if (!(values.provider! in PROVIDERS)) {
  console.error(`--provider must be one of ${Object.keys(PROVIDERS).join(', ')}`);
  process.exit(1);
}
const provider = values.provider as Provider;
const defaults = PROVIDERS[provider];
const effort = (values.effort ?? defaults.effort) as (typeof defaults.efforts)[number];
if (!defaults.efforts.includes(effort)) {
  console.error(`--effort must be one of ${defaults.efforts.join(', ')}`);
  process.exit(1);
}
const concurrency = Number(values.concurrency);
const limit = values.limit === undefined ? Infinity : Number(values.limit);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 16) {
  console.error('--concurrency must be a whole number from 1 to 16');
  process.exit(1);
}
if (limit !== Infinity && (!Number.isInteger(limit) || limit < 1)) {
  console.error('--limit must be a whole number of at least 1');
  process.exit(1);
}

/**
 * USD per million tokens [input, output]. Update when prices change. DeepSeek: peak rates, cache misses (off-peak
 * is half), so its figure is an upper bound.
 */
const PRICES: Record<string, [number, number]> = {
  'claude-opus-5-5': [4, 20],
  'claude-sonnet-5-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'deepseek-flash': [0.3, 1.2],
  'deepseek-v4-pro': [1.32, 3.96],
};

const model = values.model ?? defaults.model;
const usage = { input: 0, output: 0 };

function anthropicCompleter(): JudgeCompleter {
  const client = new Anthropic();
  return async (system, user) => {
    const res = await client.beta.messages.create({
      model,
      max_tokens: 8000,
      // If a safety classifier declines, Anthropic re-runs the request on its recommended fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system,
      output_config: { effort, format: { type: 'json_schema', schema: JUDGE_ANSWER_JSON_SCHEMA } },
      messages: [{ role: 'user', content: user }],
    });
    usage.input += res.usage.input_tokens;
    usage.output += res.usage.output_tokens;
    if (res.stop_reason === 'refusal') throw new Error('refusal');
    if (res.stop_reason === 'max_tokens') throw new Error('max_tokens');
    const content = res.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
    return { content, model: res.model };
  };
}

/** DeepSeek through its OpenAI-compatible API, in JSON mode (no JSON Schema: the answer is checked by Zod anyway). */
function deepseekCompleter(): JudgeCompleter {
  const apiKey = process.env.DEEPSEEK_API_KEY;
  if (!apiKey) {
    console.error('DEEPSEEK_API_KEY is not set (from the workspace root: npm run judge:calibrate)');
    process.exit(1);
  }
  const client = new OpenAI({ apiKey, baseURL: 'https://api.deepseek.com' });
  const reasoning_effort = effort === 'low' ? 'low' : effort === 'max' ? 'max' : 'high';
  return async (system, user) => {
    // JSON mode can return blank content when the model's JSON was invalid, and a connection can drop while the
    // answer is read: either way, ask once more.
    for (let attempt = 0; ; attempt++) {
      let res: OpenAI.Chat.Completions.ChatCompletion;
      try {
        res = await client.chat.completions.create({
          model,
          max_tokens: 8000,
          response_format: { type: 'json_object' },
          // @ts-expect-error DeepSeek accepts "max", which the OpenAI SDK's type doesn't list.
          reasoning_effort,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        });
      } catch (err) {
        if (attempt === 1) throw err;
        continue;
      }
      usage.input += res.usage?.prompt_tokens ?? 0;
      usage.output += res.usage?.completion_tokens ?? 0;
      const choice = res.choices[0];
      if (choice?.finish_reason === 'length') throw new Error('max_tokens');
      const content = choice?.message.content ?? '';
      if (content.trim() || attempt === 1) return { content, model: res.model };
    }
  };
}

const complete = provider === 'deepseek' ? deepseekCompleter() : anthropicCompleter();

const prefixes = values.only?.split(',').map((s) => s.trim()).filter(Boolean);
const items = buildCalibrationSet(loadCases())
  .filter((i) => !prefixes || prefixes.some((p) => i.id.startsWith(p)))
  .slice(0, limit);
if (!items.length) {
  console.error(`No calibration item matches --only ${values.only}`);
  process.exit(1);
}

console.log(`Judging ${items.length} items with ${provider} ${model} (effort ${effort}, judge prompt ${JUDGE_PROMPT_VERSION})…`);
const scored: Scored[] = new Array(items.length);
let next = 0;
let done = 0;
await Promise.all(
  Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      const item = items[i]!;
      try {
        scored[i] = { item, result: await judgeParse(item.run, complete) };
      } catch (err) {
        scored[i] = { item, result: { ok: false, reason: 'error', detail: err instanceof Error ? err.message : String(err) } };
      }
      if (++done % 25 === 0) console.log(`  ${done}/${items.length}`);
    }
  }),
);

const failed = scored.filter((s) => !s.result.ok);
const main = scored.filter((s) => !s.item.hard);
const hard = scored.filter((s) => s.item.hard);

console.log(`\n## Judge calibration\n`);
console.log(`- model: ${provider} ${model}, effort ${effort}, judge prompt ${JUDGE_PROMPT_VERSION}`);
console.log(`- items: ${items.length} (${hard.length} from hard cases, scored apart); unusable answers: ${failed.length}`);
console.log(`- amounts are decided in code unless the note has several numbers\n`);
console.log(`### Main cases\n\n${metricsTable(fieldMetrics(main))}\n`);
if (hard.length) console.log(`### Hard cases (debatable truth)\n\n${metricsTable(fieldMetrics(hard))}\n`);

// Mistakes by id only (ids are synthetic eval cases, safe to show).
const misses = main.filter(
  (s) =>
    s.result.ok &&
    Object.entries(s.item.truth).some(([f, wrong]) => {
      const v = s.result.ok ? s.result.fields[f as keyof typeof s.item.truth]?.verdict : undefined;
      return (wrong && v === 'correct') || (!wrong && v === 'wrong');
    }),
);
if (misses.length) {
  console.log('### Judge mistakes (main cases)\n');
  for (const s of misses) {
    if (!s.result.ok) continue;
    const bits = Object.entries(s.item.truth).flatMap(([f, wrong]) => {
      const v = s.result.ok ? s.result.fields[f as keyof typeof s.item.truth]?.verdict : undefined;
      if (wrong && v === 'correct') return [`missed ${f}`];
      if (!wrong && v === 'wrong') return [`false alarm on ${f}`];
      return [];
    });
    console.log(`- ${s.item.id}: ${bits.join(', ')}`);
  }
  console.log();
}
for (const s of failed) console.log(`- unusable: ${s.item.id}: ${!s.result.ok ? s.result.reason : ''}`);

const price = PRICES[model];
const cost = price ? (usage.input * price[0] + usage.output * price[1]) / 1e6 : undefined;
console.log(
  `\nTokens: ${usage.input} in, ${usage.output} out${cost !== undefined ? ` ≈ $${cost.toFixed(2)} ($${(cost / items.length).toFixed(4)} per judged run)` : ''}`,
);

mkdirSync(new URL('../results/', import.meta.url), { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
writeFileSync(
  new URL(`../results/judge-${stamp}.json`, import.meta.url),
  JSON.stringify({ provider, model, effort, judge_prompt: JUDGE_PROMPT_VERSION, usage, metrics: { main: fieldMetrics(main), hard: fieldMetrics(hard) }, scored }, null, 2),
);
