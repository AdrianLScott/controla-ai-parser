/**
 * The judge's default model call: DeepSeek through its OpenAI-compatible chat API, in JSON mode (no JSON Schema: the
 * answer is checked by `JudgeAnswerSchema` anyway). Used by the judge calibration and by callers that judge real runs,
 * so the request shape, retries and prices live in one place.
 *
 * Plain `fetch`, no SDK. Errors carry a status or a reason only, never the response body (it can echo the request,
 * which holds the user's note).
 */
import type { JudgeCompleter } from './judge.js';

export const DEEPSEEK_JUDGE_MODEL = 'deepseek-flash';
const DEEPSEEK_URL = 'https://api.deepseek.com/chat/completions';

/** DeepSeek's reasoning effort: it takes low, high or max (it maps medium and xhigh to high). */
export type DeepSeekEffort = 'low' | 'high' | 'max';

/** Token counts, added to across calls. */
export interface JudgeUsage {
  input: number;
  output: number;
}

/** The provider failed: an HTTP status (429, 5xx, 401…), or no answer at all (`status` null). Never the body. */
export class JudgeProviderError extends Error {
  readonly status: number | null;
  constructor(status: number | null) {
    super(status === null ? 'judge provider unreachable' : `judge provider answered ${status}`);
    this.name = 'JudgeProviderError';
    this.status = status;
  }
}

export interface DeepSeekJudgeOptions {
  apiKey: string;
  /** Default {@link DEEPSEEK_JUDGE_MODEL}. */
  model?: string;
  /** Default `high`, as calibrated. */
  effort?: DeepSeekEffort;
  /** Token counts are added here. */
  usage?: JudgeUsage;
  /** Per request; default 120 s. */
  timeoutMs?: number;
  /** Wait before the one retry of a 429/5xx or a dropped connection; default 2 s. */
  retryDelayMs?: number;
  /** For tests. */
  fetchFn?: typeof fetch;
}

/**
 * A {@link JudgeCompleter} on DeepSeek. Asks once more when the answer is blank (JSON mode can return blank content
 * when the model's JSON was invalid), or when the connection drops or the API answers 429/5xx; then gives up with
 * {@link JudgeProviderError}. Other HTTP errors (401, 400…) throw at once. An answer cut off at the token limit comes
 * back blank, so `judgeParse` scores it as `invalid_json`.
 */
export function deepseekJudgeCompleter(opts: DeepSeekJudgeOptions): JudgeCompleter {
  const fetchFn = opts.fetchFn ?? fetch;
  const model = opts.model ?? DEEPSEEK_JUDGE_MODEL;
  const retryDelayMs = opts.retryDelayMs ?? 2000;
  return async (system, user) => {
    for (let attempt = 0; ; attempt++) {
      const last = attempt === 1;
      let res: Response;
      try {
        res = await fetchFn(DEEPSEEK_URL, {
          method: 'POST',
          headers: { authorization: `Bearer ${opts.apiKey}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            model,
            max_tokens: 8000,
            response_format: { type: 'json_object' },
            reasoning_effort: opts.effort ?? 'high',
            messages: [
              { role: 'system', content: system },
              { role: 'user', content: user },
            ],
          }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 120_000),
        });
      } catch {
        if (last) throw new JudgeProviderError(null);
        await sleep(retryDelayMs);
        continue;
      }
      if (!res.ok) {
        if (last || !(res.status === 429 || res.status >= 500)) throw new JudgeProviderError(res.status);
        await sleep(retryDelayMs);
        continue;
      }
      let body: {
        model?: string;
        usage?: { prompt_tokens?: number; completion_tokens?: number };
        choices?: { message?: { content?: string | null }; finish_reason?: string }[];
      };
      try {
        body = (await res.json()) as typeof body;
      } catch {
        if (last) throw new JudgeProviderError(null);
        continue;
      }
      if (opts.usage) {
        opts.usage.input += body.usage?.prompt_tokens ?? 0;
        opts.usage.output += body.usage?.completion_tokens ?? 0;
      }
      const choice = body.choices?.[0];
      const content = choice?.finish_reason === 'length' ? '' : (choice?.message?.content ?? '');
      if (content.trim() || last) return { content, ...(body.model ? { model: body.model } : {}) };
    }
  };
}

/** USD per million tokens [input, output]: DeepSeek's peak rates on cache misses (off-peak is half), an upper bound. */
export const DEEPSEEK_PRICES: Record<string, [number, number]> = {
  'deepseek-flash': [0.3, 1.2],
  'deepseek-v4-pro': [1.32, 3.96],
};

/** Upper-bound cost in USD of `usage` on a DeepSeek model, or null for a model without a price. */
export function deepseekCostUsd(model: string, usage: JudgeUsage): number | null {
  const price = DEEPSEEK_PRICES[model];
  return price ? (usage.input * price[0] + usage.output * price[1]) / 1e6 : null;
}

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}
