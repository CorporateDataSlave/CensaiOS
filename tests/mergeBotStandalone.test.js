// The merge-bot without Homebase (scripts/merge-bot/run.mjs): no database, no
// app folder, only a GitHub. A fake GitHub stands in for the real one.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { load as loadYaml } from 'js-yaml';
import { CLAIM_TTL_MS, claimBody, claimWins } from '../server/mergeBot/claim.js';
import { createGitHub } from '../server/mergeBot/github.js';
import { REVOKE_CONTEXT } from '../server/mergeBot/revokesOnGitHub.js';
import { runMergeBotTick } from '../server/mergeBot/worker.js';
import { createRevokeStore } from '../server/mergeBot/revokes.js';
import { mergeBotFact } from '../server/github/agentTaskReview.js';
import { depsFromLock, fetchDeps, integrityMatches } from '../scripts/merge-bot/fetch-deps.mjs';
import { passOverRepos } from '../scripts/merge-bot/run.mjs';
import { standaloneSettings } from '../scripts/merge-bot/settings.mjs';
import { startFakeGitHub } from './mergeBotFakeGitHub.js';
import { gatekeeperKeys } from './mergeBotSign.js';

const REPO = 'acme/widgets';
const SHA = 'c'.repeat(40);
const keys = gatekeeperKeys();
const ROOT = process.cwd();
// The public copy ships neither the Kraken check nor the workflows: those parts
// are checked here only, and skipped there (ossExport.test.js looks for quoted
// paths the public copy drops; these are only ever read after an existsSync).
const WORKFLOW = path.join(ROOT, '.github', 'workflows', 'merge-bot.yml');
const withKraken = fs.existsSync(path.join(ROOT, 'scripts', 'kraken', 'check.mjs')) ? describe : describe.skip;
const withWorkflow = fs.existsSync(WORKFLOW) ? describe : describe.skip;

function green(sha = SHA, conclusion = 'success') {
  return [{
    name: 'ci (22.x)', head_sha: sha, status: 'completed', conclusion,
    completed_at: '2026-11-11T00:00:01Z', app: { id: 15368 },
  }];
}

function readyPull(over = {}) {
  return {
    number: 12,
    headSha: SHA,
    checks: green(),
    comments: [{ body: keys.line('clear', REPO, 12, SHA), createdAt: '2026-11-11T00:00:00Z' }],
    ...over,
  };
}

function settings(over = {}) {
  return {
    ...standaloneSettings({
      MERGE_BOT_ENABLED: '1',
      MERGE_BOT_DRY_RUN: '0',
      MERGE_BOT_REPO: REPO,
      MERGE_BOT_GITHUB_TOKEN: 'test-token',
      MERGE_BOT_GATEKEEPER_PUBKEY: keys.pem,
      MERGE_BOT_CLAIM_SETTLE_MS: '20',
    }),
    ...over,
  };
}

const quietStore = () => ({ upsertRisky() {}, resolveRisky() {}, settleClosed() {} });

async function onePass(fake, over = {}) {
  const out = [];
  const result = await passOverRepos(settings(over), {
    github: createGitHub(fake.fetch),
    lock: async () => ({ ok: true }),
    store: quietStore(),
    print: (line) => out.push(line),
  });
  return { ...result, out: out.join('\n') };
}

describe('merge-bot without Homebase', () => {
  let fake;
  afterEach(async () => {
    await fake?.close();
    fake = null;
  });

  test('one pass merges a ready, green, reviewed pull request once, and leaves a merge-bot line', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()] });
    const first = await onePass(fake);
    expect(first.failed).toBe(false);
    expect(first.out).toMatch(/acme\/widgets: looked at 1 open pull request\(s\), merged 1\./);
    expect(fake.state.merges).toEqual([{ number: 12, sha: SHA, method: 'squash' }]);
    const note = fake.state.pulls.get(12).comments.find((comment) => comment.body.startsWith('merge-bot:'));
    expect(note.body).toMatch(/^merge-bot: merging commit cccccccccc now\./);

    const second = await onePass(fake);
    expect(second.out).toMatch(/looked at 0 open pull request/);
    expect(fake.state.merges).toHaveLength(1);
  });

  // The fake lets a second merge through, so only the claim keeps this at one.
  test('two passes at the same moment send one merge to GitHub, and the loser takes its claim back', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()] });
    const passes = await Promise.all([onePass(fake), onePass(fake)]);
    expect(fake.state.merges).toHaveLength(1);
    const said = passes.map((pass) => pass.out.split('\n')[1]).sort();
    expect(said).toEqual(['  #12: another merge-bot claimed it first', '  #12: merged']);
    const claims = fake.state.pulls.get(12).comments.filter((comment) => comment.body.startsWith('merge-bot:'));
    expect(claims).toHaveLength(1);
  });

  test('when a new comment shows in lists only later, the claim rule still sends one merge', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()], commentShowsAfterMs: 150 });
    const passes = await Promise.all([onePass(fake, { claimSettleMs: 100 }), onePass(fake, { claimSettleMs: 100 })]);
    expect(fake.state.merges).toHaveLength(1);
    expect(passes.map((pass) => pass.out.split('\n')[1]).sort())
      .toEqual(['  #12: another merge-bot claimed it first', '  #12: merged']);
  });

  test('a "needs changes" written while the claim waits stops the merge', async () => {
    fake = await startFakeGitHub({
      repo: REPO,
      pulls: [readyPull()],
      onComment: (pull, comment, add) => {
        if (comment.body.startsWith('merge-bot:')) add(`Needs changes on ${SHA.slice(0, 10)}: one more thing.`);
      },
    });
    const pass = await onePass(fake);
    expect(pass.out).toMatch(/#12: no signed review clears its newest commit/);
    expect(fake.state.merges).toEqual([]);
    expect(fake.state.pulls.get(12).comments.some((comment) => comment.body.startsWith('merge-bot:'))).toBe(false);
    expect(fake.state.statuses.get(SHA)).toEqual([expect.objectContaining({ context: REVOKE_CONTEXT })]);
  });

  test('failing checks or a conflict: nothing merged and nothing written, as inside Homebase', async () => {
    fake = await startFakeGitHub({
      repo: REPO,
      pulls: [
        readyPull({ checks: green(SHA, 'failure') }),
        readyPull({
          number: 13,
          headSha: 'd'.repeat(40),
          checks: green('d'.repeat(40)),
          mergeable: false,
          comments: [{ body: keys.line('clear', REPO, 13, 'd'.repeat(40)), createdAt: '2026-11-11T00:00:00Z' }],
        }),
      ],
    });
    const pass = await onePass(fake);
    expect(pass.failed).toBe(false);
    expect(pass.out).toMatch(/#12: the CI check failed/);
    expect(pass.out).toMatch(/#13: GitHub says it cannot merge/);
    expect(fake.state.merges).toEqual([]);
    expect(fake.state.writes).toEqual([]);
  });

  test('a turned-down commit stays turned down after the comment is deleted, with no file and no database', async () => {
    fake = await startFakeGitHub({
      repo: REPO,
      pulls: [readyPull({
        comments: [
          { body: keys.line('clear', REPO, 12, SHA), createdAt: '2026-11-11T00:00:00Z' },
          { body: `Needs changes on ${SHA.slice(0, 10)}: the list is still empty.`, createdAt: '2026-11-11T00:00:02Z' },
        ],
      })],
    });
    await onePass(fake);
    expect(fake.state.statuses.get(SHA)).toEqual([expect.objectContaining({ context: REVOKE_CONTEXT, state: 'failure' })]);
    fake.state.pulls.get(12).comments.splice(1, 1);
    const again = await onePass(fake);
    expect(again.out).toMatch(/#12: no signed review clears its newest commit/);
    expect(fake.state.merges).toEqual([]);
    expect(fake.state.statuses.get(SHA)).toHaveLength(1);
  });

  test('a pass that cannot reach GitHub is a failure', async () => {
    fake = await startFakeGitHub({ repo: 'acme/other', pulls: [] });
    const pass = await onePass(fake);
    expect(pass.failed).toBe(true);
    expect(pass.out).toMatch(/no pass, the open pull requests could not be read/);
  });
});

withKraken('two merge-bot processes', () => {
  let fake;
  let dir;
  afterEach(async () => {
    await fake?.close();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  function run(env) {
    return new Promise((resolve) => {
      const child = spawn(process.execPath, [path.join(ROOT, 'scripts/merge-bot/run.mjs'), '--once'], { cwd: ROOT, env });
      let out = '';
      child.stdout.on('data', (chunk) => { out += chunk; });
      child.stderr.on('data', (chunk) => { out += chunk; });
      child.on('close', (code) => resolve({ code, out }));
    });
  }

  test('started together against one GitHub, one merge reaches GitHub and the other steps back', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()], delayMs: 10 });
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-bot-two-'));
    const env = { ...process.env };
    for (const name of ['GH_TOKEN', 'GITHUB_TOKEN', 'MERGE_BOT_REPOS', 'MERGE_BOT_BASE', 'MERGE_BOT_CI_CHECK']) delete env[name];
    Object.assign(env, {
      MERGE_BOT_ENABLED: '1',
      MERGE_BOT_DRY_RUN: '0',
      MERGE_BOT_REPO: REPO,
      MERGE_BOT_GITHUB_TOKEN: 'test-token',
      MERGE_BOT_GATEKEEPER_PUBKEY: keys.pem,
      MERGE_BOT_CLAIM_SETTLE_MS: '1500',
      MERGE_BOT_TEST_GITHUB: fake.url,
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(ROOT, 'tests/mergeBotFetchToFake.mjs')).href}`,
      LOG_DIR: dir,
      CENSAI_STATE_DIR: dir,
    });
    const [a, b] = await Promise.all([run(env), run(env)]);
    expect([a.code, b.code]).toEqual([0, 0]);
    expect(fake.state.merges).toEqual([{ number: 12, sha: SHA, method: 'squash' }]);
    const lines = [a.out, b.out].map((out) => out.split('\n').find((line) => line.startsWith('  #12:'))).sort();
    expect(lines).toEqual(['  #12: another merge-bot claimed it first', '  #12: merged']);
  }, 60_000);
});

describe('the merge-bot inside Homebase and the one outside know the same turned-down commits', () => {
  let fake;
  let file;
  afterEach(async () => {
    await fake?.close();
    if (file) fs.rmSync(file, { force: true });
  });

  const inApp = (github) => runMergeBotTick({
    config: { ...settings(), repo: REPO },
    github,
    lock: async () => ({ ok: true }),
    store: quietStore(),
    revokeOptions: { file },
  });

  test('a commit the outside one marked is not merged inside Homebase', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()] });
    file = path.join(os.tmpdir(), `merge-bot-joined-${process.pid}-a.json`);
    fake.state.statuses.set(SHA, [{ context: REVOKE_CONTEXT, state: 'failure' }]);
    const result = await inApp(createGitHub(fake.fetch));
    expect(result.results[0]).toMatchObject({ action: 'wait', reason: 'no-clear' });
    expect(fake.state.merges).toEqual([]);
  });

  test('a revoke seen inside Homebase is marked on GitHub for the outside one', async () => {
    fake = await startFakeGitHub({
      repo: REPO,
      pulls: [readyPull({
        comments: [
          { body: keys.line('clear', REPO, 12, SHA), createdAt: '2026-11-11T00:00:00Z' },
          { body: `Needs changes on ${SHA.slice(0, 10)}.`, createdAt: '2026-11-11T00:00:02Z' },
        ],
      })],
    });
    file = path.join(os.tmpdir(), `merge-bot-joined-${process.pid}-b.json`);
    await inApp(createGitHub(fake.fetch));
    expect(fake.state.statuses.get(SHA)).toEqual([expect.objectContaining({ context: REVOKE_CONTEXT })]);
    fake.state.pulls.get(12).comments.splice(1, 1);
    const outside = await onePass(fake);
    expect(outside.out).toMatch(/#12: no signed review clears its newest commit/);
    expect(fake.state.merges).toEqual([]);
  });
});

describe('revokes only Homebase\'s file knows', () => {
  let fake;
  let file;
  afterEach(async () => {
    await fake?.close();
    if (file) fs.rmSync(file, { force: true });
  });
  const OLD = 'e'.repeat(40);

  test('are written to GitHub by the next pass inside Homebase, even for a pull request it does not look at', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()] });
    file = path.join(os.tmpdir(), `merge-bot-backfill-${process.pid}-a.json`);
    createRevokeStore({ file }).remember(REPO, 40, [OLD]);
    createRevokeStore({ file }).remember('acme/shop', 41, ['f'.repeat(40)]);
    await runMergeBotTick({
      config: { ...settings(), repo: REPO }, github: createGitHub(fake.fetch),
      lock: async () => ({ ok: true }), store: quietStore(), revokeOptions: { file },
    });
    expect(fake.state.statuses.get(OLD)).toEqual([expect.objectContaining({ context: REVOKE_CONTEXT, state: 'failure' })]);
    expect(fake.state.statuses.has('f'.repeat(40))).toBe(false);
    expect(fake.state.merges).toHaveLength(1);
  });

  test('a token that may not write statuses does not stop the pass', async () => {
    fake = await startFakeGitHub({ repo: REPO, pulls: [readyPull()], refuseStatuses: true });
    file = path.join(os.tmpdir(), `merge-bot-backfill-${process.pid}-b.json`);
    createRevokeStore({ file }).remember(REPO, 40, [OLD]);
    const result = await runMergeBotTick({
      config: { ...settings(), repo: REPO }, github: createGitHub(fake.fetch),
      lock: async () => ({ ok: true }), store: quietStore(), revokeOptions: { file },
    });
    expect(result.results[0]).toMatchObject({ action: 'merge' });
  });
});

describe('the packages the workflow fetches', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const bytes = Buffer.from('a made-up package');
  const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
  const madeUp = (over = {}) => ({
    packages: {
      'node_modules/made-up': {
        version: '1.0.0', resolved: 'https://registry.npmjs.org/made-up/-/made-up-1.0.0.tgz', integrity, ...over,
      },
    },
  });

  test('are js-yaml, picomatch and what they need, each with a sha512 from the public registry', () => {
    const keys = depsFromLock(lock, ['js-yaml', 'picomatch']).map((dep) => dep.key).sort();
    expect(keys).toEqual(['node_modules/argparse', 'node_modules/js-yaml', 'node_modules/picomatch']);
  });

  test('bytes that do not match the lockfile are refused before anything is unpacked', async () => {
    expect(integrityMatches(bytes, integrity)).toBe(true);
    expect(integrityMatches(Buffer.from('something else'), integrity)).toBe(false);
    const dest = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-bot-deps-test-'));
    const fetchImpl = async () => ({ ok: true, status: 200, arrayBuffer: async () => Buffer.from('something else') });
    await expect(fetchDeps(dest, ['made-up'], { lock: madeUp(), fetchImpl, tar: 'no-such-tar' }))
      .rejects.toThrow('does not match package-lock.json');
    expect(fs.readdirSync(dest)).toEqual([]);
    fs.rmSync(dest, { recursive: true, force: true });
  });

  test('a package from anywhere but the public npm registry is refused', () => {
    expect(() => depsFromLock(madeUp({ resolved: 'https://registry.example.test/made-up.tgz' }), ['made-up']))
      .toThrow('does not come from the public npm registry');
  });
});

describe('the merge-bot line a coding job shows', () => {
  test('leaves out the hidden claim line', () => {
    const fact = mergeBotFact({ body: claimBody(SHA, 'n1'), author_association: 'OWNER', created_at: '2026-11-11T00:00:00Z' });
    expect(fact.note).toBe('merging commit cccccccccc now.');
  });
});

describe('claim rule', () => {
  const at = (ms) => new Date(Date.parse('2026-11-11T10:00:00Z') + ms).toISOString();
  const claim = (id, ms, over = {}) => ({ id, body: claimBody(SHA, `n${id}`), login: 'alma', association: 'OWNER', createdAt: at(ms), ...over });

  test('the oldest trusted claim on the same commit wins', () => {
    expect(claimWins([claim(1, 0), claim(2, 10)], { id: 2 }, SHA)).toBe(false);
    expect(claimWins([claim(1, 0), claim(2, 10)], { id: 1 }, SHA)).toBe(true);
  });

  test('a stranger, another commit, or a claim older than ten minutes does not hold it back', () => {
    const stranger = claim(1, 0, { login: 'someone', association: 'NONE' });
    const other = { ...claim(2, 0), body: claimBody('e'.repeat(40), 'x') };
    const stale = claim(3, -CLAIM_TTL_MS - 1000);
    expect(claimWins([stale, stranger, other, claim(9, 0)], { id: 9 }, SHA)).toBe(true);
  });

  test('the Actions bot counts, and my own claim not yet listed is no answer', () => {
    const bot = claim(1, 0, { login: 'github-actions[bot]', association: 'NONE' });
    expect(claimWins([bot, claim(2, 5)], { id: 2 }, SHA)).toBe(false);
    expect(claimWins([bot], { id: 2 }, SHA)).toBeNull();
  });
});

describe('settings', () => {
  test('several repos, and a token from the workflow when there is no merge-bot token', () => {
    const got = standaloneSettings({ MERGE_BOT_REPOS: 'acme/widgets, acme/shop acme/widgets nope', GITHUB_TOKEN: 'run-token' });
    expect(got.repos).toEqual(['acme/widgets', 'acme/shop']);
    expect(got.badRepos).toEqual(['nope']);
    expect(got.token).toBe('run-token');
    expect(got.enabled).toBe(false);
    expect(standaloneSettings({ MERGE_BOT_GITHUB_TOKEN: 'bot', GH_TOKEN: 'other' }).token).toBe('bot');
    expect(standaloneSettings({ MERGE_BOT_BASE: 'main' }).base).toBe('main');
  });
});

withWorkflow('merge-bot workflow', () => {
  const text = fs.existsSync(WORKFLOW) ? fs.readFileSync(WORKFLOW, 'utf8') : '';
  // Skipped where the workflow file is not carried (the public copy), but the
  // body still runs to list the tests, and js-yaml stops on an empty file.
  const flow = (text ? loadYaml(text) : null) || {};

  test('runs on events from the main branch only, one pass at a time', () => {
    expect(Object.keys(flow.on).sort()).toEqual(['check_suite', 'issue_comment', 'schedule', 'workflow_dispatch', 'workflow_run']);
    expect(text.split('\n').map((line) => line.split('#')[0]).join('\n')).not.toMatch(/pull_request_target/);
    expect(flow.on.workflow_run.workflows).toEqual(['CI']);
    expect(flow.on.schedule[0].cron).toBe('*/10 * * * *');
    expect(flow.concurrency).toEqual({ group: 'merge-bot', 'cancel-in-progress': false });
  });

  test('asks for only what a merge needs, and puts no event text into a command', () => {
    expect(flow.permissions).toEqual({
      contents: 'write', 'pull-requests': 'write', statuses: 'write', checks: 'read', issues: 'read',
    });
    const steps = Object.values(flow.jobs).flatMap((job) => job.steps);
    for (const step of steps) {
      if (step.run) expect(step.run).not.toMatch(/\$\{\{/);
    }
    expect(steps.some((step) => /scripts\/merge-bot\/run\.mjs --once/.test(step.run || ''))).toBe(true);
  });

  test('the token reaches the last step only, behind the merge-bot environment, and nothing CI left is reused', () => {
    const job = flow.jobs.pass;
    expect(job.environment).toBe('merge-bot');
    expect(job.env).toBeUndefined();
    const withToken = job.steps.filter((step) => JSON.stringify(step.env || {}).includes('MERGE_BOT_GITHUB_TOKEN'));
    expect(withToken).toEqual([job.steps[job.steps.length - 1]]);
    expect(text).not.toMatch(/ci-install|npm ci\b|npm install/);
    const runs = job.steps.map((step) => step.run || '').join('\n');
    expect(runs).toMatch(/"\$MERGE_BOT_NODE" scripts\/merge-bot\/fetch-deps\.mjs /);
    expect(runs).toMatch(/"\$MERGE_BOT_NODE" scripts\/merge-bot\/run\.mjs --once/);
    expect(text).toMatch(/NOT walled off/);
    expect(text).toMatch(/fine-grained token for this\s+# one repo only/);
    expect(job.steps[0].run).toBe('rm -rf merge-bot-run');
    expect(job.if).toContain("!contains(github.event.comment.body, '<!-- merge-bot:claim')");
  });
});
