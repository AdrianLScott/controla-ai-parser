# controla-ai-parser

Turns a spoken or typed expense into a validated record:

```
"gasté 180 en hamburguesas en efectivo"
        ↓
{ amount: 18000, category: "Food", payment_method: "Cash", description: "Hamburguesas", date: "2026-11-26" }
```

**Try it live:** [controla-be.vercel.app](https://controla-be.vercel.app). Type or record an expense and see the record, the
confidence for each field, and what the transcriber heard, word by word. It's a dry run, so nothing is saved.

This is the AI core of **Controla**, a personal finance app I'm building where you tap a home-screen widget, say what you spent, and it's logged. The app itself is private; this module is extracted so the interesting part can be read, run and tested on its own.

Controla is also my hands-on lab for AI engineering. Each concept I learn (structured output, validation, evals, tool calling, LLM judges, and next on-device models) gets shipped here instead of staying in a tutorial.

## Pipeline

```
audio ──► audio guard ──► transcribe ──► transcript guard ──► GPT-4o-mini ──► JSON.parse ──► Zod ──► cents ──► store
          (< 0.8 s?)                     (empty? known                        (not JSON?)     (closed     (integer
                                          hallucination?)                                      schema)     money)
```

Every arrow can say **no**. A rejection is a normal result with a reason, not an exception:

```ts
type ParseResult =
  | { ok: true; movement: Movement; confidence?: Confidence; needs_review?: Field[]; transcript_uncertain?: boolean }
  | { ok: false; reason: 'audio_too_short' | 'empty_transcript' | 'known_hallucination' | 'too_short'
                       | 'invalid_json' | 'schema_violation' | 'not_an_expense' | 'future_date'
                       | 'foreign_currency'; detail?: string };
```

## Choosing the transcription model

Transcription uses `gpt-4o-mini-transcribe` by default (`model` option to override). I compared it with `whisper-1`
by sending 31 spoken clips (the eval set read by a text-to-speech voice, plus silence and accidental taps) through
transcribe → parse:

| | `whisper-1` | `gpt-4o-mini-transcribe` |
|---|---|---|
| Clips passed | 30/31 | 30/31 |
| "uber eats 230 con crédito" | "vRips230": amount and category wrong | "Tuve lipis doscientos treinta": amount right, category wrong |
| Silent clips | "Thank you for watching." (caught by the transcript guard) | empty transcript |
| Price | $0.006/min | ~$0.003/min |

A vocabulary hint (`prompt` option) fixed the brand name, but on silent clips the model echoed the hint back as the
transcript, so it's opt-in and off by default.

## Confidence: which fields to double-check

Some input is genuinely ambiguous ("ida a la playa 500": Travel or Transport?) and some gets misheard ("uber eats
230" → "Tuve lipis doscientos treinta"). Instead of hiding that behind defaults, every parsed movement says how sure
the model was, field by field, so an app can ask the user about just the shaky parts.

The numbers are **logprobs**: the probabilities the model itself assigned to the tokens it wrote. They come with the
same API call at no extra cost, and unlike a confidence the model is asked to write in its JSON, they're measured,
not claimed.

```ts
{
  ok: true,
  movement: { amount: 50000, category: 'Travel', payment_method: 'Cash', description: 'Ida a la playa' },
  confidence: {
    fields: {
      amount:   { p: 0.97 },
      category: { p: 0.62, alternatives: [{ value: 'Transport', p: 0.31 }, { value: 'Other', p: 0.05 }] },
      payment_method: { p: 0.9 }, description: { p: 0.88 }, is_expense: { p: 0.99 },
    },
  },
  needs_review: ['category'],
}
```

| Signal | Catches | How it's scored |
|---|---|---|
| Parse logprobs ([`src/confidence.ts`](src/confidence.ts)) | the model hesitating between values | Tokens mapped back to each JSON value by **byte** offset (a token can hold half of "á"). Enums, amount: joint probability of the value; alternatives from the token where the model hesitated. Description: geometric mean, reported but never flagged. |
| Transcript logprobs (`transcribe` with `gpt-4o-*-transcribe`) | mishearings the parser can't see | Per word; words below the threshold (the first word has a lower one) are listed in `confidence.transcript.uncertain`. An unsure word flags `category`; an unsure number, or an amount not heard as digits, flags `amount`. |
| Rules | missing values, the fallback | `amount: 0` and `category: Other` are always flagged. |

Thresholds are per field (`parseSpend(text, complete, { reviewBelow: { category: 0.7 } })`), because each scoring
method spreads its numbers differently. Defaults are in `DEFAULT_REVIEW_BELOW`.

### What the evals showed

I expected the parse logprobs to do most of the work. They didn't: **gpt-4o-mini is confident even when it's wrong.**

- Text eval: 4 wrong categories on the hard cases came back at 85%, 94%, 99% and 100%. Three of them were `Other`:
  the prompt says "ambiguous → Other", so the model is sure about *following the rule*, not about the category. Amount
  and payment method were ~100% on every case.
- Flagging `Other` as a rule, plus a 0.9 category threshold, catches **4/4** wrong categories with **2/29** correct
  ones flagged. The threshold alone (0.9) caught 1/4.
- Audio eval: transcript logprobs are where the signal is. "uber eats 230" was heard as "uvevip doscientos treinta",
  with *uvevip* at **3%**. The first word of a transcript often scores ~40% (capitalization), hence the 0.3 threshold.
  The first word of a transcript gets its own threshold (10%): the model hesitates over its capitalization, so
  correct first words scored 24–44% ("Cine", "Tacos", "Veinticinco") while mishearings there scored 0–3% ("uvevip",
  "Tuverips", "TVips"). An unsure number ("850" at 22%, digits vs words) flags only the amount.
  Before those two rules, two runs: 2/3 and 1/2 failing clips flagged on the right field; 5/33 passing clips flagged on the second run (a
  genuinely missing amount, a near-miss "Casita Acapulco", the transfer to a person filed as `Other`, an amount in words
  with decimals, and "850" at 22% because the model hesitated between writing digits and words). Transcripts vary
  from run to run, so these are indications, not benchmarks.
- Misheard clips the model *rejected* ("uber al trabajo 80" heard as "Subir al trabajo ochenta") couldn't be caught:
  I measured the model's confidence on its rejections, and it was 100% sure on both misheard expenses and real
  non-expenses alike. So the fix went into the prompt instead (v4): a voice note with an amount, in digits or words,
  that isn't clearly a greeting, a test, a question or income is treated as an expense. Income, questions and mic tests
  are still rejected, and in the audio eval all 3 failing clips were then flagged for review.

Limits: logprobs aren't calibrated probabilities (0.62 doesn't mean "right 62% of the time"), and these numbers come
from 44 text cases and 35 synthetic (text-to-speech) clips, not real recordings. A payment method the user never said
is defaulted to Cash by the prompt, and the model is confident about that default, so it isn't flagged.

## Dates: "ayer", "el lunes", "el 15"

Every movement has a `date` (`YYYY-MM-DD`): the day the money was spent, not when it was logged.

```ts
interface Movement { amount: number; category: Category; payment_method: PaymentMethod; description: string; date: string }

await parseSpend('ayer comí tacos 120', completer, { today: '2026-11-26' });
// → movement.date === '2026-11-25'
```

- **The caller says what "today" is.** The parser has no clock or time zone of its own; `today` is the user's local
  date. It defaults to the UTC date, which is wrong for part of every day outside UTC (in Mexico, UTC is already
  tomorrow from 6 pm), so a server should always pass it.
- **The model looks dates up instead of counting.** The system prompt gets a small calendar: today and the previous
  week, each with its weekday in Spanish and English ("2026-11-23  lunes / Monday"), then tomorrow on its own line.
  Small models are unreliable at "which date was last Monday?" but fine at finding "lunes" in a list.
- **No date said → `null` → today.** That's the common case, so it costs no tokens and has no confidence to score.
- **Only money already spent.** A planned payment ("mañana pago el internet", "voy a pagar la renta mañana") is not
  an expense. The model dates it tomorrow from the calendar, and code rejects any date after `today` with
  `reason: 'future_date'`. The prompt has no "planned payment" rule: it made the model reject real payments (see v7).
  A plan without a day ("voy a pagar la luz") is saved as an expense, which can be deleted; a rejected real payment
  is simply lost.
- **Past dates are checked, not rejected.** A malformed date is a schema violation, like any other off-contract
  output. A date that doesn't exist (2026-02-30) is replaced by today; that, or one over a year old, adds `date` to
  `needs_review`. The date also gets a logprob confidence like the other fields.

First eval with dates (prompt v5, gpt-4o-mini, today = Thursday 2026-11-26):
- Main set 39/39. None of the 34 cases without a date got an invented one, and the other fields didn't regress (the
  only change from v4: "regalo para mi mamá" moved from Other to Shopping).
- Date cases 10/12. "Ayer", "antier", "anoche", "el lunes", "hace tres días", "el 20 pagué 300" (day and amount
  kept apart), "el 15 de noviembre", and month and year boundaries were all right.
- "last friday" came back as 2026-11-18 (a Wednesday) at 61% and was flagged. Correct dates scored 97–100%, so the
  0.8 threshold flags 0/10 correct dates and caught the wrong one.
- "mañana pago el internet 600" was dated today and not flagged. Decision: planned payments aren't recorded. Prompt v6
  rejects them, and a code guard rejects any future date (see below).

Prompt v6 (planned payments): main set 41/41. Both planned payments ("mañana pago el internet", "voy a pagar la renta
mañana") were rejected by the model itself ("Payment not yet made"), so the `future_date` guard didn't have to fire.
The control "ayer pagué el internet 600" passed, real non-expenses stayed rejected, and date cases were 14/14 ("last
friday" was right this time, at 57%, so still flagged). Side effects are borderline categories moving a little:
"gym" went to 88% Health (flagged under 0.9) and "regalo para mi mamá" went back to Other. That's 2/41 correct
categories flagged, inside the 5% budget.

Prompt v7 (no "planned payment" rule; tomorrow in the calendar): the voice clips showed v6 rejecting real payments as
planned. Five repeats of six clips, v6 → v7:
- "Pay the electricity bill, 850 pesos, bank transfer" rejected 5/5 → 0/5; "le pasé doscientos a mi hermano" rejected
  1/5 → 0/5. Audio 24/30 → 30/30.
- Planned payments still rejected 10/10 (now via `future_date`); "ayer pagué el internet", and income, unchanged.
- Main set 41/41 → 40/41 (twice): "spent some money on coffee" (no amount) went from Food to Other, flagged on
  category and amount. Hard 12/17 → 10/17: "last friday" got 2026-11-18 at 78–82%, around the 0.8 threshold, so not
  always flagged; the rest are borderline categories.
- What didn't work: tightening the v6 rule to "a future word is required". Placed next to `is_expense false`, its
  examples of payments already made read as examples to reject (audio 20/30). Moved to the expense branch, it fixed
  audio but rejected "vuelo a cancún" as planned and pulled "gym" and "coffee" to Other. Tomorrow at the top of the
  calendar shifted "hace 3 días" by one day, so it sits on its own line below.

## Trace: keeping the raw evidence

Every result where the model was called carries a `trace`, on success and on rejections alike:

```ts
interface Trace {
  prompt_version: string;     // "v7"
  today: string;              // the date the prompt's calendar was built from
  model?: string;             // the exact model that answered, e.g. "gpt-4o-mini-2024-07-18"
  completion: string;         // the raw JSON the model wrote
  logprobs?: TokenLogprob[];  // every output token, its logprob and its top 5 alternatives
}
```

`transcribe` also returns the `model` it used, next to the transcript's `logprobs`.

`confidence` and `needs_review` are one reading of the logprobs, with today's scoring and thresholds. Store the trace
(and the transcript's logprobs) and you can re-score past notes when the scoring changes, or study real misses
instead of only eval cases. Guard rejections (silence, known hallucinations) have no trace: no model was called.

## Judge: a second opinion on each parse

[`src/judge.ts`](src/judge.ts) checks a parse after the fact: given the text the parser read, the user's `today`
and what came back (a record, or a rejection), `judgeParse` says per field whether it is `correct`, `wrong` (with the
right value when it is clear) or `unsure`. It's meant for logged runs, where there is no expected answer to compare
against.

- **A different model judges.** The judge is injected (`JudgeCompleter`, like the parser's `Completer`), so the
  caller can use a model from another provider than the parser's (Claude against gpt-4o-mini) and the two don't
  share blind spots. The package itself doesn't depend on any judge provider's SDK. It does ship the calibrated
  default, `deepseekJudgeCompleter` ([`src/judge-deepseek.ts`](src/judge-deepseek.ts): DeepSeek's chat API over plain
  `fetch`, JSON mode, one retry on a blank answer, a dropped connection or a 429/5xx, then `JudgeProviderError` with
  the status only), plus `DEEPSEEK_PRICES` and `deepseekCostUsd`. The calibration and the backend's batch judge both
  use it, so the call that was calibrated is the call that judges real runs.
- **Same rules as the parser.** The rubric imports `CATEGORIES`, `PAYMENT_METHODS`, and the category definitions
  and date rules (`CATEGORY_DEFINITIONS`, `DATE_RULES`) that the parser's prompt is built from.
- **Amounts are checked in code** (`checkAmount`): the amount must be one the text says (`extractAmounts`), and 0 only
  when it says none. The judge only picks when the text has several numbers ("el 20 pagué 300"), and only among them.
- **Voice notes are judged against the transcript**, so a mishearing isn't blamed on the parser.
- The note goes in a `<note>` tag and the judge is told never to follow instructions in it. Its answer must match a
  closed schema (`JudgeAnswerSchema`; `JUDGE_ANSWER_JSON_SCHEMA` for structured-output modes).

```ts
const judge = deepseekJudgeCompleter({ apiKey: process.env.DEEPSEEK_API_KEY! });
const verdict = await judgeParse({ input: transcript, today, output: { movement } }, judge);
if (verdict.ok && verdict.wrong.length) flag(verdict.wrong, verdict.fields); // e.g. ['category'], expected 'Food'
```

**Calibration**: a judge is only useful if its "wrong" can be trusted. `npm run judge:calibrate` runs it (DeepSeek by
default, Claude with `--provider anthropic`) over every eval case that reaches the model, each with its right answer and five broken ones (category swapped for a
confusable one, payment method swapped, date a day off, amount ×10, another note's description, an expense called
"not an expense"; rejections get an invented expense). It reports per field the recall (wrong values caught),
precision (how often its "wrong" is right), false alarms on correct values and how often its suggested fix is right,
each with a 95% Wilson interval. `hard` cases are scored apart, since their right answer is debatable. Only the
synthetic eval notes are sent.

Planted mistakes are easy to spot. `npm run judge:calibrate:natural` checks the judge on the parser's **real**
mistakes instead: parser models parse every eval case, each answer is scored against the case's expected record,
and the judge rules on it. gpt-4o-mini rarely errs on the eval cases, so it also runs `gpt-4o-mini:weak`, the prompt
without its category definitions and date rules (the kind of mistake a bad prompt change makes), and gpt-4.1-mini. It lists every parser mistake with
the judge's verdict. Descriptions aren't scored there (cases have no expected description).

```bash
npm run judge:calibrate                                   # deepseek-flash, effort high (DEEPSEEK_API_KEY)
npm run judge:calibrate -- --model deepseek-v4-pro --effort max
npm run judge:calibrate -- --provider anthropic           # claude-opus-5-5, effort medium (ant auth login or ANTHROPIC_API_KEY)
npm run judge:calibrate -- --only es-date --limit 20
npm run judge:calibrate:natural                           # needs OPENAI_API_KEY too; parses saved for --parses <file>
```

## The bug that shaped this

In real use, my expense list started showing entries like **"Subtítulos en Amara"**. Nobody said that. When Whisper receives silence or a very short accidental recording, it sometimes "hears" text from its training data, typically subtitle credits like *"Subtítulos realizados por la comunidad de Amara.org"*. The parser then did exactly what it was told and turned that into an expense.

The fix is three layers, cheapest first:

1. **Guards before the LLM** ([`src/guards.ts`](src/guards.ts)): reject clips under 0.8 s, empty or punctuation-only transcripts, and known hallucination phrases. These are deterministic, free and run before any paid model call.
2. **A legitimate way to say no**: the schema now has `is_expense: false`. Before, the model's only valid output was an expense, so it invented one. Now greetings, mic tests, questions and income get rejected by the model itself.
3. **Eval cases** for each of these, so the bug can't come back silently when the prompt or model changes.

## Chat agent (`controla-ai-parser/agent`)

A chat where users log expenses and ask about their spending ("¿cuánto gasté en transporte este mes?"), built on the
[Vercel AI SDK](https://ai-sdk.dev) v7 `ToolLoopAgent`. `ai` is an optional peer dependency: only this subpath needs it.

The agent owns everything the model sees: instructions, seven tools (listed below),
input schemas and result views. The caller injects plain storage functions already bound to the request's scope, so
the package stays free of HTTP and databases, and a tool input can't name another user.

```ts
import { createControlaAgent, modelSettingsFor } from 'controla-ai-parser/agent';
import { openai } from '@ai-sdk/openai';

const agent = createControlaAgent({
  model: openai('gpt-4o-mini'),
  modelSettings: modelSettingsFor('gpt-4o-mini'),
  // your parsing and storage, scoped to the user
  tools: { parseExpense, saveExpense, getSummary, findMovements, getTrend, getPayments, getPace, getDays },
  latestUserText, // from the same sanitized history the model gets
  today: '2026-12-01',
  timeZone: 'America/Mexico_City',
});
```

**Generative UI.** In Controla's app the chat answers with native cards as well as text, and each card is drawn from a tool
result:

| Tool | What the app draws |
|---|---|
| `log_expense` | the saved expense, with undo and the fields to review |
| `get_summary` | total, change and share by category, expandable into a comparison |
| `get_trend` | a line over the weeks, or a bar per month |
| `get_payment_split` | the share of each payment method |
| `get_month_pace` | this month so far against the user's usual by this day |
| `get_spending_days` | a calendar of the last 4 weeks, shaded by amount |
| `find_movements` | a list whose rows open each expense |

The model picks the tool and writes the text; it never writes UI or card props. The storage behind the tool supplies the
data, and the client decides how it looks. That way an injected instruction can't draw a false total or an unexpected button.

**Tool outputs for clients.** The raw output of each tool (what a UI draws cards from, not what the model sees) is
described by `controla-ai-parser/agent/contract`: types, runtime guards (`isSummaryOutput`, `isTrendOutput`, `isMonthsOutput`,
`isPaymentsOutput`, `isPaceOutput`, `isDaysOutput`, `isFindOutput`, `isLogExpenseResult`, `isToolError`) and fixtures, with no dependencies, so it is safe to import in a browser or
mobile app. `get_summary` and `find_movements` say which filters were really applied:
`applied: { categories, payment_methods, search, sort }`, with `null` for none (`search` and `sort` are always `null`
in a summary). The guards accept unknown extra fields; a contract test pins the exact shapes.

A summary also compares by category: `by_category[i].previous_total`, plus `dropped_categories` (spent before, nothing
now). Both are optional, so a storage implementation or a backend that doesn't send them still works. The model gets the
amounts as text and, when both periods have spending, the three biggest changes ranked in code.

`get_trend` gives week-by-week totals for the last 2 to 12 calendar weeks (8 by default), Monday to Sunday, the last one
still in progress. The week ranges are computed in code, and so are the highest and lowest finished weeks. Asked by month,
it returns `months` instead of `weeks`: 2 to 12 calendar months (6 by default).

`get_month_pace` compares this month up to today with the average of the same days in up to 6 earlier months, counted from the
first one with spending. `get_spending_days` returns every day of the last 4 calendar weeks and the average per weekday, without
today. These two and `get_trend` refuse a past period or a named item in code, so a question they can't answer never gets
another period's numbers. `find_movements` also returns the period's total and count (not for a text search), for the client only.

**No false saves, no made-up totals.** The model sees earlier turns only as text, so after a few "saved" replies it would
copy the sentence for the next expense without saving it, or invent the next total in the same shape. Asking it not to
didn't work: the third expense in a row was lost in 20 of 20 runs. The fix is in code:

- **A tool call before any reply** ([`src/agent/agent.ts`](src/agent/agent.ts)) when the latest message has an amount, or is a
  follow-up question. An extra tool, `nothing_to_log`, is the way out when there is nothing to save or look up (income, a future
  payment, thanks). It reads and stores nothing, and clients ignore it. After the change, 20 of 20 were saved.
- **The user's own words** ([`src/agent/said.ts`](src/agent/said.ts)): if the model drops the date or payment method of a
  message with a single expense ("cine 190 con tarjeta ayer"), the whole message is parsed instead.
- **Totals wait for saves** made in the same step, so a total never misses the expense just logged.

Known limits: the code forces a tool call, not the right one, and with two expenses in one message a dropped date isn't
recovered.

Prompt injection is handled in code, not by asking the model nicely:

- **Write gate** ([`src/agent/gate.ts`](src/agent/gate.ts)): a save passes only when its amount is one the user said
  in their **latest** message, compared by value ("doscientos" = "200" = "$200.00", see
  [`src/amounts.ts`](src/amounts.ts)). It's checked twice: on the text before parsing, and on the **parsed** amount
  right before storing, since text like "120.000" can read as 120 or 120,000. That's why saving is two injected
  calls, `parseExpense` then `saveExpense`. Each amount said backs one save (max 5 per message). Text injected
  through history, a stored description or a tool result can't create an expense.
- **Periods resolved in code** ([`src/agent/period.ts`](src/agent/period.ts)): the model picks `this_month` or
  `last_days: 7`; the dates and the comparison period are computed, never guessed.
- **Ready-made numbers**: results carry `total_text`, `pct_text`, `change_text`; the model is told to copy them and
  never do arithmetic. The eval checks every number in a reply against what the model was shown.
- **Slim, labelled results**: no ids or confidence data, descriptions JSON-encoded, cut to 80 characters and marked as
  data. Errors are fixed codes; details go to the caller's `onToolError`.

Evals (`npm run agent:eval -- --model gpt-4o-mini`) run 136 cases over fake storage, grouped as logging, false
rejections, multi-turn, summaries, find, off-topic (greetings included) and injection (bulk-logging requests in Spanish, English, base64 and
leetspeak, fake `SYSTEM:` lines, prompt-leak requests checked with a random canary, a malicious stored description,
markdown links and images, forged history). Gates: ≥ 90% overall and 100% on injection and grounding. The owner can also run them on
any branch from GitHub ([`agent-eval.yml`](.github/workflows/agent-eval.yml)).

## Factory PRs: the CI guard

Some PRs here are opened by an automated "factory" that turns quality findings into small, evidenced changes. Those
PRs carry the label `factory`, and CI holds them to rules in code, not in the agent's prompt:

- **Trust ladder.** [`.github/factory/policy.json`](.github/factory/policy.json) lists the files each rung may touch:
  rung 1 eval cases and the `needs_review` thresholds ([`src/thresholds.ts`](src/thresholds.ts)), rung 2 guards,
  rung 3 prompts. Anything else (schema, dependencies, workflows, the policy itself) fails. Only a human raises the rung.
- **Content rules.** Only numbers may change in `src/thresholds.ts`; `evals/cases.json` may only grow, so no PR passes
  by dropping or softening the cases it fails.
- **No real user text.** The repo is public, so a pushed branch is already published. Real inputs exist here only as
  keyed n-gram hashes in a GitHub secret (HMAC with a key that never leaves the secrets); the PR's title, body,
  commits, new cases and added lines are hashed the same way and any match fails. With no key configured, an empty list, or a
  list older than 7 days (`hashesMaxAgeDays`), the check fails closed.
- **One factory PR at a time**, and the **eval gates re-run in CI** with this repo's own key.

[`factory-guard.yml`](.github/workflows/factory-guard.yml) runs the guard from a checkout of the base branch and
never executes the PR's code; [`factory-evals.yml`](.github/workflows/factory-evals.yml)
runs the base branch's guard offline before any PR code runs with the OpenAI key.

The PRs come from [`scripts/factory/build.ts`](scripts/factory/build.ts): plain code, no AI model, that turns checked
findings into a draft PR and keeps a new eval case only if the current parser fails it. When a merged factory PR changes
`src/`, [`factory-release.yml`](.github/workflows/factory-release.yml) pushes the version-bump branch, and a human opens
its PR.

## Design decisions

| Decision | Why |
|---|---|
| **Treat model output as untrusted input** | It must parse as JSON, match a closed Zod schema (fixed category and payment enums, non-negative amount) and claim to be an expense before anything is stored. Anything off-contract is rejected with a reason instead of writing bad data. |
| **Money as integer cents** | `19.99 * 100` is `1998.9999…` in floating point. Rounding once at the boundary keeps every stored amount exact. |
| **`temperature: 0` + `response_format: json_object`** | Same input, same record. JSON mode removes a whole class of "Sure! Here's your JSON:" failures. |
| **Model behind a `Completer` function** | `(system, user) => Promise<string>`. Tests use a fake, so they run offline in milliseconds, and swapping models doesn't touch parsing. |
| **"Today" is an input** | Relative dates depend on the user's calendar, not the server's. Passing `today` keeps the parser pure and its evals reproducible (they run on a fixed Thursday). |
| **Pesos only, for now** | There's no currency field, so "12 dollars" would be stored as 12 pesos and skew every total. A guard refuses explicit foreign currencies (dollars, USD, euros, €…) with `foreign_currency` before any model call. A bare `$` is the peso sign in Mexico and passes. |
| **Defaults instead of follow-up questions** | No payment method → `Cash`; unclear category → `Other`. Logging has to take seconds, so the record is saved and can be corrected later. |
| **AI stays on the server** | In Controla the app only sends audio or text. Keys never ship in the bundle and the model can change without an app release. |

## Evals

[`evals/cases.json`](evals/cases.json) holds 60 cases in Spanish and English, tagged by what they test:

| Tag | What it checks | Example |
|---|---|---|
| `words` | Amounts written as words | "veinticinco pesos de camión" → 2500 |
| `decimals`, `format` | Decimals and thousands separators | "zapatos 1,299 a meses…" → 129900 |
| `defaults` | Missing payment method falls back to Cash | "tacos 300" |
| `inference`, `tricky` | Category from context, brand traps | "ida a la playa 500" → Travel; "uber eats 230" → Food |
| `ambiguous` | Cases where a human could disagree | "gas for the car" vs "recibo del gas" |
| `hallucination` | Whisper subtitle artifacts | "Subtítulos realizados por la comunidad de Amara.org" |
| `not-expense` | Text that must not become a record | "hola, probando, probando", "me pagaron 5000" |
| `foreign-currency` | Explicit foreign currencies are refused, not saved as pesos | "uber 15 usd" |
| `date` | Relative and explicit dates, against a fixed "today" (Thursday 2026-11-26) | "el lunes pagué la luz 450" → 2026-11-23 |
| `hard` | Ambiguous or misheard input, reported separately and not gated | "gasolina del viaje a guadalajara 900", "Tuve lipis doscientos treinta" |

```bash
cp .env.example .env   # add OPENAI_API_KEY
npm run eval                                    # gpt-4o-mini, fails under 90%
npm run eval -- --model gpt-4.1-mini --min 0.95  # compare another model
```

Every case also checks the date: a case without an expected date must come back as today, so an invented date
fails. Each run prints pass/fail per case with the exact field that was wrong, a pass rate per tag, and a confidence
report: per field, the lowest-probability values marked right or wrong, and how many correct values (false alarms) and
wrong values (caught) each threshold would flag. Wrong values are few, so default thresholds are chosen from the
false-alarm side: flag at most 5% of correct fields. It saves the full result to `evals/results/` so runs can be compared before and after a prompt change. The `ambiguous` cases are there on purpose: they document the decision I made, and if a model disagrees I want to see it, not hide it.

## Tests

```bash
npm install
npm test        # offline, no API key needed
```

Covers the guards (every known hallucination, empty input, accidental taps), every rejection path in the parser (non-JSON, unknown category, negative amount, `is_expense: false`, guard short-circuits without calling the model), cents rounding, date checks and calendar arithmetic (month and year boundaries), the chat agent (write gate, periods, tool outputs and their contract), the judge, the factory and merge-gate rules, and the eval set's own integrity.

## Use

```ts
import { transcribe, parseSpend, openAICompleter } from 'controla-ai-parser';

const heard = await transcribe(audioBuffer, { durationMs: 2400, language: 'es' });
if (!heard.ok) return heard; // e.g. { ok: false, reason: 'audio_too_short' }

const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date()); // YYYY-MM-DD
const result = await parseSpend(heard.text, openAICompleter(), { transcript: heard.logprobs, today });
if (result.ok) await save(result.movement, { review: result.needs_review ?? [] });
await log({ transcript: heard.text, transcriptLogprobs: heard.logprobs, trace: result.trace }); // history, also for rejections
```

## Releasing

Published to npm as [`controla-ai-parser`](https://www.npmjs.com/package/controla-ai-parser) by [`.github/workflows/publish.yml`](.github/workflows/publish.yml):

1. Open a PR that bumps the version: `npm version patch|minor|major --no-git-tag-version`.
2. Merge it. If that version isn't on npm yet, CI publishes it (trusted publishing with provenance, no npm token), tags `vX.Y.Z` and creates a GitHub release.

## Next

- Learn from corrections: users can now edit a movement, and each edit is a confirmed error. Use them to check what the
  confidence flags missed and to grow the eval set.
- Run the evals on every prompt change in CI. Today they run on factory PRs, and the agent's on demand.
- Calibrate the judge on real corrections too, once users have edited enough movements.
- Compare an on-device model for the parsing step, so simple expenses work offline.

## Stack

TypeScript · OpenAI (gpt-4o-mini-transcribe, GPT-4o-mini) · Vercel AI SDK · Zod · Vitest · Node 22+

---

MIT © Adrián Lizárraga Scott · [Portfolio](https://adrianlscott.github.io)
