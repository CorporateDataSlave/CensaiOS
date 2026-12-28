// A chat turn can now run up to 30 rounds of tools (turnLimits.js). Two things keep a
// long turn from failing with nothing to show for it:
//   - boundToolResults shortens the oldest tool results once they add up to too much,
//     so the conversation still fits a small model (32k-64k tokens);
//   - stoppedEarlyAnswer answers with what was already done when the model stops
//     answering partway through, instead of failing the whole turn after saves landed.

import { toolCallOk } from './toolOutcome.js';

// Nothing here knows a model's window, so the cap is a fixed number of characters:
// about 15,000 tokens of tool results, which leaves room for the instructions, the
// person's messages and the answer on a 32k model, and is a small share of a big one.
export const TOOL_RESULTS_CHAR_CAP = 60_000;
const SHORTENED = 'Earlier result shortened to keep the conversation small: ';
const sizeOf = (content) => (typeof content === 'string' ? content.length : JSON.stringify(content ?? '').length);

/**
 * Shorten the oldest tool results (before `keepFrom`, the latest round's first message) until all
 * tool results fit the cap. Each tool message stays, with its tool_call_id, so every tool call
 * still has its answer; only its text becomes one short line. Returns how many were shortened.
 */
export function boundToolResults(messages, keepFrom, cap = TOOL_RESULTS_CHAR_CAP) {
  let total = 0;
  for (const message of messages) if (message?.role === 'tool') total += sizeOf(message.content);
  if (total <= cap) return 0;
  const names = new Map();
  for (const message of messages) for (const call of message?.tool_calls || []) names.set(call.id, call.function?.name);
  let shortened = 0;
  for (let i = 0; i < Math.min(keepFrom, messages.length) && total > cap; i += 1) {
    const message = messages[i];
    if (message?.role !== 'tool') continue;
    const line = `${SHORTENED}${names.get(message.tool_call_id) || 'tool'} ${toolCallOk(message.content) ? 'ok' : 'failed'}. Run it again if you need it.`;
    if (sizeOf(message.content) <= line.length) continue;
    total -= sizeOf(message.content) - line.length;
    messages[i] = { ...message, content: line };
    shortened += 1;
  }
  return shortened;
}

const SAVE_TOOLS = new Set(['project_write', 'project_edit', 'project_multi_edit', 'local_write_file', 'github_write_file']);
const TOO_LONG = /context|too long|too many tokens|maximum.*tokens|token limit/i;
const savedPath = (action) => action.args?.path || action.args?.file_path || 'a file';
const PERSON_ACTS = /^(FREE_TIER_|MODEL_ACCESS_|MODEL_KEY_)/;

/**
 * True for a failure the person has to act on (a key, an allowance, access, a rate limit).
 * Those keep their own words and data (httpErrors.js: the key's provider, "wait N seconds"),
 * so they are not turned into a "stopped early" answer.
 */
export function personMustSeeError(error) {
  const status = Number(error?.statusCode ?? error?.status);
  return error?.name === 'ModelAccessError' || PERSON_ACTS.test(String(error?.code || '')) || [401, 402, 403, 429].includes(status);
}

/** The files saved so far this turn, so an error the person sees can still say what landed. */
export function savedFiles(toolActions) {
  return [...new Set(toolActions.filter((a) => SAVE_TOOLS.has(a.tool) && a.ok !== false).map(savedPath))];
}

/** The answer when the model stops answering after tools already ran: what was done, what was not. */
export function stoppedEarlyAnswer(toolActions, error) {
  const why = TOO_LONG.test(`${error?.code || ''} ${error?.message || ''}`)
    ? 'the conversation got too long for this model'
    : 'the AI service stopped answering';
  const saved = savedFiles(toolActions);
  const notSaved = [...new Set(toolActions.filter((a) => SAVE_TOOLS.has(a.tool) && a.ok === false).map(savedPath))];
  const otherSteps = toolActions.filter((a) => !SAVE_TOOLS.has(a.tool) && a.ok !== false).length;
  const lines = [`I stopped early: ${why} partway through this turn, so the work is not finished.`];
  lines.push(saved.length ? `Saved before it stopped: ${saved.slice(0, 12).join(', ')}.` : 'Nothing was saved before it stopped.');
  if (notSaved.length) lines.push(`Tried but not saved: ${notSaved.slice(0, 12).join(', ')}.`);
  if (otherSteps) lines.push(`Other steps that went through: ${otherSteps}.`);
  lines.push('Say "keep going" to carry on from here.');
  return lines.join('\n');
}
