/**
 * `controla-ai-parser/agent`: the chat agent. Needs the optional peer dependency `ai` (v7); the main entry doesn't.
 */
export {
  createControlaAgent,
  modelSettingsFor,
  MODEL_SETTINGS,
  MAX_STEPS,
  type ControlaAgent,
  type ControlaAgentOptions,
  type ModelSettings,
} from './agent.js';
export {
  createAgentTools,
  LogExpenseInput,
  SummaryInput,
  FindInput,
  TrendInput,
  type AgentTools,
  type Applied,
  type ChatMovement,
  type ControlaTools,
  type FindOutput,
  type FindQuery,
  type LogExpenseResult,
  type ParsedExpense,
  type ParseExpenseResult,
  type OnToolError,
  type SummaryData,
  type SummaryOutput,
  type SummaryQuery,
  type TrendOutput,
  type TrendQuery,
  type TrendTotals,
  type TrendWeek,
  type ToolCallOptions,
  type ToolError,
  type ToolErrorCode,
} from './tools.js';
export { AGENT_INSTRUCTIONS, AGENT_PROMPT_VERSION, agentInstructions } from './instructions.js';
export { createWriteGate, MAX_WRITES, type WriteCheck, type WriteGate, type WriteRejection } from './gate.js';
export { resolvePeriod, resolveWeeks, PERIOD_PRESETS, MIN_WEEKS, MAX_WEEKS, DEFAULT_WEEKS, type Period, type PeriodPreset, type ResolvedPeriod, type Week } from './period.js';
export { formatMoney, formatPct } from './format.js';
export { numbersIn, ungrounded } from './grounding.js';
export { extractAmounts, findAmounts } from '../amounts.js';
