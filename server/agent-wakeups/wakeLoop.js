// The wake tool loop, with no model or tool imports so it can be tested on its own.
// modelLoop.js passes in how to ask the model (ask) and how to run a tool (runTool).

export const DEFAULT_WAKE_MAX_ROUNDS = 40;
export const WAKE_MAX_ROUNDS_CAP = 100;
export const ROUND_LIMIT_FALLBACK = 'Wake cycle reached the model round limit.';
export const ROUND_LIMIT_SUMMARY_PROMPT = 'You have reached the round limit for this wake and cannot use any more tools. '
  + 'In a few plain sentences, say what you did, what is still unfinished, and what should happen next.';

const MAX_CALLS_PER_ROUND = 10;

// WAKE_MAX_ROUNDS: default 40, values above 100 are clamped to 100,
// and anything that is not a positive whole number (0, negative, NaN) falls back to 40.
export function resolveWakeMaxRounds(raw) {
  const n = Number.parseInt(String(raw ?? ''), 10);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_WAKE_MAX_ROUNDS;
  return Math.min(n, WAKE_MAX_ROUNDS_CAP);
}

function parseArgs(raw) {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    // Bad JSON from the model: run the tool with no arguments, as before.
    return {};
  }
}

async function summarizeAtLimit({ ask, messages, tools, maxRounds }) {
  messages.push({ role: 'user', content: ROUND_LIMIT_SUMMARY_PROMPT });
  try {
    const msg = await ask({ messages, tools, round: maxRounds + 1, final: true });
    const text = String(msg?.content || '').trim();
    return text ? { text } : { text: ROUND_LIMIT_FALLBACK, summaryError: 'empty summary' };
  } catch (err) {
    return { text: ROUND_LIMIT_FALLBACK, summaryError: String(err?.message || err) };
  }
}

export async function runWakeLoop({ messages, tools, maxRounds, ask, runTool }) {
  const toolCalls = [];
  for (let round = 1; round <= maxRounds; round++) {
    const msg = await ask({ messages, tools, round, final: false });
    if (!msg?.tool_calls?.length) {
      return { text: String(msg?.content || '').trim(), toolCalls };
    }
    const calls = msg.tool_calls.slice(0, MAX_CALLS_PER_ROUND);
    messages.push({ ...msg, tool_calls: calls });
    for (const call of calls) {
      const result = await runTool(call.function.name, parseArgs(call.function.arguments));
      toolCalls.push(call.function.name);
      messages.push({ role: 'tool', tool_call_id: call.id, content: String(result) });
    }
  }
  const summary = await summarizeAtLimit({ ask, messages, tools, maxRounds });
  return { ...summary, toolCalls, hitRoundLimit: true };
}
