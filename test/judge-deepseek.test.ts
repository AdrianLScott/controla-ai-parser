import { describe, expect, it } from 'vitest';
import { deepseekCostUsd, deepseekJudgeCompleter, JudgeProviderError } from '../src/judge-deepseek.js';

const answer = (content: string | null, extra: Record<string, unknown> = {}) =>
  new Response(JSON.stringify({ model: 'deepseek-flash', usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [{ message: { content }, ...extra }] }));

/** A fetch that answers from `replies` in order and records each request. */
function fakeFetch(replies: (() => Response | Promise<Response>)[]) {
  const sent: { url: string; init: RequestInit }[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    const next = replies.shift();
    if (!next) throw new Error('no more replies');
    return next();
  }) as typeof fetch;
  return { fetchFn, sent };
}

describe('deepseekJudgeCompleter', () => {
  it('sends system and user in JSON mode with the key, and counts tokens', async () => {
    const { fetchFn, sent } = fakeFetch([() => answer('{"ok":1}')]);
    const usage = { input: 0, output: 0 };
    const complete = deepseekJudgeCompleter({ apiKey: 'sk-test', usage, fetchFn });
    expect(await complete('SYS', 'USER')).toEqual({ content: '{"ok":1}', model: 'deepseek-flash' });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe('https://api.deepseek.com/chat/completions');
    expect((sent[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer sk-test');
    expect(JSON.parse(String(sent[0]!.init.body))).toEqual({
      model: 'deepseek-flash',
      max_tokens: 8000,
      response_format: { type: 'json_object' },
      reasoning_effort: 'high',
      messages: [
        { role: 'system', content: 'SYS' },
        { role: 'user', content: 'USER' },
      ],
    });
    expect(usage).toEqual({ input: 10, output: 5 });
  });

  it('asks once more on a blank answer, then returns what it got', async () => {
    const { fetchFn, sent } = fakeFetch([() => answer(''), () => answer('  ')]);
    expect(await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u')).toEqual({ content: '  ', model: 'deepseek-flash' });
    expect(sent).toHaveLength(2);
  });

  it('an answer cut at the token limit counts as blank', async () => {
    const { fetchFn } = fakeFetch([() => answer('{"trunc', { finish_reason: 'length' }), () => answer('{"ok":1}')]);
    expect((await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u')) as { content: string }).toMatchObject({ content: '{"ok":1}' });
  });

  it('retries a 429/5xx once, then throws the status only', async () => {
    const { fetchFn, sent } = fakeFetch([() => new Response('echo: tacos 120', { status: 429 }), () => new Response('echo: tacos 120', { status: 503 })]);
    const err = await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JudgeProviderError);
    expect((err as JudgeProviderError).status).toBe(503);
    expect((err as Error).message).not.toContain('tacos');
    expect(sent).toHaveLength(2);
  });

  it('a 5xx then a good answer succeeds', async () => {
    const { fetchFn } = fakeFetch([() => new Response('', { status: 500 }), () => answer('{"ok":1}')]);
    expect(await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u')).toMatchObject({ content: '{"ok":1}' });
  });

  it('other HTTP errors throw at once', async () => {
    const { fetchFn, sent } = fakeFetch([() => new Response('bad key', { status: 401 })]);
    const err = await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u').catch((e: unknown) => e);
    expect((err as JudgeProviderError).status).toBe(401);
    expect(sent).toHaveLength(1);
  });

  it('a dropped connection is retried once, then throws with no status', async () => {
    const drop = () => {
      throw new Error('ECONNRESET tacos 120');
    };
    const { fetchFn, sent } = fakeFetch([drop, drop]);
    const err = await deepseekJudgeCompleter({ apiKey: 'k', fetchFn, retryDelayMs: 0 })('s', 'u').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JudgeProviderError);
    expect((err as JudgeProviderError).status).toBeNull();
    expect((err as Error).message).not.toContain('tacos');
    expect(sent).toHaveLength(2);
  });

  it('passes model and effort', async () => {
    const { fetchFn, sent } = fakeFetch([() => answer('{}')]);
    await deepseekJudgeCompleter({ apiKey: 'k', model: 'deepseek-v4-pro', effort: 'max', fetchFn })('s', 'u');
    expect(JSON.parse(String(sent[0]!.init.body))).toMatchObject({ model: 'deepseek-v4-pro', reasoning_effort: 'max' });
  });
});

describe('deepseekCostUsd', () => {
  it('prices known models, null otherwise', () => {
    expect(deepseekCostUsd('deepseek-flash', { input: 1_000_000, output: 1_000_000 })).toBeCloseTo(1.5);
    expect(deepseekCostUsd('other', { input: 1, output: 1 })).toBeNull();
  });
});
