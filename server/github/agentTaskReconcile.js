// Catching up on coding jobs (server/github/agentTasks.js). The webhook hears
// about a pull request only while the app is up and GitHub can reach it, and
// GitHub does not send a failed delivery again by itself. This asks GitHub for
// the truth instead: for every job not yet done it reads the pull request (or
// finds it by the job's own key or worker branch when none is linked yet),
// GitHub's whole view of the checks on its latest commit, and its reviews and
// comments; repairs the row; and hands out any notice or release still owed.
// It runs shortly after start-up and then on a timer. Reads only: it never
// writes to GitHub.
import pool from '../db.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { reviseTask, sendTaskNotice, settleTask, stillOwed } from './agentTasks.js';
import { lower, pullFacts, pullIsFor, pullPatch } from './agentTaskFacts.js';
import { alreadyFixedFact, alreadyFixedPatch, commentFacts, commentPatch } from './agentTaskReview.js';
import { checksVerdict, defaultTaskGithub } from './agentTaskGithub.js';

export { checksVerdict, createTaskGithub, latestRuns, replacedSuites, workflowView } from './agentTaskGithub.js';

const log = createLogger('agent-github-task');

export const RECONCILE_EVERY_MS = 10 * 60_000;
export const RECONCILE_FIRST_MS = 30_000;
// A job nothing has touched for this long is left alone.
export const RECONCILE_DAYS = 30;
// A job that keeps not changing is asked about less and less often: a sixth of
// the time since it last changed, never sooner than every run, never later than this.
export const SLOWEST_HOURS = 6;
// A commit with no checks at all might only be too new for them to have started.
const NO_CHECKS_AFTER_MS = 15 * 60_000;
const MOST_JOBS = 60;

const RANK = { merged: 0, open: 1, closed: 2 };

/** The pull request that is this job's among a repository's recent ones: merged first, then open. */
export function pickPull(pulls, task) {
  return (pulls || [])
    .map((row) => pullFacts(row, { repo: task.repo }))
    .filter((pull) => pull.number && pullIsFor(task, pull))
    .sort((a, b) => RANK[a.state] - RANK[b.state])[0] || null;
}

const when = (row) => String(commentFacts(row).at || '');
const byTime = (a, b) => when(a).localeCompare(when(b));

async function catchUp(db, github, start, { recent, now }) {
  const repo = start.repo;
  let number = Number(start.pr_number) || null;
  if (!number || start.status === 'closed') {
    const found = pickPull(await recent(repo), start);
    if (found && found.state !== 'closed') number = found.number;
  }
  let pull = number ? pullFacts(await github.pull(repo, number), { repo }) : null;
  if (pull && !pullIsFor(start, pull)) pull = null;
  const said = pull ? (await github.comments(repo, pull.number, { reviews: true })).sort(byTime) : [];
  const onIssue = start.status === 'open' || start.status === 'closed' ? await github.comments(repo, start.issue_number) : [];
  const view = pull?.headSha ? await github.checksView(repo, pull.headSha) : null;
  // When two signed comments name different commits, only the latest is looked at.
  const fixedBy = [...onIssue, ...said].filter((row) => alreadyFixedFact(row, start)).sort(byTime).pop();
  const fixedFact = fixedBy ? alreadyFixedFact(fixedBy, start) : null;

  let { task, changed } = await reviseTask(db, start.id, (row) => {
    // Everything above was read a moment ago. If the row changed since, a
    // delivery got in first and knows more: a picture of an older commit must
    // not roll the row back, and its checks word is not trusted either.
    const stale = row.rev !== start.rev;
    if (stale && pull?.headSha && row.pr_head_sha && lower(row.pr_head_sha) !== pull.headSha) return null;
    const work = { ...row };
    const patch = {};
    const apply = (more) => {
      if (more) { Object.assign(patch, more); Object.assign(work, more); }
    };
    const followed = pull ? pullPatch(work, pull, { now }) : null;
    if (followed) apply(followed);
    // A job whose pull request was closed, and that a review says is already
    // fixed, is followed by that commit (below), not by the closed pull request:
    // its checks and comments say nothing about the fix.
    const byFix = work.status === 'closed' && Boolean(fixedFact || work.already_fixed_sha);
    // Skipped when a delivery got in during the read: it knows more than this picture.
    if (followed && !byFix && !stale) {
      if (view) {
        const settled = pull.state !== 'open' || (work.pr_head_at && now - new Date(work.pr_head_at) > NO_CHECKS_AFTER_MS);
        apply({ checks_sha: pull.headSha, checks_confirmed: checksVerdict(view, { settled }) });
      }
      // The review is rebuilt from what GitHub has now, so one taken back or deleted stops counting.
      apply({ review_state: null, review_sha: null, review_at: null, review_kind: null });
      for (const comment of said) apply(commentPatch(work, comment));
    }
    if (fixedBy) apply(alreadyFixedPatch(work, fixedBy));
    // The signed "already fixed" comment is the review of that commit: keep it, or put it back.
    const fixReviewed = work.review_state === 'approved' && lower(work.review_sha) === fixedFact?.sha;
    if (byFix && fixedFact && lower(work.already_fixed_sha) === fixedFact.sha && !fixReviewed) {
      apply({ review_state: 'approved', review_sha: fixedFact.sha, review_kind: 'comment', review_at: fixedFact.at || now.toISOString() });
    }
    return Object.keys(patch).length ? patch : null;
  }, { now });
  if (!task) return { task: null, changed };

  // "Already fixed" counts only once GitHub confirms the named commit is on the main branch.
  const fixed = task.already_fixed_sha;
  if (fixed && task.already_fixed_state !== 'refused' && (task.status === 'open' || task.status === 'closed')) {
    const there = task.already_fixed_state === 'verified' || await github.onDefaultBranch(repo, fixed);
    const fixedView = there ? await github.checksView(repo, fixed) : null;
    const second = await reviseTask(db, task.id, (row) => {
      if (row.already_fixed_sha !== fixed) return null;
      if (!there) return { already_fixed_state: 'refused' };
      return { already_fixed_state: 'verified', merge_commit_sha: fixed, checks_sha: fixed, checks_confirmed: checksVerdict(fixedView, { settled: true }) };
    }, { now });
    task = second.task || task;
    changed = changed || second.changed;
  }
  return { task, changed };
}

let busy = false;

/**
 * Ask GitHub about the jobs that are due and repair what a missed delivery
 * left wrong, then hand out what is still owed. Jobs come longest-unasked
 * first, so a busy board starves none; a job that keeps not changing is asked
 * about less often (SLOWEST_HOURS); a job with something owed is always due.
 * One job's failure does not stop the others. Without a GitHub key nothing is
 * asked, but what is owed still goes out. Returns counts, or { skipped }
 * when a run is already going.
 */
export async function reconcileAgentTasks(db = pool, { github, notify = sendTaskNotice, days = RECONCILE_DAYS, now = new Date() } = {}) {
  if (busy) return { skipped: 'busy' };
  busy = true;
  try {
    const gh = github === undefined ? await defaultTaskGithub() : github;
    // The run's start, written as each job's checked_at: the next run, ten
    // minutes on, then finds it due however long this run's reads took.
    const started = (await db.query('SELECT NOW() AS started')).rows[0].started;
    // A notice still owed for the job's current state is always due, whatever that state: a run that
    // stopped between claiming a "done" notice and sending it is finished here.
    const { rows } = await db.query(
      `SELECT * FROM agent_github_tasks
        WHERE notice_owed = status || ':' || COALESCE(pr_number, 0)
          OR ((status <> 'done' OR (released_at IS NULL AND NOT quiet))
            AND updated_at > NOW() - make_interval(days => $1::int)
            AND (checked_at IS NULL OR status = 'done'
              OR NOW() - checked_at + make_interval(mins => 1) >= LEAST(GREATEST((NOW() - updated_at) / 6, make_interval(mins => 10)), make_interval(hours => $3::int))))
        ORDER BY checked_at ASC NULLS FIRST, id
        LIMIT $2`,
      [days, MOST_JOBS, SLOWEST_HOURS],
    );
    const lists = new Map();
    const recent = (repo) => {
      const key = repo.toLowerCase();
      if (!lists.has(key)) lists.set(key, gh.recentPulls(repo));
      return lists.get(key);
    };
    const counts = { seen: rows.length, changed: 0, done: 0, failed: 0, gaveUp: 0 };
    for (const row of rows) {
      try {
        let read = { task: row, changed: false };
        let readFailed = null;
        try {
          if (row.status !== 'done' && gh) read = await catchUp(db, gh, row, { recent, now });
        } catch (err) {
          // GitHub could not answer (a deleted repository, a 404): what is still
          // owed for the row as it stands goes out all the same, below.
          readFailed = err;
        }
        // Written also when the read failed: the job then waits its turn like
        // any other, instead of being asked first on every run and holding back the rest.
        if (gh) await db.query('UPDATE agent_github_tasks SET checked_at = $2 WHERE id = $1', [row.id, started]);
        // After a failed read the row is read again, so what is owed is worked out from the row as it is now.
        const { task, changed } = readFailed
          ? { task: (await db.query('SELECT * FROM agent_github_tasks WHERE id = $1', [row.id])).rows[0] || null, changed: false }
          : read;
        if (task) {
          if (changed) counts.changed += 1;
          if (changed && task.status === 'done') counts.done += 1;
          const owed = await settleTask(db, task, { notify });
          if (owed.notice?.gaveUp) {
            counts.gaveUp += 1;
            log.warn('coding job notice given up', { taskId: String(task.id), code: safeErrorCode(owed.notice.err) });
          }
          // A notice waiting out the pause after a failed try is not a new failure.
          for (const item of [owed.notice, owed.released]) if (stillOwed(item) && !item.waiting) throw item.err;
        }
        if (readFailed) throw readFailed;
      } catch (err) {
        counts.failed += 1;
        log.warn('coding job catch-up failed for one job', { taskId: String(row.id), code: safeErrorCode(err) });
      }
    }
    if (counts.changed || counts.failed || counts.gaveUp) log.info('coding job catch-up', counts);
    return counts;
  } finally {
    busy = false;
  }
}

let timer = null;

/** Start the catch-up: once shortly after start-up, then every ten minutes. Safe to call twice. */
export function startAgentTaskReconciler({ db = pool, everyMs = RECONCILE_EVERY_MS, firstMs = RECONCILE_FIRST_MS, run = reconcileAgentTasks } = {}) {
  if (timer) return timer;
  const tick = () => {
    run(db).catch((err) => log.warn('coding job catch-up failed', { code: safeErrorCode(err) }));
  };
  timer = setInterval(tick, everyMs);
  timer.unref?.();
  setTimeout(tick, firstMs).unref?.();
  return timer;
}

/** Stop the timer (tests). */
export function stopAgentTaskReconciler() {
  if (timer) clearInterval(timer);
  timer = null;
}
