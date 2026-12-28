// How long one agent turn may keep calling tools before it is told to answer.
// A chat turn has the same room as a job Censai hands off (JOB_ROUNDS in
// server/censaiOrchestrator/shape.js): asked to build something, it reads,
// changes and tests several files in one go. A caller can only widen the
// limits, never shrink them. What still ends a turn early is in prompts.js.

import { JOB_ROUNDS } from '../../censaiOrchestrator/shape.js';
import { MAX_CHAT_MODEL_ROUNDS, FORCE_TOOL_SYNTHESIS_AFTER_ROUNDS, DIRECT_SYNTHESIS_TOOLS } from './shared.js';
import { toolCallWaiting } from './toolOutcome.js';

export const MAX_PROJECT_WRITES_PER_TURN = JOB_ROUNDS.maxWrites;
// Failed saves in a row (no good save in between) that wrap the turn up. A missed
// edit is told why, and tries again; after this many misses in a row the turn answers.
export const MAX_FAILED_WRITES_IN_A_ROW = JOB_ROUNDS.maxFailedWrites;
const MOST_ROUNDS = 40;
// Asked to answer when less than this is left before the turn's deadline: room for one more model call.
export const ANSWER_ROOM_MS = 2 * 60 * 1000;

/**
 * The turn's limits: chat's own, or the bigger ones a caller passes, kept in range.
 * A caller with a clock passes `deadline` (when the clock runs out) and `budgetMs` (how
 * long the clock is); a short clock gets a quarter of it as answer room instead of two minutes.
 */
export function turnLimits(rounds = null) {
  const max = Math.min(MOST_ROUNDS, Math.max(MAX_CHAT_MODEL_ROUNDS, Number(rounds?.max) || 0));
  const forceAfter = Math.min(max - 1, Math.max(FORCE_TOOL_SYNTHESIS_AFTER_ROUNDS, Number(rounds?.forceAfter) || 0));
  const maxWrites = Math.max(MAX_PROJECT_WRITES_PER_TURN, Number(rounds?.maxWrites) || 0);
  const maxFailedWrites = Math.max(MAX_FAILED_WRITES_IN_A_ROW, Number(rounds?.maxFailedWrites) || 0);
  const deadline = Number(rounds?.deadline) > 0 ? Number(rounds.deadline) : null;
  const budgetMs = Number(rounds?.budgetMs) > 0 ? Number(rounds.budgetMs) : null;
  const answerRoomMs = budgetMs ? Math.min(ANSWER_ROOM_MS, Math.floor(budgetMs / 4)) : ANSWER_ROOM_MS;
  return { max, forceAfter, maxWrites, maxFailedWrites, deadline, answerRoomMs };
}

/**
 * True when the turn should answer now to beat its deadline (a clock it would otherwise be
 * killed by, with no answer). Going on costs one more tool round and then the answer round,
 * each as long as the slowest round so far (at least the answer room), so both must still fit.
 */
export function nearDeadline(limits, now = Date.now(), slowestRoundMs = 0) {
  const room = Number(limits?.answerRoomMs) > 0 ? Number(limits.answerRoomMs) : ANSWER_ROOM_MS;
  return Boolean(limits?.deadline) && now >= limits.deadline - 2 * Math.max(room, slowestRoundMs);
}

// Stops that are about the size of the work, not a loop, a stuck save or the agent saying it
// is done. The answer after one of these says plainly what is still to do (buildToolSynthesisPrompt).
export const LIMIT_REASONS = new Set(['tool_round_limit', 'save_limit', 'time_limit']);

// File saves come in a run (index.html, style.css, then index.html again) so the chat's live
// preview builds up as the agent works. Saves to the project, to this computer and to GitHub
// all count toward the turn's save limit and its run of failed saves.
export const WRITE_TOOLS = new Set(['project_write', 'project_edit', 'project_multi_edit', 'local_write_file', 'github_write_file']);
const writeKey = ({ tool, args = {} }) => `${tool}:${JSON.stringify([
  args.path ?? args.file_path, args.repo, args.branch, args.content, args.old_string, args.new_string, args.edits,
])}`;
// The longest run of failed saves with no good save in between.
const failedRun = (writes) => writes.reduce(([run, most], action) => {
  const now = action.ok === false ? run + 1 : 0;
  return [now, Math.max(most, now)];
}, [0, 0])[1];

/**
 * Why the turn should answer now after this batch of tools, or null to keep working.
 * Ends it: a tool that says the work is finished (report, task_done), a save parked for a
 * person's OK (a retry cannot change that), a save repeated exactly (a model stuck in a loop),
 * a run of failed saves, and the turn's save and round limits.
 */
export function toolBatchStopReason(actions, round, limits = turnLimits()) {
  if (actions.some(action => DIRECT_SYNTHESIS_TOOLS.has(action.tool))) return 'finished';
  const writes = actions.filter(action => WRITE_TOOLS.has(action.tool));
  if (writes.some(action => action.ok === false && toolCallWaiting(action.result))) return 'waiting_for_ok';
  if (new Set(writes.map(writeKey)).size < writes.length) return 'repeated_write';
  if (failedRun(writes) >= limits.maxFailedWrites) return 'failed_saves';
  if (writes.length >= limits.maxWrites) return 'save_limit';
  return round >= limits.forceAfter ? 'tool_round_limit' : null;
}
