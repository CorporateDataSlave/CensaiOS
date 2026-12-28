// One webhook delivery from GitHub, applied to the coding jobs it is about.
// Reached through agentTasks.js.
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { checkFact, checkPatch, clean, pullClaim, pullFacts, pullIsFor, pullPatch } from './agentTaskFacts.js';
import { alreadyFixedPatch, commentPatch } from './agentTaskReview.js';
import { findTasks, reviseTask, sendTaskNotice, settleTask, stillOwed } from './agentTaskStore.js';

const log = createLogger('agent-github-task');
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();

// ── One delivery from GitHub ───────────────────────────────────────

const PULL_ACTIONS = new Set(['opened', 'reopened', 'synchronize', 'edited', 'closed']);
const NOT_OURS = Object.freeze({ handled: false, matched: false, linked: 0, changed: [], notices: [] });

// The jobs a delivery is about, each with the change it makes. null = not a delivery this follows.
async function concerned(db, event, payload, repo) {
  if (event === 'pull_request') {
    if (!PULL_ACTIONS.has(payload.action)) return null;
    const pull = pullFacts(payload.pull_request, { repo, action: payload.action });
    if (!pull.sameRepo || !pull.number) return [];
    const claim = pullClaim(pull);
    const tasks = await findTasks(db, {
      repo, keys: claim?.taskKeys || [], issueNumbers: claim?.issueNumber ? [claim.issueNumber] : [], prNumbers: [pull.number],
    });
    return tasks.filter((task) => pullIsFor(task, pull, claim)).map((task) => ({ task, change: (row) => pullPatch(row, pull) }));
  }
  if (event === 'pull_request_review') {
    if (!['submitted', 'edited', 'dismissed'].includes(payload.action)) return null;
    const number = Number(payload.pull_request?.number) || 0;
    if (!number) return [];
    const row = payload.action === 'dismissed' ? { ...payload.review, state: 'dismissed' } : payload.review;
    return (await findTasks(db, { repo, prNumbers: [number] })).map((task) => ({ task, change: (t) => commentPatch(t, row) }));
  }
  if (event === 'issue_comment') {
    if (!['created', 'edited'].includes(payload.action)) return null;
    const number = Number(payload.issue?.number) || 0;
    if (!number) return [];
    const onPull = Boolean(payload.issue?.pull_request);
    const tasks = await findTasks(db, { repo, issueNumbers: onPull ? [] : [number], prNumbers: onPull ? [number] : [] });
    return tasks.map((task) => ({
      task,
      change: (t) => {
        const patch = { ...(onPull ? commentPatch(t, payload.comment) : null), ...alreadyFixedPatch(t, payload.comment) };
        return Object.keys(patch).length ? patch : null;
      },
    }));
  }
  const check = checkFact(event, payload);
  if (!check) return null;
  const tasks = await findTasks(db, { repo, sha: check.sha });
  // A check is about a job's pull request when it ran on its latest commit, or about
  // its "already fixed" commit while no pull request is open for it.
  const about = (t) => same(t.pr_head_sha, check.sha) || (same(t.already_fixed_sha, check.sha) && t.status !== 'pr_open' && t.status !== 'merged');
  return tasks.map((task) => ({ task, change: (t) => (t.status === 'done' || !about(t) ? null : checkPatch(t, check)) }));
}

/**
 * One webhook delivery, already signature-checked. Returns
 * { handled, matched, linked, changed: [task rows], notices }. `handled` is
 * false for a delivery this does not follow; `matched` says it was about a
 * job. Every job it is about gets what is still owed (settleTask), also when
 * nothing changed this time: that is how a notice that failed goes out when
 * the delivery comes again. `notices` holds true for each one sent, { err }
 * for each that failed and is still owed (stillOwed), and { gaveUp, err } for
 * a notice given up for good. Never calls GitHub.
 */
export async function handleGithubAgentDelivery(db, { event, payload }, { notify = sendTaskNotice } = {}) {
  const repo = clean(payload?.repository?.full_name);
  if (!repo) return NOT_OURS;
  const about = await concerned(db, event, payload, repo);
  if (!about) return NOT_OURS;
  const changed = [];
  const notices = [];
  for (const { task, change } of about) {
    const result = await reviseTask(db, task.id, change);
    if (!result.task) continue;
    if (result.changed) changed.push(result.task);
    const owed = await settleTask(db, result.task, { notify });
    for (const item of [owed.notice, owed.released]) if (item) notices.push(item);
  }
  if (changed.length) log.info('coding jobs moved', { count: changed.length, states: changed.map((task) => task.status).join(',') });
  for (const item of notices) if (item !== true && !item.waiting) log.warn('coding job notice failed', { code: safeErrorCode(item.err), stillOwed: stillOwed(item) });
  return { handled: true, matched: about.length > 0, linked: about.length, changed, notices };
}
