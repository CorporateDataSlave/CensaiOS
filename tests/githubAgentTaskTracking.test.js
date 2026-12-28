import { jest } from '@jest/globals';
import crypto from 'node:crypto';
import fs from 'node:fs';
import request from 'supertest';

// A coding job is followed from its pull request to a proven finish
// (server/github/agentTasks.js and the agentTask*.js files beside it,
// taskMarker.js). GitHub and the database are made up; the linking, status,
// notice and release rules are the real ones. Pat Example owns this computer
// (user 1), Sam Example is a teammate (user 2).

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

const { createGithubTaskIssue } = await import('../server/tools/handlers/git/agentTask.js');
const { createGithubAgentWebhookRouter } = await import('../server/routes/githubAgentWebhook.js');
const { onTaskDone, noticeText, retryMinutes, sendTaskNotice, settleTask, taskRepoNotApproved, reviseTask, MOST_TRIES } = await import('../server/github/agentTasks.js');
const { taskMarker, taskKeysIn, alreadyFixedMarker } = await import('../server/github/taskMarker.js');
const { fakeTaskDb } = await import('./helpers/fakeAgentTaskDb.js');
const express = (await import('express')).default;

const REPO = 'pat-example/made-up-repo';
const SECRET = 'made-up-webhook-secret';
const KEY = '11111111-2222-4333-8444-555555555555';
const OTHER_KEY = '99999999-2222-4333-8444-555555555555';
const A = 'a1'.repeat(20);
const B = 'b2'.repeat(20);
const M = 'c3'.repeat(20);
const URL77 = 'https://made-up.example/pull/77';
const CTO = '\u2014 CTO';

function setup({ notify = jest.fn(async () => 'mail-1') } = {}) {
  const db = fakeTaskDb();
  db.add({ id: '7', task_key: KEY, repo: REPO, issue_number: 17, issue_url: 'i17', workspace_id: 'made-up-board', agent_id: 'atlas', created_by: 1, worker: 'claude' });
  const app = express();
  app.use('/api/webhooks/github-agent', express.raw({ type: '*/*', limit: '2mb' }));
  app.use(express.json());
  app.use('/api/webhooks', createGithubAgentWebhookRouter({ db, notify }));
  return { db, notify, app, task: db.rows[0] };
}
const sign = (body) => `sha256=${crypto.createHmac('sha256', SECRET).update(body).digest('hex')}`;
const send = (app, event, payload) => {
  const body = JSON.stringify(payload);
  return request(app).post('/api/webhooks/github-agent')
    .set('Content-Type', 'application/json').set('X-GitHub-Event', event).set('X-Hub-Signature-256', sign(body)).send(body);
};
const MARK = taskMarker(KEY);
const pull = ({ number = 77, body = `Builds it.\n\n${MARK}`, ref = 'claude/wave-fixture', sha = A, files = 3, merged = false, state = 'open', from = REPO, created = '2026-11-10T00:00:00Z' } = {}) => ({
  number, html_url: `https://made-up.example/pull/${number}`, body, state, merged, created_at: created,
  merge_commit_sha: merged ? M : 'f'.repeat(40), changed_files: files,
  head: { ref, sha, repo: { full_name: from } },
});
const pr = (action, options) => ({ action, repository: { full_name: REPO }, pull_request: pull(options) });
const mergedPull = (options) => pr('closed', { merged: true, state: 'closed', ...options });
const comment = (body, { number = 77, onPull = true, who = 'OWNER', at = '2026-11-20T10:00:00Z' } = {}) => ({
  action: 'created', repository: { full_name: REPO },
  issue: { number, ...(onPull ? { pull_request: {} } : {}) },
  comment: { body, author_association: who, created_at: at, updated_at: at },
});
const cleanWords = (sha) => `Independent bug review on head ${sha.slice(0, 7)}: clean. Read every changed file. Safe to merge.\n\n${CTO}`;
const review = (sha, options) => comment(cleanWords(sha), options);
const formal = (action, state, at = '2026-11-20T11:00:00Z') => ({
  action, repository: { full_name: REPO }, pull_request: { number: 77 },
  review: { state, commit_id: A, author_association: 'OWNER', submitted_at: at, body: '' },
});
const check = (sha, conclusion = 'success', name = 'ci (22.x)') => ({
  action: 'completed', repository: { full_name: REPO },
  check_run: { name, head_sha: sha, status: conclusion ? 'completed' : 'in_progress', conclusion },
});
// What the catch-up does after reading GitHub's whole view of the latest commit.
const confirm = (db, word = 'passed') => reviseTask(db, '7', () => ({ checks_confirmed: word }));

beforeEach(() => {
  logged.length = 0;
  process.env.GITHUB_AGENT_WEBHOOK_SECRET = SECRET;
});
afterAll(() => { delete process.env.GITHUB_AGENT_WEBHOOK_SECRET; });

describe('the line that ties a pull request to its job', () => {
  test('a claude/wave-fixture pull request carrying the job\'s own key links to its job', async () => {
    const { app, task, notify } = setup();
    const res = await send(app, 'pull_request', pr('opened'));
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ received: true, matched: true });
    expect(task).toMatchObject({ status: 'pr_open', pr_number: 77, pr_url: URL77, pr_head_sha: A, pr_changed_files: 3 });
    expect(task.blocker).toBe('Waiting for checks; waiting for an independent review.');
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0][0]).toMatchObject({ id: '7', status: 'pr_open', pr_number: 77 });
  });

  test('nothing else does: Fixes #17, another job\'s key, the key as an example, the wrong branch, a fork, an older pull request', async () => {
    const { app, db, task, notify } = setup();
    // Another install's "job 7" in the same repository: same number, its own key.
    db.add({ id: '8', task_key: null, repo: REPO, issue_number: 18, issue_url: 'i18', agent_id: 'nexus', worker: 'claude' });
    const tries = [
      pr('opened', { body: 'Fixes #17' }),
      pr('opened', { body: taskMarker(OTHER_KEY) }),
      pr('opened', { body: '<!-- censai-task: 7 -->\n<!-- censai-task: 8 -->' }),
      pr('opened', { body: `The format is \`${MARK}\`:\n\n\`\`\`\n${MARK}\n\`\`\`` }),
      pr('opened', { ref: 'grok/wave-fixture' }),
      pr('opened', { ref: 'feature/wave-fixture' }),
      pr('opened', { from: 'someone-else/fork' }),
      pr('opened', { created: '2026-10-01T00:00:00Z' }),
      pr('closed', { body: 'Fixes #17', merged: true, state: 'closed' }),
    ];
    for (const payload of tries) {
      const res = await send(app, 'pull_request', payload);
      expect(res.body).toEqual({ received: true, matched: false });
    }
    expect(db.rows.map((row) => [row.status, row.pr_number])).toEqual([['open', null], ['open', null]]);
    expect(task.status).toBe('open');
    expect(notify).not.toHaveBeenCalled();
  });

  test('the issue an agent files carries the line in a code block, and the row keeps the key', async () => {
    const db = fakeTaskDb();
    const createIssue = jest.fn(async () => ({ number: 30, html_url: 'u30' }));
    const out = JSON.parse(await createGithubTaskIssue('atlas', { title: 'T', goal: 'G', steps: ['s'], acceptance: ['a'], worker: 'claude', repo: 'oogalieboogalie/Homebase' },
      { userId: 1, workspaceId: 'made-up-board' }, { db, createIssue, env: {} }));
    expect(out.task_marker).toBe(taskMarker(out.task_key));
    expect(db.rows[0].task_key).toBe(out.task_key);
    const issueBody = createIssue.mock.calls[0][2];
    expect(issueBody).toContain(`\`\`\`\n${out.task_marker}\n\`\`\``);
    // The issue itself is not a claim, and two jobs never share a key.
    expect(taskKeysIn(issueBody)).toEqual([]);
    const again = JSON.parse(await createGithubTaskIssue('atlas', { title: 'T', goal: 'G', steps: ['s'], acceptance: ['a'], repo: 'oogalieboogalie/Homebase' },
      { userId: 1 }, { db, createIssue: jest.fn(async () => ({ number: 31, html_url: 'u31' })), env: {} }));
    expect(again.task_key).not.toBe(out.task_key);
  });
});

describe('the whole life of a pull request', () => {
  test('closed then reopened goes back to pr_open, and new commits make an older review "for an older commit"', async () => {
    const { app, db, task, notify } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A));
    await send(app, 'issue_comment', review(A));
    expect(task).toMatchObject({ checks_state: 'unconfirmed', checks_sha: A, review_state: 'approved', review_sha: A });
    expect(task.blocker).toBe('Only some checks have reported so far, and they passed.');
    await confirm(db);
    expect(task.blocker).toBe('The checks and the review of the latest commit are good: waiting for the merge.');

    const before = task.pr_head_at;
    await send(app, 'pull_request', pr('synchronize', { sha: B }));
    expect(task.pr_head_sha).toBe(B);
    expect(task.pr_head_at).not.toBe(before);
    expect(task).toMatchObject({ checks_state: null, checks_confirmed: null, review_sha: A });
    expect(task.blocker).toBe('Waiting for checks; the review is for an older commit.');

    await send(app, 'pull_request', pr('closed', { sha: B, state: 'closed' }));
    expect(task).toMatchObject({ status: 'closed', blocker: 'The pull request was closed without merging.' });
    await send(app, 'pull_request', pr('reopened', { sha: B }));
    expect(task.status).toBe('pr_open');
    expect(task.updated_at).toBeInstanceOf(Date);
    // One "open" notice for this pull request, however often it opens.
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['pr_open']);
  });

  test('checks and the merge-bot line are kept for the latest commit only, and a new result asks for a fresh confirmation', async () => {
    const { app, db, task } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A, null));
    expect(task.blocker).toContain('Waiting for checks');
    await confirm(db);
    await send(app, 'check_run', check(A, 'failure'));
    await send(app, 'check_run', check(A, 'success', 'lint'));
    expect(task).toMatchObject({ checks_state: 'failed', checks_confirmed: null });
    expect(task.blocker).toContain('A check failed on the latest commit');
    await send(app, 'status', { repository: { full_name: REPO }, sha: A, context: 'deploy', state: 'pending' });
    expect(task.checks_detail).toEqual({ 'run:ci (22.x)': 'failed', 'run:lint': 'passed', 'status:deploy': 'pending' });
    // A check on some other commit is nobody's.
    expect((await send(app, 'check_run', check(B))).body).toEqual({ received: true, matched: false });

    await send(app, 'issue_comment', comment('merge-bot: not merging yet, this PR a check failed. Push a fix and it gets another look.', { at: '2099-01-01T00:00:00Z' }));
    expect(task.blocker).toContain('the merge-bot said: not merging yet, this PR a check failed. Push a fix and it gets another look');
    expect(task.review_state).toBeNull();
    await send(app, 'pull_request', pr('synchronize', { sha: B }));
    expect(task.merge_bot_note).toBeNull();
    expect(task.checks_detail).toEqual({});
  });
});

describe('what counts as a review', () => {
  const a7 = A.slice(0, 7);

  test('the latest verdict on the latest commit wins, and shows as the blocker', async () => {
    const { app, task } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'issue_comment', comment(`Review of head ${a7}: 2 real findings. Do not merge.\n\n${CTO}`, { at: '2026-11-20T10:00:00Z' }));
    expect(task).toMatchObject({ review_state: 'not_clean', review_sha: A });
    expect(task.blocker).toContain('the review of the latest commit was not clean');
    await send(app, 'issue_comment', review(A, { at: '2026-11-20T11:00:00Z' }));
    expect(task.review_state).toBe('approved');
    // A later word about an older commit does not replace the verdict on the latest one.
    await send(app, 'issue_comment', review(B, { at: '2026-11-20T12:00:00Z' }));
    expect(task).toMatchObject({ review_state: 'approved', review_sha: A });
    await send(app, 'issue_comment', comment(`Needs changes on ${a7} after all.`, { at: '2026-11-20T13:00:00Z' }));
    expect(task.review_state).toBe('changes_requested');
    expect(task.blocker).toContain('the review asked for changes');
    // An earlier comment arriving late does not undo it.
    await send(app, 'issue_comment', review(A, { at: '2026-11-20T11:30:00Z' }));
    expect(task.review_state).toBe('changes_requested');
  });

  test('taking back GitHub\'s own review cancels that review only, never a signed comment on the same commit', async () => {
    const { app, task } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'issue_comment', review(A, { at: '2026-11-20T12:00:00Z' }));
    await send(app, 'pull_request_review', formal('dismissed', 'dismissed'));
    expect(task).toMatchObject({ review_state: 'approved', review_kind: 'comment' });

    await send(app, 'pull_request_review', formal('submitted', 'approved', '2026-11-20T13:00:00Z'));
    expect(task.review_kind).toBe('formal');
    await send(app, 'pull_request_review', formal('dismissed', 'dismissed', '2026-11-20T13:00:00Z'));
    expect(task).toMatchObject({ review_state: null, review_sha: null });
  });
});

describe('an honest webhook, and nothing owed is lost', () => {
  test('a failed notice gives a 5xx, and the delivery sent again sends exactly one notice', async () => {
    const notify = jest.fn().mockRejectedValueOnce(new Error('mail is down')).mockResolvedValue('mail-1');
    const { app, db, task } = setup({ notify });
    const first = await send(app, 'pull_request', pr('opened'));
    expect(first.status).toBe(503);
    expect(first.body.error).toMatch(/could not be told yet/);
    expect(task).toMatchObject({ status: 'pr_open', notice_key: null, notice_owed: 'pr_open:77', notice_tries: 1 });

    // Sent again at once, it is still owed and waits a minute before the next try.
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(1);
    db.clock = new Date(db.clock.getTime() + 61_000);
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(task).toMatchObject({ notice_key: 'pr_open:77', notice_owed: null });
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    // Two tries, one that went out, and no third.
    expect(notify).toHaveBeenCalledTimes(2);
    expect(logged.join('\n')).not.toContain('mail is down');
  });

  test('a notice whose "sent" was never written down is tried again a few minutes later, not lost and not doubled at once', async () => {
    const { app, db, task, notify } = setup();
    // The mail went out, then the database dropped before "sent" was saved (the same as the app stopping there).
    db.failNext = /^UPDATE agent_github_tasks SET notice_key = \$2, notice_owed = NULL/;
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(500);
    expect(task).toMatchObject({ notice_key: null, notice_owed: 'pr_open:77' });
    // At once, nobody sends a second copy: the first try may still be on its way.
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(1);
    // A few minutes on, the claim is old and the next delivery (or the catch-up) tries again.
    db.clock = new Date(db.clock.getTime() + 4 * 60_000);
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(2);
    expect(task).toMatchObject({ notice_key: 'pr_open:77', notice_owed: null });
  });

  test('a try after the mail layer\'s 5-minute window finds the mail that did go out and stores no second copy', async () => {
    const stored = [];
    // The real notice, through a mail layer that stores what it is handed, the way the mail table keeps it.
    const sendMail = jest.fn(async (from, to, content, opts) => {
      stored.push({ idempotency_key: opts.idempotencyKey, to_agent: to, workspace_id: opts.workspaceId });
      return 'mail-1';
    });
    const notify = jest.fn((row) => sendTaskNotice(row, { sendMail }));
    const { app, db, task } = setup({ notify });
    db.messages = stored;
    db.failNext = /^UPDATE agent_github_tasks SET notice_key = \$2, notice_owed = NULL/;
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(500);
    // Ten minutes on: the claim is old and the mail layer's own 5-minute check no longer covers it.
    db.clock = new Date(db.clock.getTime() + 10 * 60_000);
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(stored).toHaveLength(1);
    expect(task).toMatchObject({ notice_key: 'pr_open:77', notice_owed: null });
  });

  test('while another run is sending the "done" notice, the next job is not released before it went out', async () => {
    const heard = jest.fn();
    const stop = onTaskDone(heard);
    try {
      const { db, task } = setup();
      Object.assign(task, { status: 'done', pr_number: 77, pr_url: URL77, notice_key: 'merged:77', merge_commit_sha: M });
      let finish;
      const sending = new Promise((resolve) => { finish = resolve; });
      // The first run's mail is on its way (it might crash here); the second run comes in meanwhile.
      const notify = jest.fn().mockImplementationOnce(() => sending).mockResolvedValue('mail-2');
      const first = settleTask(db, db.copy(task), { notify });
      await new Promise((resolve) => setImmediate(resolve));
      const second = await settleTask(db, db.copy(task), { notify });
      expect(second.notice).toMatchObject({ waiting: true });
      expect(second.released).toBeNull();
      expect(heard).not.toHaveBeenCalled();
      expect(notify).toHaveBeenCalledTimes(1);
      finish('mail-1');
      expect(await first).toEqual({ notice: true, released: true });
      expect(heard).toHaveBeenCalledTimes(1);
      expect(task).toMatchObject({ notice_key: 'done:77', notice_owed: null });
    } finally {
      stop();
    }
  });

  test('a notice for a state the job has left is no longer owed: the pull request closed before the "open" notice could go out', async () => {
    const notify = jest.fn().mockRejectedValueOnce(Object.assign(new Error('mail is down'), { code: 'MAIL_DOWN' })).mockResolvedValue('mail-1');
    const { app, db, task } = setup({ notify });
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(503);
    expect(task).toMatchObject({ notice_owed: 'pr_open:77' });
    // During the wait before the next try, the pull request is closed.
    await send(app, 'pull_request', pr('closed', { state: 'closed' }));
    expect(task).toMatchObject({ status: 'closed', notice_owed: null, notice_claimed_at: null, notice_next_at: null });
    db.clock = new Date(db.clock.getTime() + 31 * 60_000);
    expect((await send(app, 'pull_request', pr('closed', { state: 'closed' }))).status).toBe(200);
    expect(notify).toHaveBeenCalledTimes(1);
    // The job list makes no promise of another try.
    const listed = JSON.parse(await createGithubTaskIssue('atlas', { list_jobs: true }, { workspaceId: 'made-up-board' }, { db }));
    expect(listed.jobs[0].notice_problem).toBeNull();
  });

  test('a burst of deliveries for a failing notice uses one try, not all of them', async () => {
    const notify = jest.fn().mockRejectedValue(Object.assign(new Error('mail is down'), { code: 'MAIL_DOWN' }));
    const { app, db, task } = setup({ notify });
    const answers = [];
    for (let i = 0; i < MOST_TRIES; i += 1) answers.push((await send(app, 'pull_request', pr('opened'))).status);
    expect(answers).toEqual([503, 200, 200, 200, 200]);
    expect(notify).toHaveBeenCalledTimes(1);
    expect(task).toMatchObject({ notice_owed: 'pr_open:77', notice_tries: 1, notice_key: null });
    // Each failed try waits longer before the next: 1, 2, 4, 8 minutes.
    expect([1, 2, 3, 4, 5, 9].map(retryMinutes)).toEqual([1, 2, 4, 8, 16, 30]);
    db.clock = new Date(db.clock.getTime() + 61_000);
    await send(app, 'pull_request', pr('opened'));
    expect(notify).toHaveBeenCalledTimes(2);
    db.clock = new Date(db.clock.getTime() + 61_000);
    await send(app, 'pull_request', pr('opened'));
    expect(notify).toHaveBeenCalledTimes(2);
    expect(logged.join('\n')).not.toContain('NOTICE_WAITING');
  });

  test('a notice that can never go out is given up with its reason, stops the 5xx and does not hold back the release', async () => {
    const heard = jest.fn();
    const stop = onTaskDone(heard);
    try {
      const notify = jest.fn().mockRejectedValue(Object.assign(new Error('agent row gone'), { code: 'AGENT_GONE' }));
      const { app, db, task } = setup({ notify });
      await send(app, 'pull_request', pr('opened'));
      await send(app, 'check_run', check(A));
      await send(app, 'issue_comment', review(A));
      await confirm(db);
      task.notice_tries = 0;
      const answers = [];
      for (let i = 0; i < MOST_TRIES + 1; i += 1) {
        answers.push((await send(app, 'pull_request', mergedPull())).status);
        db.clock = new Date(db.clock.getTime() + 31 * 60_000); // past the wait before the next try
      }
      expect(answers).toEqual([503, 503, 503, 503, 200, 200]);
      expect(task).toMatchObject({ status: 'done', notice_key: 'done:77', notice_error: `gave up after ${MOST_TRIES} tries: AGENT_GONE` });
      expect(heard).toHaveBeenCalledTimes(1);
      expect(task.released_at).toBeTruthy();
      // People see why, in plain words, where the jobs are listed.
      const listed = JSON.parse(await createGithubTaskIssue('atlas', { list_jobs: true }, { workspaceId: 'made-up-board' }, { db }));
      expect(listed.jobs[0].notice_problem).toBe(`The agent could not be told about this job: it was tried ${MOST_TRIES} times and then given up.`);
    } finally {
      stop();
    }
  });

  test('a delivery that could not be saved gives a 5xx and is applied in full when sent again', async () => {
    const { app, db, task, notify } = setup();
    db.failNext = /^UPDATE agent_github_tasks SET .* rev = rev \+ 1/;
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(500);
    expect(task.status).toBe('open');
    expect(notify).not.toHaveBeenCalled();
    expect((await send(app, 'pull_request', pr('opened'))).status).toBe(200);
    expect(task.status).toBe('pr_open');
    expect(notify).toHaveBeenCalledTimes(1);
  });

  test('a delivery for a repository with no job changes nothing, one it does not follow is 204, and an over-long branch number breaks nothing', async () => {
    const { app, task, notify } = setup();
    const elsewhere = pr('opened');
    elsewhere.repository.full_name = 'pat-example/other-repo';
    elsewhere.pull_request.head.repo.full_name = 'pat-example/other-repo';
    expect((await send(app, 'pull_request', elsewhere)).body).toEqual({ received: true, matched: false });
    expect((await send(app, 'pull_request', pr('assigned'))).status).toBe(204);
    expect((await send(app, 'issue_comment', { ...comment('hi'), action: 'deleted' })).status).toBe(204);
    expect((await send(app, 'pull_request', pr('opened', { number: 78, body: '', ref: 'claude/issue-99999999999-x' }))).status).toBe(200);
    expect(task.status).toBe('open');
    expect(notify).not.toHaveBeenCalled();
  });
});

describe('done means proven', () => {
  let heard;
  let stop;
  beforeEach(() => {
    heard = jest.fn();
    stop = onTaskDone(heard);
  });
  afterEach(() => stop());

  test('merged without a review of the latest commit is not done and names the gap', async () => {
    const { app, db, task, notify } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A));
    await confirm(db);
    await send(app, 'pull_request', mergedPull());
    expect(task).toMatchObject({ status: 'merged', merge_commit_sha: M, done_at: null });
    expect(task.blocker).toBe('Merged, but no independent review of the latest commit.');
    expect(noticeText(task)).toBe(`Pull request #77 for task #17 is merged: ${URL77}. Not done yet: Merged, but no independent review of the latest commit. Run read_app_log and check the fix.`);

    // A review of some earlier commit does not cover it either.
    await send(app, 'issue_comment', review(B, { at: '2026-11-20T10:00:00Z' }));
    expect(task).toMatchObject({ status: 'merged', blocker: 'Merged, but the review is for an older commit.' });
    expect(heard).not.toHaveBeenCalled();

    // The review of the latest commit, posted after the merge, finishes it.
    await send(app, 'issue_comment', review(A, { at: '2026-11-20T12:00:00Z' }));
    expect(task).toMatchObject({ status: 'done', blocker: null });
    expect(task.done_at).toBeTruthy();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard).toHaveBeenCalledWith({ taskId: '7', taskKey: KEY, repo: REPO, issueNumber: 17, prNumber: 77, mergeCommit: M, workspaceId: 'made-up-board', agentId: 'atlas' });
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['pr_open', 'merged', 'done']);
    expect(noticeText(task)).toContain(`Done: for task #17, pull request #77 is merged as ${M.slice(0, 7)}, its checks passed`);
    expect(noticeText({ ...task, checks_state: 'none' })).toContain('this repository has no checks, so none ran');
  });

  test('one early passing check is not "checks passed": it waits for GitHub\'s whole view, then is done once', async () => {
    const { app, db, task, notify } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A, 'success', 'lint'));
    await send(app, 'issue_comment', review(A));
    await send(app, 'pull_request', mergedPull());
    expect(task).toMatchObject({ status: 'merged', blocker: 'Merged, but only some checks have reported so far, and they passed.' });
    expect(heard).not.toHaveBeenCalled();

    await confirm(db);
    expect(task.status).toBe('done');
    for (let i = 0; i < 3; i += 1) expect((await send(app, 'pull_request', mergedPull())).status).toBe(200);
    expect(task.released_at).toBeTruthy();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['pr_open', 'merged', 'done']);
    // Nothing moves a finished job again.
    await send(app, 'check_run', check(A, 'failure'));
    await send(app, 'pull_request', pr('reopened'));
    expect(task.status).toBe('done');
  });

  test('a listener that fails is tried again, and nobody is told twice', async () => {
    stop();
    const flaky = jest.fn().mockRejectedValueOnce(new Error('controller is down')).mockResolvedValue();
    stop = onTaskDone(flaky);
    const { app, db, task, notify } = setup();
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A));
    await send(app, 'issue_comment', review(A));
    await confirm(db);
    expect((await send(app, 'pull_request', mergedPull())).status).toBe(503);
    expect(task).toMatchObject({ status: 'done', released_at: null });
    expect((await send(app, 'pull_request', mergedPull())).status).toBe(200);
    expect(task.released_at).toBeTruthy();
    expect(flaky).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['pr_open', 'done']);
  });

  test('a job with no board or person to tell still finishes and releases', async () => {
    const { app, db, task } = setup({ notify: null });
    Object.assign(task, { workspace_id: null, created_by: null });
    await send(app, 'pull_request', pr('opened'));
    await send(app, 'check_run', check(A));
    await send(app, 'issue_comment', review(A));
    await confirm(db);
    expect((await send(app, 'pull_request', mergedPull())).status).toBe(200);
    expect(task.status).toBe('done');
    expect(heard).toHaveBeenCalledTimes(1);
  });

  test('"already fixed" is recorded from a signed comment on the issue, the later commit wins, and it waits to be confirmed', async () => {
    const { app, task } = setup();
    const said = (sha, at, sign = CTO) => ({ ...comment('x', { number: 17, onPull: false }), comment: { body: `Nothing to build.\n${alreadyFixedMarker(KEY, sha)}\n\n${sign}`, author_association: 'OWNER', created_at: at } });
    await send(app, 'issue_comment', said(A, '2026-11-20T10:00:00Z', 'unsigned'));
    expect(task.already_fixed_sha).toBeNull();
    await send(app, 'issue_comment', said(B, '2026-11-20T11:00:00Z'));
    await send(app, 'issue_comment', said(M, '2026-11-20T12:00:00Z'));
    await send(app, 'issue_comment', said(B, '2026-11-20T11:00:00Z'));
    expect(task).toMatchObject({ status: 'open', already_fixed_sha: M, already_fixed_state: 'claimed' });
    expect(task.blocker).toBe(`A review says commit ${M.slice(0, 7)} on the main branch already fixes this; waiting to confirm that commit is there.`);
    expect(heard).not.toHaveBeenCalled();
  });
});

describe('jobs from before this tracking', () => {
  test('a job that was already merged is settled silently: it can become done, but no mail and no release', async () => {
    const heard = jest.fn();
    const stop = onTaskDone(heard);
    try {
      const { app, db, task, notify } = setup();
      Object.assign(task, { status: 'merged', pr_number: 77, pr_url: URL77, notice_key: 'merged:77', quiet: true });
      await send(app, 'pull_request', mergedPull());
      await send(app, 'check_run', check(A));
      await send(app, 'issue_comment', review(A));
      await confirm(db);
      expect(task.status).toBe('done');
      expect(notify).not.toHaveBeenCalled();
      expect(heard).not.toHaveBeenCalled();
    } finally {
      stop();
    }
  });

  test('the first start makes only merged jobs quiet, not ones whose pull request was only closed', () => {
    const sql = fs.readFileSync(new URL('../docker/100-agent-task-tracking.sql', import.meta.url), 'utf8');
    const quietLines = sql.split('\n').filter((line) => /SET quiet = TRUE/.test(line));
    expect(quietLines).toEqual(["    UPDATE agent_github_tasks SET quiet = TRUE WHERE status = 'merged';"]);
  });

  test('a quiet job that was only closed and gets a new pull request that merges is told about and released', async () => {
    const heard = jest.fn();
    const stop = onTaskDone(heard);
    try {
      const { app, db, task, notify } = setup();
      // As an earlier first start left it: pull request #76 closed before this tracking, marked quiet.
      Object.assign(task, { status: 'closed', pr_number: 76, pr_url: 'https://made-up.example/pull/76', quiet: true });
      await send(app, 'pull_request', pr('opened'));
      expect(task).toMatchObject({ status: 'pr_open', pr_number: 77, quiet: false });
      await send(app, 'check_run', check(A));
      await send(app, 'issue_comment', review(A));
      await confirm(db);
      await send(app, 'pull_request', mergedPull());
      expect(task.status).toBe('done');
      expect(notify.mock.calls.map(([t]) => t.status)).toEqual(['pr_open', 'done']);
      expect(heard).toHaveBeenCalledTimes(1);
    } finally {
      stop();
    }
  });
});

describe('approved repositories', () => {
  const job = { title: 'Add a dark mode switch', goal: 'G', steps: ['s'], acceptance: ['a'] };
  const file = async (db, { repo = 'acme/shop', userId = 1, env = {}, workspaceId = 'made-up-board' } = {}) => {
    const createIssue = jest.fn(async () => ({ number: 9, html_url: 'u' }));
    const out = await createGithubTaskIssue('atlas', { ...job, repo }, { userId, workspaceId }, { db, createIssue, env });
    return { out, createIssue };
  };
  const board = ({ permission, agent = 'atlas', on = 'made-up-board' } = {}) => {
    const db = fakeTaskDb();
    db.users = { 1: 'admin', 2: 'user' };
    db.projects = [{ id: 'p1', repo: 'Acme/Shop' }];
    if (permission) db.grants = [{ workspace_id: on, agent_id: agent, project_id: 'p1', permission }];
    return db;
  };
  const refused = `Error: ${taskRepoNotApproved('acme/shop')}`;

  test('a repository outside the approved set is refused, with how to approve it', async () => {
    const { out, createIssue } = await file(board());
    expect(out).toBe(refused);
    expect(out).toContain('add it as a project on this board');
    expect(createIssue).not.toHaveBeenCalled();
  });

  test('a project the board gave this agent to work in is accepted, whatever the capitals, under the project\'s spelling', async () => {
    const { out, createIssue } = await file(board({ permission: 'work' }), { userId: 2 });
    expect(JSON.parse(out).issue_number).toBe(9);
    expect(createIssue.mock.calls[0][0]).toBe('Acme/Shop');
  });

  test('a project on another board, or another person\'s, approves nothing, even for the owner', async () => {
    expect((await file(board({ permission: 'work', on: 'someone-elses-board' }))).out).toBe(refused);
    expect((await file(board({ permission: 'work' }), { workspaceId: null })).out).toBe(refused);
  });

  test('read only is refused, and a teammate\'s agent that was not given the project is refused', async () => {
    expect((await file(board({ permission: 'read' }))).out).toBe(refused);
    const teammate = await file(board({ permission: 'work', agent: 'nexus' }), { userId: 2 });
    expect(teammate.out).toBe(refused);
    expect(teammate.createIssue).not.toHaveBeenCalled();
  });

  test('the owner\'s agent may use any project on this board, and the env list approves a repository by name', async () => {
    expect(JSON.parse((await file(board({ permission: 'work', agent: 'nexus' }))).out).issue_number).toBe(9);
    const listed = await file(board(), { repo: 'acme/tools', userId: 2, env: { CENSAI_AGENT_TASK_REPOS: 'acme/shop, acme/tools ,not a repo' } });
    expect(listed.createIssue.mock.calls[0][0]).toBe('acme/tools');
  });

  test('a database failure while checking is said plainly, without its words', async () => {
    const db = board();
    db.failNext = /^SELECT p\.repo, wap\.agent_id/;
    const { out, createIssue } = await file(db);
    expect(out).toBe('Error: Could not check whether that repository is approved for coding jobs. Try again in a moment.');
    expect(createIssue).not.toHaveBeenCalled();
  });
});

describe('showing it', () => {
  test('list_jobs gives each job its pull request link, what it waits for and its last update', async () => {
    const { app, db } = setup();
    await send(app, 'pull_request', pr('opened'));
    db.add({ id: '9', repo: REPO, issue_number: 19, issue_url: 'i19', workspace_id: 'another-board', agent_id: 'atlas', worker: 'grok' });
    const createIssue = jest.fn();
    const out = JSON.parse(await createGithubTaskIssue('atlas', { list_jobs: true }, { userId: 1, workspaceId: 'made-up-board' }, { db, createIssue }));
    expect(createIssue).not.toHaveBeenCalled();
    expect(out.jobs).toHaveLength(1);
    expect(out.jobs[0]).toMatchObject({
      task_id: '7', task_key: KEY, issue_number: 17, status: 'pr_open', pr_number: 77, pr_url: URL77,
      waiting_for: 'Waiting for checks; waiting for an independent review.', latest_commit: A, checks: null, review: null, merge_commit: null,
    });
    expect(new Date(out.jobs[0].last_update).getTime()).toBeGreaterThan(0);
  });
});
