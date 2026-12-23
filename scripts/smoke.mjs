// Imports the built package through its own export map, as a consumer would: catches a missing subpath or file.
const main = await import('controla-ai-parser');
const agent = await import('controla-ai-parser/agent');
const contract = await import('controla-ai-parser/agent/contract');
const missing = [
  ...['isSummaryOutput', 'isFindOutput', 'isLogExpenseResult', 'isToolError'].filter((k) => typeof contract[k] !== 'function'),
  ...['parseSpend', 'transcribe', 'createWriteGate', 'formatMoney'].filter((k) => typeof main[k] !== 'function'),
  ...['createControlaAgent', 'createAgentTools', 'resolvePeriod', 'modelSettingsFor'].filter((k) => typeof agent[k] !== 'function'),
];
if (missing.length) {
  console.error(`smoke: missing exports ${missing.join(', ')}`);
  process.exit(1);
}
console.log(`smoke: ok (agent prompt v${agent.AGENT_PROMPT_VERSION})`);
