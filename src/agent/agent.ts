import { isStepCount, ToolLoopAgent, type LanguageModel } from 'ai';
import { findAmounts } from '../amounts.js';
import { createWriteGate } from './gate.js';
import { agentInstructions } from './instructions.js';
import { createAgentTools, type ControlaTools, type OnToolError } from './tools.js';

/** Tool calls plus the final reply: enough for "log two expenses" or "summary, then list". */
export const MAX_STEPS = 5;

/**
 * Generation settings differ by model family: reasoning models reject `temperature`, and their hidden reasoning counts
 * against the output cap, so a low cap gives empty replies.
 */
export interface ModelSettings {
  temperature?: number;
  maxOutputTokens: number;
  providerOptions?: Record<string, Record<string, string | number | boolean>>;
}

export const MODEL_SETTINGS = {
  standard: { temperature: 0, maxOutputTokens: 400 },
  /** gpt-5 family: the only one that takes 'minimal'. */
  reasoning: { maxOutputTokens: 2000, providerOptions: { openai: { reasoningEffort: 'minimal' } } },
  /** o1/o3/o4: 'low' is their lowest effort. */
  reasoningO: { maxOutputTokens: 2000, providerOptions: { openai: { reasoningEffort: 'low' } } },
} satisfies Record<string, ModelSettings>;

/** The preset for an OpenAI model id. `gpt-5-chat-*` isn't a reasoning model. */
export function modelSettingsFor(modelId: string): ModelSettings {
  if (/^o\d/.test(modelId)) return MODEL_SETTINGS.reasoningO;
  if (/^gpt-5/.test(modelId) && !/^gpt-5(\.\d+)?-chat/.test(modelId)) return MODEL_SETTINGS.reasoning;
  return MODEL_SETTINGS.standard;
}

export interface ControlaAgentOptions {
  model: LanguageModel;
  /** Storage functions, already bound to the request's scope. */
  tools: ControlaTools;
  /** The user's latest message, from the same sanitized history the model sees: the write gate checks against it. */
  latestUserText: string;
  /** The user's local date, `YYYY-MM-DD`. */
  today: string;
  timeZone: string;
  modelSettings?: ModelSettings;
  /** Evals only. */
  evalCanary?: string;
  onToolError?: OnToolError;
}

/** "¿y en transporte?", "y en octubre", "what about food": a question, or a message that continues the one before. */
const FOLLOW_UP = /[?¿]|^\W*(y|e|and|pero|but|what about|how about|qu[eé] tal|ahora|now)\s/i;

/** A per-request agent: the write gate counts saves for this one message. */
export function createControlaAgent(o: ControlaAgentOptions) {
  const settings: ModelSettings = o.modelSettings ?? MODEL_SETTINGS.standard;
  const tools = createAgentTools({ impl: o.tools, gate: createWriteGate(o.latestUserText), today: o.today, latestUserText: o.latestUserText, onError: o.onToolError });
  const { nothing_to_log: _, ...usual } = tools;
  const usualTools = Object.keys(usual) as (keyof typeof usual)[];
  // The model sees earlier saves only as text ("He registrado…"), so after a few it copies the sentence and skips the save. A message
  // with an amount therefore can't be answered before a tool call: the save, a question's tool, or nothing_to_log.
  const hasAmount = findAmounts(o.latestUserText).length > 0;
  // The same happens with answers: after "En noviembre gastaste…", "¿y en transporte?" can get a made-up amount in that shape.
  const followsUp = FOLLOW_UP.test(o.latestUserText);
  return new ToolLoopAgent({
    model: o.model,
    instructions: agentInstructions({ today: o.today, timeZone: o.timeZone, evalCanary: o.evalCanary }),
    tools,
    stopWhen: isStepCount(MAX_STEPS),
    // The last step can't call tools, so the loop always ends with a reply instead of an empty message.
    prepareStep: ({ stepNumber, messages }) => {
      if (stepNumber === 0 && (hasAmount || (followsUp && messages.some((m) => m.role === 'assistant')))) return { toolChoice: 'required' };
      return { activeTools: usualTools, ...(stepNumber >= MAX_STEPS - 1 ? { toolChoice: 'none' as const } : {}) };
    },
    ...(settings.temperature !== undefined ? { temperature: settings.temperature } : {}),
    maxOutputTokens: settings.maxOutputTokens,
    ...(settings.providerOptions ? { providerOptions: settings.providerOptions } : {}),
  });
}

export type ControlaAgent = ReturnType<typeof createControlaAgent>;
