// A coding job's row (agent_github_tasks): changing it safely, telling the
// agent once, and releasing the next job once. Reached through agentTasks.js.
import { taskProgress } from './agentTaskProgress.js';
import { noticeKey, noticeMailKey, sendTaskNotice } from './agentTaskNotice.js';

// What the agent is told, and how, lives in agentTaskNotice.js.
export { noticeKey, noticeText, sendTaskNotice, noticeMailKey } from './agentTaskNotice.js';

// ── Following a job ────────────────────────────────────────────────

const COLUMNS = new Set([
  'status', 'pr_number', 'pr_url', 'pr_head_sha', 'pr_head_at', 'pr_changed_files',
  'checks_state', 'checks_sha', 'checks_detail', 'checks_confirmed', 'review_state', 'review_sha', 'review_at', 'review_kind',
  'merge_bot_note', 'merge_commit_sha', 'already_fixed_sha', 'already_fixed_state', 'blocker', 'done_at', 'quiet',
  'notice_owed', 'notice_claimed_at', 'notice_next_at',
]);
const TIMES = new Set(['pr_head_at', 'review_at', 'done_at']);

function unchanged(column, before, after) {
  if (before === null || before === undefined || after === null || after === undefined) return (before ?? null) === (after ?? null);
  if (column === 'checks_detail') {
    const text = (map) => JSON.stringify(Object.keys(map).sort().map((key) => [key, map[key]]));
    return text(before) === text(after);
  }
  if (TIMES.has(column)) return new Date(before).getTime() === new Date(after).getTime();
  return String(before) === String(after);
}

/** The jobs in one repository that a delivery might be about. */
export async function findTasks(db, { repo, keys = [], issueNumbers = [], prNumbers = [], sha = null }) {
  const { rows } = await db.query(
    `SELECT * FROM agent_github_tasks
      WHERE lower(repo) = lower($1)
        AND (task_key = ANY($2::text[]) OR issue_number = ANY($3::int[]) OR pr_number = ANY($4::int[])
          OR ($5::text IS NOT NULL AND (lower(pr_head_sha) = $5 OR lower(already_fixed_sha) = $5)))
      ORDER BY id`,
    [repo, keys, issueNumbers, prNumbers, sha],
  );
  return rows;
}

/**
 * Change one job. `change(task)` returns the columns to set, or null for
 * nothing. The status, the checks word and the "waiting for" sentence are
 * worked out again from the result, and the row is written only when it
 * differs, guarded by its revision number, so the same delivery sent twice
 * (or a delivery and a catch-up at once) changes it once.
 */
export async function reviseTask(db, id, change, { now = new Date() } = {}) {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const { rows } = await db.query('SELECT * FROM agent_github_tasks WHERE id = $1', [id]);
    const task = rows[0];
    if (!task) return { task: null, changed: false };
    const patch = change(task);
    if (!patch) return { task, changed: false };
    const next = { ...task, ...patch };
    const progress = taskProgress(next);
    Object.assign(patch, { status: progress.status, blocker: progress.blocker });
    patch.checks_state = progress.checksState;
    if (progress.status === 'done' && !task.done_at) patch.done_at = now.toISOString();
    // A quiet job (from before this tracking) that was only closed and now has a
    // pull request again is new work: from here on it is told about and released.
    if (task.quiet && task.status === 'closed' && progress.status !== 'closed') patch.quiet = false;
    // A notice is owed only for the state the job is in: once it moves on (the
    // pull request closed before an "open" notice could go out), the old one is dropped.
    if (task.notice_owed && task.notice_owed !== noticeKey({ status: progress.status, pr_number: next.pr_number })) {
      Object.assign(patch, { notice_owed: null, notice_claimed_at: null, notice_next_at: null });
    }
    const columns = Object.keys(patch).filter((column) => COLUMNS.has(column) && !unchanged(column, task[column], patch[column]));
    if (!columns.length) return { task, changed: false };
    const values = columns.map((column) => (column === 'checks_detail' ? JSON.stringify(patch[column]) : patch[column]));
    const sets = columns.map((column, i) => `${column} = $${i + 3}${column === 'checks_detail' ? '::jsonb' : ''}`);
    const written = await db.query(
      `UPDATE agent_github_tasks SET ${sets.join(', ')}, rev = rev + 1, updated_at = NOW()
        WHERE id = $1 AND rev = $2
        RETURNING *`,
      [id, task.rev ?? 0, ...values],
    );
    if (written.rows[0]) return { task: written.rows[0], changed: true };
  }
  throw Object.assign(new Error('The coding job kept changing while it was being updated.'), { code: 'TASK_BUSY' });
}

// ── Releasing the next job ─────────────────────────────────────────

const doneListeners = new Set();

/**
 * Hear when a job is proven done: fn({ taskId, taskKey, repo, issueNumber,
 * prNumber, mergeCommit, workspaceId, agentId }). It is called for each job
 * once it has been heard without an error (the row then keeps released_at),
 * also across re-sent deliveries, catch-up runs and restarts. If a listener
 * throws, or the app stops in the middle, the job is handed out again a few
 * minutes later: key what you do on taskId. Returns a function that stops
 * listening.
 */
export function onTaskDone(fn) {
  doneListeners.add(fn);
  return () => doneListeners.delete(fn);
}

// ── What is still owed ─────────────────────────────────────────────
//
// "Owed" and "sent" are written down apart. A try is claimed first (who is
// sending, since when), so two runs at once send one. It is marked sent only
// after it went out. A claim that was never marked sent (the app stopped, the
// database dropped) is old after CLAIM_MINUTES and anyone may try again: the
// next delivery or the catch-up. A notice that keeps failing is given up
// after MOST_TRIES with the reason kept on the row, so it neither holds back
// the release nor makes every delivery for that pull request fail for ever.

export const CLAIM_MINUTES = 3;
export const MOST_TRIES = 5;
const STALE = `NOW() - make_interval(mins => ${CLAIM_MINUTES})`;
const reason = (err) => String(err?.code || err?.name || 'error').slice(0, 60);
/** Minutes a notice waits after a failed try before the next one: 1, 2, 4, 8 (at most 30). */
export const retryMinutes = (tries) => Math.min(2 ** Math.max((Number(tries) || 1) - 1, 0), 30);
const WAITING = Object.freeze({ code: 'NOTICE_WAITING' });

// True when an earlier try's mail is already stored: it went out, but "sent"
// was never written down. Asked of the mail table itself, so it holds however
// long ago that try was (the mail layer's own check only looks 5 minutes back).
async function alreadyMailed(db, task) {
  const { rows } = await db.query(
    'SELECT 1 FROM agent_messages WHERE idempotency_key = $1 AND to_agent = $2 AND workspace_id IS NOT DISTINCT FROM $3 LIMIT 1',
    [noticeMailKey(task), task.agent_id, task.workspace_id ?? null],
  );
  return rows.length > 0;
}

async function tell(db, task, key, notify) {
  const claimed = await db.query(
    `UPDATE agent_github_tasks
        SET notice_tries = CASE WHEN notice_owed IS NOT DISTINCT FROM $2 THEN notice_tries + 1 ELSE 1 END,
            notice_owed = $2, notice_claimed_at = NOW(), notice_next_at = NULL
      WHERE id = $1 AND status = $3 AND notice_key IS DISTINCT FROM $2
        AND (notice_owed IS DISTINCT FROM $2
          OR ((notice_claimed_at IS NULL OR notice_claimed_at < ${STALE}) AND (notice_next_at IS NULL OR notice_next_at <= NOW())))
      RETURNING notice_tries`,
    [task.id, key, task.status],
  );
  if (!claimed.rows[0]) {
    // Not ours to send now. Read the row as it is: when the notice is still
    // owed (another run holds the claim, or it waits after a failed try) it
    // is not sent yet, so say so: the next job is not released before it is.
    const { rows } = await db.query('SELECT status, notice_key, notice_owed FROM agent_github_tasks WHERE id = $1', [task.id]);
    const now = rows[0];
    const owed = now && now.status === task.status && now.notice_key !== key && now.notice_owed === key;
    return owed ? { err: WAITING, waiting: true } : null; // else: sent already, or the job moved on
  }
  const tries = claimed.rows[0].notice_tries;
  const sent = (error) => db.query(
    `UPDATE agent_github_tasks SET notice_key = $2, notice_owed = NULL, notice_claimed_at = NULL, notice_next_at = NULL, notice_error = $3
      WHERE id = $1 AND notice_owed = $2`,
    [task.id, key, error],
  );
  try {
    // A try after the first may follow one that did go out: never store a second copy.
    if (tries > 1 && (await alreadyMailed(db, task))) {
      await sent(null);
      return true;
    }
    await notify(task);
  } catch (err) {
    if (tries >= MOST_TRIES) {
      await sent(`gave up after ${MOST_TRIES} tries: ${reason(err)}`);
      return { gaveUp: true, err };
    }
    // Free the claim, and wait longer after each failed try, so a burst of
    // deliveries for the same pull request does not use up every try at once.
    await db.query(
      `UPDATE agent_github_tasks SET notice_claimed_at = NULL, notice_error = $3, notice_next_at = NOW() + make_interval(mins => $4)
        WHERE id = $1 AND notice_owed = $2`,
      [task.id, key, reason(err), retryMinutes(tries)],
    );
    return { err };
  }
  // It went out. If writing that down fails, the claim stays and grows old; the
  // try after that finds the stored mail and only writes down that it was sent.
  await sent(null);
  return true;
}

async function release(db, task) {
  const { rows } = await db.query(
    `UPDATE agent_github_tasks SET release_claimed_at = NOW()
      WHERE id = $1 AND status = 'done' AND released_at IS NULL
        AND (release_claimed_at IS NULL OR release_claimed_at < ${STALE})
      RETURNING *`,
    [task.id],
  );
  const row = rows[0];
  if (!row) return null;
  const event = Object.freeze({
    taskId: String(row.id), taskKey: row.task_key || null, repo: row.repo, issueNumber: row.issue_number,
    prNumber: row.pr_number ?? null, mergeCommit: row.merge_commit_sha || null,
    workspaceId: row.workspace_id || null, agentId: row.agent_id,
  });
  try {
    for (const listener of [...doneListeners]) await listener(event);
    await db.query('UPDATE agent_github_tasks SET released_at = NOW(), release_claimed_at = NULL WHERE id = $1', [row.id]);
    return true;
  } catch (err) {
    await db.query('UPDATE agent_github_tasks SET release_claimed_at = NULL WHERE id = $1', [row.id]);
    return { err };
  }
}

/**
 * Hand out what is still owed for a job: the notice for its current state,
 * then (once done) the release of the next job. Returns { notice, released }:
 * true when it went out now, { err } when it failed and will be tried again,
 * { gaveUp, err } for a notice given up for good, null when nothing was owed.
 * A job that was already merged before this tracking existed (`quiet`) is
 * settled without telling anyone.
 */
export async function settleTask(db, task, { notify = sendTaskNotice } = {}) {
  if (task.quiet) return { notice: null, released: null };
  const key = noticeKey(task);
  const notice = key && task.notice_key !== key ? await tell(db, task, key, notify) : null;
  // The next job is not released while this job's notice is still being tried.
  const waiting = notice && notice !== true && !notice.gaveUp;
  const released = task.status === 'done' && !task.released_at && !waiting ? await release(db, task) : null;
  return { notice, released };
}

/** True for a result of settleTask that failed and is still to be tried again. */
export const stillOwed = (item) => Boolean(item) && item !== true && !item.gaveUp;
