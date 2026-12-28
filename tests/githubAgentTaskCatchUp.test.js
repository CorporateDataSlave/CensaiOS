import { jest } from '@jest/globals';

// The catch-up for coding jobs (server/github/agentTaskReconcile.js): it asks
// GitHub for the truth about every job that is due, repairs the row and hands
// out what is still owed. GitHub and the database are made up; the rules are
// the real ones.

jest.unstable_mockModule('../server/db.js', () => ({ default: { query: jest.fn(), on: jest.fn(), end: jest.fn() } }));
const logged = [];
const record = (level) => (message, meta) => logged.push(`${level} ${message} ${meta ? JSON.stringify(meta) : ''}`);
const log = { error: record('error'), warn: record('warn'), info: record('info'), debug: record('debug'), trace: () => {}, startTimer: () => () => 0 };
jest.unstable_mockModule('../server/logger.js', () => ({
  createLogger: () => log,
  redactUrl: (url) => url,
  writeLogRecord: () => {},
  onLogRecord: () => () => {},
}));

const { onTaskDone, reviseTask, sendTaskNotice, noticeText, MOST_TRIES } = await import('../server/github/agentTasks.js');
const {
  reconcileAgentTasks, checksVerdict, createTaskGithub, replacedSuites, workflowView, startAgentTaskReconciler, stopAgentTaskReconciler, SLOWEST_HOURS,
} = await import('../server/github/agentTaskReconcile.js');
const { noticeProblem } = await import('../server/github/agentTaskProgress.js');
const { taskMarker, alreadyFixedMarker } = await import('../server/github/taskMarker.js');
const { fakeTaskDb } = await import('./helpers/fakeAgentTaskDb.js');

const REPO = 'pat-example/made-up-repo';
const KEY = '11111111-2222-4333-8444-555555555555';
const A = 'a1'.repeat(20);
const B = 'b2'.repeat(20);
const M = 'c3'.repeat(20);
const CTO = '\u2014 CTO';
const MIN = 60_000;
const HOUR = 60 * MIN;

// The two statements only the catch-up sends, with the same rule as its SQL.
function catchUpDb() {
  const db = fakeTaskDb();
  db.also((text, params) => {
    if (/^SELECT NOW\(\) AS started$/.test(text)) return { rows: [{ started: new Date(db.clock) }] };
    if (/^SELECT \* FROM agent_github_tasks WHERE notice_owed = status \|\| ':' \|\| COALESCE\(pr_number, 0\) OR \(\(status <> 'done' OR \(released_at IS NULL AND NOT quiet\)\) AND updated_at > NOW\(\) - make_interval\(days => \$1::int\) AND \(checked_at IS NULL OR status = 'done' OR NOW\(\) - checked_at \+ make_interval\(mins => 1\) >= LEAST\(GREATEST\(\(NOW\(\) - updated_at\) \/ 6, make_interval\(mins => 10\)\), make_interval\(hours => \$3::int\)\)\)\) ORDER BY checked_at ASC NULLS FIRST, id LIMIT \$2$/.test(text)) {
      const [days, limit, slowest] = params;
      const now = db.clock.getTime();
      const wait = (r) => Math.min(Math.max((now - r.updated_at) / 6, 10 * MIN), slowest * HOUR);
      const due = (r) => !r.checked_at || r.status === 'done' || now - r.checked_at + MIN >= wait(r);
      const asked = (r) => (r.checked_at ? r.checked_at.getTime() : -1);
      return {
        rows: db.rows.filter((r) => r.notice_owed === `${r.status}:${r.pr_number ?? 0}` || ((r.status !== 'done' || (!r.released_at && !r.quiet)) && now - r.updated_at < days * 24 * HOUR && due(r)))
          .sort((a, b) => asked(a) - asked(b) || Number(a.id) - Number(b.id)).slice(0, limit).map(db.copy),
      };
    }
    if (/^UPDATE agent_github_tasks SET checked_at = \$2 WHERE id = \$1$/.test(text)) {
      Object.assign(db.byId(params[0]) || {}, { checked_at: new Date(params[1]) });
      return { rows: [] };
    }
    return null;
  });
  return db;
}

const job = (db, more) => db.add({ task_key: KEY, repo: REPO, issue_number: 17, issue_url: 'i17', workspace_id: 'made-up-board', agent_id: 'atlas', created_by: 1, worker: 'claude', ...more });
const linked = (db, more) => job(db, { status: 'pr_open', pr_number: 77, pr_url: 'u77', pr_head_sha: A, pr_changed_files: 3, notice_key: 'pr_open:77', ...more });
const pull = ({ number = 77, body = taskMarker(KEY), ref = 'claude/wave-fixture', sha = A, merged = false, state = 'open', created = '2026-11-10T00:00:00Z' } = {}) => ({
  number, html_url: `u${number}`, body, state, merged, created_at: created, merge_commit_sha: merged ? M : 'f'.repeat(40), changed_files: 3,
  head: { ref, sha, repo: { full_name: REPO } }, base: { repo: { full_name: REPO } },
});
const cto = (sha, at = '2026-11-20T10:00:00Z') => ({ body: `Independent bug review on head ${sha.slice(0, 7)}: clean. Read it all. Safe to merge.\n\n${CTO}`, author_association: 'OWNER', created_at: at, updated_at: at });
// One check run: its name, result and when it started (a re-run starts later).
const suite = (conclusion = 'success', name = 'ci', at = '2026-11-20T09:00:00Z') => ({
  name, status: conclusion ? 'completed' : 'in_progress', conclusion, started_at: at, app: { id: 15368 },
});
const green = { runs: [suite()], status: { state: 'pending', total: 0 } };
function github({ pulls = {}, comments = {}, views = {}, onMain = [] } = {}) {
  return {
    pull: jest.fn(async (repo, number) => {
      if (!pulls[number]) throw Object.assign(new Error('Not Found'), { status: 404 });
      return pulls[number];
    }),
    recentPulls: jest.fn(async () => Object.values(pulls)),
    comments: jest.fn(async (repo, number) => [...(comments[number] || [])]),
    checksView: jest.fn(async (repo, sha) => views[sha] || { suites: [], status: { state: 'pending', total: 0 } }),
    onDefaultBranch: jest.fn(async (repo, sha) => onMain.includes(sha)),
  };
}

let heard;
let stop;
beforeEach(() => {
  logged.length = 0;
  heard = jest.fn();
  stop = onTaskDone(heard);
});
afterEach(() => stop());

describe('repairing what a delivery missed', () => {
  test('a job whose merge delivery was missed is repaired, and the done hook fires once', async () => {
    const db = catchUpDb();
    const task = linked(db);
    const notify = jest.fn(async () => 'mail-1');
    // The app was down: the checks, the review and the merge never arrived.
    const gh = github({ pulls: { 77: pull({ merged: true, state: 'closed' }) }, comments: { 77: [cto(A)] }, views: { [A]: green } });
    expect(await reconcileAgentTasks(db, { github: gh, notify })).toEqual({ seen: 1, changed: 1, done: 1, failed: 0, gaveUp: 0 });
    expect(task).toMatchObject({ status: 'done', merge_commit_sha: M, checks_confirmed: 'passed', checks_state: 'passed', review_sha: A, blocker: null });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0][0]).toMatchObject({ taskId: String(task.id), taskKey: KEY, mergeCommit: M });
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['done']);
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(gh.pull).toHaveBeenCalledTimes(1);
  });

  test('a pull request nobody linked is found by the job\'s own key, never one from before the job or with another key', async () => {
    const db = catchUpDb();
    const task = job(db);
    const gh = github({
      pulls: {
        80: pull({ number: 80, body: 'Fixes #17', ref: 'claude/wave-other' }),
        81: pull({ number: 81, created: '2026-10-01T00:00:00Z' }),
        82: pull({ number: 82, body: taskMarker('99999999-2222-4333-8444-555555555555') }),
        83: pull({ number: 83, sha: B }),
      },
      views: { [B]: { runs: [suite('failure')], status: { state: 'success', total: 1 } } },
    });
    const notify = jest.fn(async () => 'mail-1');
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(task).toMatchObject({ status: 'pr_open', pr_number: 83, pr_head_sha: B, checks_confirmed: 'failed' });
    expect(task.blocker).toBe('A check failed on the latest commit; waiting for an independent review.');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(heard).not.toHaveBeenCalled();
  });

  test('a push that lands while GitHub is being read is not rolled back to the older commit', async () => {
    const db = catchUpDb();
    const task = linked(db, { checks_sha: A });
    const gh = github({ pulls: { 77: pull() }, comments: { 77: [cto(A)] }, views: { [A]: green } });
    // The picture of commit A is taken; before it is applied, the webhook hears about commit B and its first check.
    gh.checksView = jest.fn(async () => {
      await reviseTask(db, task.id, () => ({ pr_head_sha: B, checks_sha: B, checks_detail: { 'run:ci': 'pending' }, checks_confirmed: null }));
      return green;
    });
    expect(await reconcileAgentTasks(db, { github: gh, notify: async () => null })).toMatchObject({ changed: 0, failed: 0 });
    expect(task).toMatchObject({ pr_head_sha: B, checks_sha: B, checks_detail: { 'run:ci': 'pending' }, checks_confirmed: null, review_state: null });
    // The next run reads commit B and applies it.
    db.clock = new Date(db.clock.getTime() + 11 * MIN);
    const next = github({ pulls: { 77: pull({ sha: B }) }, views: { [B]: green } });
    await reconcileAgentTasks(db, { github: next, notify: async () => null });
    expect(task).toMatchObject({ pr_head_sha: B, checks_confirmed: 'passed' });
  });

  test('a review that was taken back or deleted on GitHub stops counting', async () => {
    const db = catchUpDb();
    const task = linked(db, { review_state: 'approved', review_sha: A, review_kind: 'formal', review_at: '2026-11-20T10:00:00Z' });
    const gone = { state: 'DISMISSED', commit_id: A, author_association: 'OWNER', submitted_at: '2026-11-20T10:00:00Z', body: '' };
    await reconcileAgentTasks(db, { github: github({ pulls: { 77: pull() }, comments: { 77: [gone] } }), notify: async () => null });
    expect(task).toMatchObject({ review_state: null, review_sha: null });
  });
});

describe('GitHub\'s whole view of the checks', () => {
  const view = (runs, state = 'pending', total = 0) => ({ runs, status: { state, total } });

  test('one early passing check is not "passed" while a slower one runs, and commit statuses are read too', () => {
    expect(checksVerdict(view([suite(), suite(null, 'e2e')]))).toBe('pending');
    expect(checksVerdict(view([suite(), suite('failure', 'e2e')]))).toBe('failed');
    expect(checksVerdict(view([suite()], 'pending', 1))).toBe('pending');
    expect(checksVerdict(view([suite()], 'failure', 2))).toBe('failed');
    expect(checksVerdict(view([suite(), suite('skipped', 'e2e')], 'success', 1))).toBe('passed');
  });

  test('a check that failed or was cancelled and then passed on a later run of the same commit counts as passed', () => {
    const early = '2026-11-20T09:00:00Z';
    const later = '2026-11-20T09:30:00Z';
    const inSuite = (id, ...args) => ({ ...suite(...args), check_suite: { id } });
    const flow = (id, workflow, suiteId, at, more = {}) => ({
      id, workflow_id: workflow, check_suite_id: suiteId, created_at: at, event: 'pull_request', head_branch: 'claude/wave-fixture', status: 'completed', ...more,
    });
    // Within one suite, a re-run replaces the run before it.
    expect(checksVerdict(view([inSuite(1, 'success', 'ci', later), inSuite(1, 'failure', 'ci', early)]))).toBe('passed');
    expect(checksVerdict(view([inSuite(1, 'success', 'ci', early), inSuite(1, 'failure', 'ci', later)]))).toBe('failed');
    expect(checksVerdict(view([inSuite(1, 'failure', 'ci', early), inSuite(1, null, 'ci', later)]))).toBe('pending');
    // A workflow run cancelled by a newer run of the same workflow (suite 1, replaced by suite 2) no longer counts.
    const workflows = [flow(10, 7, 1, early), flow(11, 7, 2, later), flow(12, 8, 3, early)];
    expect(replacedSuites(workflows)).toEqual([1]);
    const runs = [inSuite(1, 'cancelled', 'ai-review', early), inSuite(2, 'success', 'ai-review', later), inSuite(3, 'success', 'test', early)];
    expect(checksVerdict({ ...view(runs), ...workflowView(workflows) })).toBe('passed');
    expect(checksVerdict(view(runs))).toBe('failed');
    // Two different workflows that both name a job "test": a failure in one is not hidden by the other passing.
    expect(checksVerdict(view([inSuite(3, 'failure', 'test', early), inSuite(4, 'success', 'test', later)]))).toBe('failed');
    // A run started by hand does not replace the pull request's own run of the same workflow, nor the other way round.
    expect(replacedSuites([flow(10, 7, 1, early), flow(11, 7, 2, later, { event: 'workflow_dispatch' })])).toEqual([]);
  });

  test('a newer run that is still queued keeps the commit pending, even before its first check exists', () => {
    const early = '2026-11-20T09:00:00Z';
    const later = '2026-11-20T09:30:00Z';
    const inSuite = (id, ...args) => ({ ...suite(...args), check_suite: { id } });
    const workflows = [
      { id: 10, workflow_id: 7, check_suite_id: 1, created_at: early, event: 'pull_request', head_branch: 'b', status: 'in_progress' },
      { id: 11, workflow_id: 7, check_suite_id: 2, created_at: later, event: 'pull_request', head_branch: 'b', status: 'queued' },
    ];
    // Suite 1 is replaced; suite 2 has no check runs yet. Nothing has passed.
    expect(checksVerdict({ ...view([inSuite(1, 'success', 'ci', early)]), ...workflowView(workflows) })).toBe('pending');
  });

  test('when the workflow runs cannot be read, a failed check is "unknown", never "failed"; a rate limit is "try later"', async () => {
    const early = '2026-11-20T09:00:00Z';
    const runs = [{ ...suite('cancelled', 'ai-review', early), check_suite: { id: 1 } }];
    const listForRef = jest.fn();
    const listWorkflowRunsForRepo = jest.fn();
    const octokitWith = (refusal) => ({
      paginate: jest.fn(async (method) => {
        if (method === listWorkflowRunsForRepo) throw refusal;
        return runs;
      }),
      rest: {
        checks: { listForRef },
        actions: { listWorkflowRunsForRepo },
        repos: { getCombinedStatusForRef: jest.fn(async () => ({ data: { state: 'pending', total_count: 0 } })) },
      },
    });
    // No right to read Actions.
    const refused = await createTaskGithub(octokitWith(Object.assign(new Error('Forbidden'), { status: 403, response: { headers: { 'x-ratelimit-remaining': '4000' } } }))).checksView(REPO, A);
    expect(refused).toMatchObject({ workflowsKnown: false });
    expect(checksVerdict(refused)).toBe('unknown');
    // The rate limit is not a refusal: the read fails and the job is asked again later.
    const limited = Object.assign(new Error('rate limit'), { status: 403, response: { headers: { 'x-ratelimit-remaining': '0' } } });
    await expect(createTaskGithub(octokitWith(limited)).checksView(REPO, A)).rejects.toBe(limited);
    // A merged job's notice then says plainly that it is not known, not that a check failed.
    const db = catchUpDb();
    const task = linked(db);
    const gh = github({ pulls: { 77: pull({ merged: true, state: 'closed' }) }, comments: { 77: [cto(A)] }, views: { [A]: refused } });
    await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    expect(task.status).toBe('merged');
    expect(task.blocker).not.toMatch(/a check failed/);
    expect(task.blocker).toBe('Merged, but one check run did not pass, and GitHub would not say whether a later run replaced it.');
  });

  test('a repository with no checks says so once the commit is settled, and a merged job is then done with that said', async () => {
    expect(checksVerdict(view([]), { settled: false })).toBe('pending');
    expect(checksVerdict(view([]), { settled: true })).toBe('none');
    const db = catchUpDb();
    const task = linked(db);
    await reconcileAgentTasks(db, { github: github({ pulls: { 77: pull() } }), notify: async () => null });
    expect(task).toMatchObject({ status: 'pr_open', checks_confirmed: 'pending' });
    db.clock = new Date(db.clock.getTime() + 11 * MIN);
    const gh = github({ pulls: { 77: pull({ merged: true, state: 'closed' }) }, comments: { 77: [cto(A)] } });
    await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    expect(task).toMatchObject({ status: 'done', checks_confirmed: 'none', checks_state: 'none' });
    expect(noticeText(task)).toContain('this repository has no checks, so none ran');
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('what is owed, and jobs from before', () => {
  test('a notice that was claimed but never confirmed is sent again by the catch-up, with the same key for the mail layer', async () => {
    const db = catchUpDb();
    // The app stopped between claiming the notice and sending it.
    const task = linked(db, { notice_key: null, notice_owed: 'pr_open:77', notice_claimed_at: new Date(db.clock), notice_tries: 1 });
    const sendMail = jest.fn(async () => 'mail-1');
    const notify = (t) => sendTaskNotice(t, { sendMail });
    const gh = github({ pulls: { 77: pull() } });
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(sendMail).not.toHaveBeenCalled();
    db.clock = new Date(db.clock.getTime() + 4 * MIN);
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(sendMail).toHaveBeenCalledTimes(1);
    expect(sendMail.mock.calls[0][3].idempotencyKey).toBe(`github-agent-task:${task.id}:pr_open:77`);
    expect(task).toMatchObject({ notice_key: 'pr_open:77', notice_owed: null });
    // Without a GitHub key nothing is asked, but a release still owed goes out.
    Object.assign(task, { status: 'done', notice_key: 'done:77', released_at: null });
    expect(await reconcileAgentTasks(db, { github: null, notify })).toMatchObject({ seen: 1, failed: 0 });
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test('jobs that were merged before this tracking are settled silently on the first start', async () => {
    const db = catchUpDb();
    const pulls = {};
    const comments = {};
    for (let n = 1; n <= 12; n += 1) {
      job(db, { task_key: null, issue_number: 100 + n, status: 'merged', pr_number: 200 + n, pr_url: 'u', notice_key: `merged:${200 + n}`, quiet: true });
      pulls[200 + n] = pull({ number: 200 + n, body: '', merged: true, state: 'closed' });
      comments[200 + n] = [cto(A)];
    }
    const notify = jest.fn(async () => 'mail-1');
    expect(await reconcileAgentTasks(db, { github: github({ pulls, comments, views: { [A]: green } }), notify })).toMatchObject({ seen: 12, done: 12, failed: 0 });
    expect(db.rows.every((row) => row.status === 'done')).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(heard).not.toHaveBeenCalled();
  });

  test('"already fixed" counts only when the named commit is on the main branch, and the latest of two comments wins', async () => {
    const said = (sha, at) => ({ body: `Nothing to build.\n${alreadyFixedMarker(KEY, sha)}\n\n${CTO}`, author_association: 'OWNER', created_at: at });
    const first = catchUpDb();
    const refused = job(first);
    await reconcileAgentTasks(first, { github: github({ comments: { 17: [said(B, '2026-11-20T10:00:00Z')] } }), notify: async () => null });
    expect(refused).toMatchObject({ status: 'open', already_fixed_state: 'refused' });
    expect(refused.blocker).toBe(`A review says commit ${B.slice(0, 7)} already fixes this, but that commit is not on the main branch.`);

    const db = catchUpDb();
    const task = job(db);
    const gh = github({ comments: { 17: [said(M, '2026-11-20T12:00:00Z'), said(B, '2026-11-20T10:00:00Z')] }, onMain: [M, B], views: { [M]: green } });
    for (let run = 0; run < 3; run += 1) {
      await reconcileAgentTasks(db, { github: gh, notify: async () => null });
      db.clock = new Date(db.clock.getTime() + 7 * HOUR);
    }
    expect(task).toMatchObject({ status: 'done', already_fixed_sha: M, already_fixed_state: 'verified', merge_commit_sha: M, pr_number: null });
    expect(gh.onDefaultBranch.mock.calls.map(([, sha]) => sha)).toEqual([M]);
    expect(heard).toHaveBeenCalledTimes(1);
    expect(noticeText(task)).toBe(`Done: for task #17, commit ${M.slice(0, 7)} on the main branch already fixes it, and a review confirmed that. Run read_app_log and check the fix.`);
  });
});

describe('"already fixed" for a job whose pull request was closed', () => {
  test('a job with a closed pull request, then a verified "already fixed", reaches done and then stays still', async () => {
    const said = { body: `Nothing to build.\n${alreadyFixedMarker(KEY, M)}\n\n${CTO}`, author_association: 'OWNER', created_at: '2026-11-20T12:00:00Z' };
    const db = catchUpDb();
    // As the webhook left it: the pull request closed, then the signed comment on the issue recorded.
    const task = job(db, {
      status: 'closed', pr_number: 77, pr_url: 'u77', pr_head_sha: A, notice_key: null,
      already_fixed_sha: M, already_fixed_state: 'claimed', review_state: 'approved', review_sha: M, review_kind: 'comment', review_at: '2026-11-20T12:00:00Z',
    });
    const gh = github({
      pulls: { 77: pull({ state: 'closed' }) },
      comments: { 17: [said], 77: [] },
      onMain: [M],
      views: { [A]: { runs: [suite('failure')], status: {} }, [M]: green },
    });
    const notify = jest.fn(async () => 'mail-1');
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(task).toMatchObject({
      status: 'done', already_fixed_sha: M, already_fixed_state: 'verified', merge_commit_sha: M,
      review_state: 'approved', review_sha: M, checks_sha: M, checks_confirmed: 'passed', blocker: null,
    });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['done']);
    // Later runs leave it alone: no rewrite back and forth.
    const rev = task.rev;
    for (let run = 0; run < 3; run += 1) {
      db.clock = new Date(db.clock.getTime() + 7 * HOUR);
      await reconcileAgentTasks(db, { github: gh, notify });
    }
    expect(task.rev).toBe(rev);
    expect(heard).toHaveBeenCalledTimes(1);
  });
});

describe('what is owed is never lost', () => {
  test('a "done" notice claimed by a run that then stopped is sent by the catch-up, even with the next job already released', async () => {
    const db = catchUpDb();
    // A run claimed the done notice and stopped before sending; the release had gone out already.
    const task = linked(db, {
      status: 'done', notice_key: 'merged:77', notice_owed: 'done:77', notice_claimed_at: new Date(db.clock), notice_tries: 1,
      released_at: new Date(db.clock), merge_commit_sha: M, updated_at: new Date(db.clock.getTime() - 40 * 24 * HOUR),
    });
    const notify = jest.fn(async () => 'mail-1');
    db.clock = new Date(db.clock.getTime() + 4 * MIN);
    expect((await reconcileAgentTasks(db, { github: github(), notify })).seen).toBe(1);
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['done']);
    expect(task).toMatchObject({ notice_key: 'done:77', notice_owed: null });
  });

  test('a failed "open" notice whose pull request closed during the wait is not owed any more, nor always due', async () => {
    const db = catchUpDb();
    const task = linked(db, { notice_key: null, notice_owed: 'pr_open:77', notice_tries: 1, notice_next_at: new Date(db.clock.getTime() + MIN), notice_error: 'MAIL_DOWN' });
    const notify = jest.fn(async () => 'mail-1');
    const gh = github({ pulls: { 77: pull({ state: 'closed' }) } });
    await reconcileAgentTasks(db, { github: gh, notify });
    expect(task).toMatchObject({ status: 'closed', notice_owed: null, notice_next_at: null });
    expect(notify).not.toHaveBeenCalled();
    // Ten minutes on it is not picked again just for that notice (a row left from before, with the old notice, neither).
    task.notice_owed = 'pr_open:77';
    task.updated_at = new Date(db.clock.getTime() - 40 * 24 * HOUR);
    db.clock = new Date(db.clock.getTime() + 10 * MIN);
    expect((await reconcileAgentTasks(db, { github: gh, notify })).seen).toBe(0);
    expect(noticeProblem({ ...task, notice_owed: null })).toBeNull();
  });

  test('a notice given up inside the catch-up is logged with a code', async () => {
    const db = catchUpDb();
    linked(db, { notice_key: null, notice_owed: 'pr_open:77', notice_tries: MOST_TRIES - 1, notice_next_at: new Date(db.clock.getTime() - MIN) });
    const notify = jest.fn(async () => { throw Object.assign(new Error('agent row gone'), { code: 'AGENT_GONE' }); });
    const counts = await reconcileAgentTasks(db, { github: github({ pulls: { 77: pull() } }), notify });
    expect(counts).toMatchObject({ gaveUp: 1 });
    expect(logged.some((line) => line.includes('coding job notice given up') && line.includes('AGENT_GONE') && !line.includes('agent row gone'))).toBe(true);
  });

  test('after a failed GitHub read, what is owed is worked out from the row as it is now', async () => {
    const db = catchUpDb();
    const task = linked(db, { notice_key: null });
    const gh = github({ pulls: {} });
    // While GitHub is being asked (and fails), a delivery moves the job to done; its open notice went out earlier.
    gh.pull = jest.fn(async () => {
      Object.assign(task, { status: 'done', notice_key: 'pr_open:77', merge_commit_sha: M });
      throw Object.assign(new Error('Not Found'), { status: 404 });
    });
    const notify = jest.fn(async () => 'mail-1');
    expect(await reconcileAgentTasks(db, { github: gh, notify })).toMatchObject({ failed: 1 });
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['done']);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test('each job is marked asked at the run\'s start, not after its own reads', async () => {
    const db = catchUpDb();
    const task = linked(db);
    const start = new Date(db.clock);
    const gh = github({ pulls: { 77: pull() }, views: { [A]: green } });
    gh.pull = jest.fn(async () => {
      db.clock = new Date(db.clock.getTime() + 30_000); // the reads take half a minute
      return pull();
    });
    await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    expect(task.checked_at.getTime()).toBe(start.getTime());
  });
});

describe('limits', () => {
  test('more jobs than one run takes are not starved: the longest unasked go first', async () => {
    const db = catchUpDb();
    for (let n = 1; n <= 65; n += 1) job(db, { task_key: null, issue_number: n });
    const gh = github();
    expect((await reconcileAgentTasks(db, { github: gh, notify: async () => null })).seen).toBe(60);
    db.clock = new Date(db.clock.getTime() + MIN);
    const second = await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    expect(second.seen).toBe(5);
    expect(db.rows.every((row) => row.checked_at)).toBe(true);
  });

  test('a job that does not change is asked about less and less often, but one with something owed is always due', async () => {
    const db = catchUpDb();
    const task = linked(db, { status: 'merged', notice_key: 'merged:77', updated_at: new Date(db.clock.getTime() - 3 * 24 * HOUR) });
    const gh = github({ pulls: { 77: pull({ merged: true, state: 'closed' }) }, views: { [A]: { runs: [suite(null)], status: {} } } });
    const run = () => reconcileAgentTasks(db, { github: gh, notify: async () => null });
    const forward = (ms) => { db.clock = new Date(db.clock.getTime() + ms); };
    await run();
    task.updated_at = new Date(db.clock.getTime() - 3 * 24 * HOUR);
    expect(gh.pull).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 6; i += 1) { forward(10 * MIN); await run(); }
    expect(gh.pull).toHaveBeenCalledTimes(1);
    forward(SLOWEST_HOURS * HOUR);
    await run();
    expect(gh.pull).toHaveBeenCalledTimes(2);
    // A job that changed a few minutes ago is asked about on the next run.
    task.updated_at = new Date(db.clock);
    forward(10 * MIN);
    await run();
    expect(gh.pull).toHaveBeenCalledTimes(3);
    task.notice_owed = 'merged:77';
    task.notice_key = null;
    forward(MIN);
    expect((await run()).seen).toBe(1);
  });

  test('one job GitHub cannot answer for does not stop the others, and waits its turn instead of going first every run', async () => {
    const db = catchUpDb();
    const task = linked(db);
    const gone = job(db, { task_key: null, issue_number: 18, status: 'pr_open', pr_number: 90, pr_url: 'u90', notice_key: null });
    // Its pull request is gone on GitHub, and its "open" notice is still owed: the notice goes out all the same.
    const notify = jest.fn(async () => 'mail-1');
    const gh = github({ pulls: { 77: pull() } });
    expect(await reconcileAgentTasks(db, { github: gh, notify })).toMatchObject({ seen: 2, failed: 1 });
    expect(task.checked_at).toBeTruthy();
    expect(gone.checked_at).toBeTruthy();
    expect(gone.notice_key).toBe('pr_open:90');
    expect(notify.mock.calls.map(([t]) => t.pr_number)).toEqual([90]);
    expect(logged.some((line) => line.includes('catch-up failed for one job') && line.includes('"taskId":"2"'))).toBe(true);
    // A minute later it is not asked again.
    db.clock = new Date(db.clock.getTime() + MIN);
    expect((await reconcileAgentTasks(db, { github: gh, notify: async () => null })).seen).toBe(0);
  });

  test('a job due every ten minutes is asked on the timer\'s next run, not the one after', async () => {
    const db = catchUpDb();
    const task = linked(db);
    const gh = github({ pulls: { 77: pull() }, views: { [A]: green } });
    await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    // The run took a few seconds, so the next timer run comes a little under ten minutes after checked_at.
    task.checked_at = new Date(db.clock.getTime() + 5000);
    task.updated_at = new Date(db.clock);
    db.clock = new Date(db.clock.getTime() + 10 * MIN);
    expect((await reconcileAgentTasks(db, { github: gh, notify: async () => null })).seen).toBe(1);
  });

  test('when a delivery lands during the read, the older picture rebuilds neither the checks nor the review', async () => {
    const db = catchUpDb();
    const task = linked(db, { checks_sha: A });
    // GitHub's picture has no review yet; while it is read, the webhook hears the clean review of A.
    const gh = github({ pulls: { 77: pull() }, comments: { 77: [] }, views: { [A]: green } });
    gh.checksView = jest.fn(async () => {
      await reviseTask(db, task.id, () => ({ review_state: 'approved', review_sha: A, review_kind: 'comment', review_at: '2026-11-20T10:00:00Z' }));
      return green;
    });
    await reconcileAgentTasks(db, { github: gh, notify: async () => null });
    expect(task).toMatchObject({ review_state: 'approved', review_sha: A, checks_confirmed: null });
  });

  test('runs shortly after start-up and then on a timer', () => {
    jest.useFakeTimers();
    try {
      const ran = jest.fn(async () => ({}));
      startAgentTaskReconciler({ db: {}, everyMs: 1000, firstMs: 100, run: ran });
      startAgentTaskReconciler({ db: {}, everyMs: 1000, firstMs: 100, run: ran });
      jest.advanceTimersByTime(150);
      expect(ran).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(2000);
      expect(ran).toHaveBeenCalledTimes(3);
    } finally {
      stopAgentTaskReconciler();
      jest.useRealTimers();
    }
  });
});
