// Scheduled pass over open pull requests. Dry-run unless turned off in the environment.
// The only GitHub write to code is squash-merge. This file never pushes and never force-pushes.
// The same pass runs inside Homebase (startMergeBotWorker) and on its own
// (scripts/merge-bot/run.mjs). When both watch one repo, a claim comment on
// GitHub decides which one merges (claim.js).
import { confirmationStore } from '../confirmations/store.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { matchingCi, reviewClear } from './clear.js';
import { mergeBotConfig } from './config.js';
import { decideMerge, isHeldTitle } from './decide.js';
import { createGitHub } from './github.js';
import { runKrakenLock } from './lock.js';
import { createRevokeStore } from './revokes.js';
import { bothRevokeStores } from './revokesOnGitHub.js';
import { riskyDetail } from './risk.js';

const log = createLogger('merge-bot');
let handle = null;
let tickBusy = false;

export async function runMergeBotTick({
  config = mergeBotConfig(),
  github = createGitHub(),
  lock = runKrakenLock,
  store = confirmationStore(),
  revokes,
  revokeOptions,
} = {}) {
  if (tickBusy) return { skipped: 'busy' };
  if (!config.enabled) return { skipped: 'disabled' };
  if (!config.token) return { skipped: 'no-token' };
  if (!config.repo || !config.repo.includes('/')) return { skipped: 'no-repo' };
  let book = revokes;
  if (!book) {
    try {
      book = createRevokeStore(revokeOptions);
    } catch (err) {
      log.info('merge bot has nowhere to keep revokes', { code: safeErrorCode(err) });
      return { skipped: 'revokes' };
    }
    // The same turned-down commits as a merge-bot running without Homebase.
    if (typeof github.commitStatuses === 'function' && typeof github.postStatus === 'function') {
      book = bothRevokeStores({
        file: book,
        github,
        token: config.token,
        onGitHubError: (err, number) => log.info('merge bot could not use the revoke statuses', { pr: number, code: safeErrorCode(err) }),
      });
    }
  }
  tickBusy = true;
  try {
    if (typeof book.copyFileToGitHub === 'function') await book.copyFileToGitHub(config.repo);
    return await pass(config, github, lock, store, book);
  } finally {
    tickBusy = false;
  }
}

// One pass with every part handed in: the merge-bot that runs without Homebase
// uses this, with its own revoke store and needs-you list.
export async function runMergeBotPass({ config, github, lock, store, revokes }) {
  return pass(config, github, lock, store, revokes);
}

async function pass(config, github, lock, store, revokes) {

  let listed;
  try {
    listed = await github.listOpenPulls({ token: config.token, repo: config.repo, base: config.base || 'master' });
  } catch (err) {
    log.info('merge bot could not list pull requests', { code: safeErrorCode(err) });
    return { skipped: 'list-failed' };
  }

  const results = [];
  for (const number of listed.numbers) {
    results.push(await onePull({ config, github, lock, store, revokes, number }));
  }
  if (listed.complete) store.settleClosed(listed.numbers);
  const counts = { seen: results.length };
  for (const row of results) counts[row.action] = (counts[row.action] || 0) + 1;
  log.info('merge bot pass', counts);
  return { results };
}

// Everything the merge rule needs about one pull request, read fresh, and the
// decision. stop is set when the pull request could not be judged. The file
// lock is run once per pass: fileLock hands in the result of the first look.
async function judge({ config, github, lock, revokes, number, fileLock = null }) {
  let pull;
  let comments;
  let checks;
  let files;
  let commits;
  try {
    pull = await github.loadPull({ token: config.token, repo: config.repo, number });
    [comments, checks, files, commits] = await Promise.all([
      github.comments({ token: config.token, repo: config.repo, number }),
      github.checks({ token: config.token, repo: config.repo, sha: pull.headSha }),
      github.files({ token: config.token, repo: config.repo, number }),
      github.commits({ token: config.token, repo: config.repo, number }),
    ]);
  } catch (err) {
    log.info('merge bot could not read a pull request', { pr: number, code: safeErrorCode(err) });
    return { stop: { number, action: 'wait', reason: 'unread' } };
  }

  let prior;
  try {
    prior = await revokes.forPull(config.repo, number, { headSha: pull.headSha });
  } catch (err) {
    log.info('merge bot could not read revokes', { pr: number, code: safeErrorCode(err) });
    return { stop: { number, action: 'wait', reason: 'revokes' } };
  }
  const verdict = reviewClear(comments, {
    publicKey: config.publicKey,
    repo: config.repo,
    number,
    sha: pull.headSha,
    revoked: prior,
    commits,
  });
  try {
    await revokes.remember(config.repo, number, verdict.remember, { known: prior });
  } catch (err) {
    log.info('merge bot could not store a revoke', { pr: number, code: safeErrorCode(err) });
    return { stop: { number, action: 'wait', reason: 'revokes' } };
  }
  const lockResult = fileLock || await lock(number, { token: config.token, repo: config.repo }).catch(() => ({ ok: false }));
  const decision = decideMerge({
    number,
    headSha: pull.headSha,
    draft: pull.draft,
    held: isHeldTitle(pull.title),
    fork: pull.fork,
    base: pull.base,
    wantBase: config.base || 'master',
    files,
    clear: verdict.clear,
    ci: matchingCi(checks, { name: config.checkName, sha: pull.headSha }),
    mergeable: pull.mergeable,
    lock: lockResult,
    dryRun: config.dryRun,
  });
  return { pull, decision, fileLock: lockResult };
}

async function onePull({ config, github, lock, store, revokes, number }) {
  if (number === 300) return { number, action: 'refuse', reason: 'never-300' };
  const first = await judge({ config, github, lock, revokes, number });
  if (first.stop) return first.stop;
  const { pull, decision } = first;

  if (decision.action === 'confirm') {
    store.upsertRisky({
      number,
      sha: pull.headSha,
      title: `Pull request ${number} needs you`,
      detail: riskyDetail(decision.categories),
      actionLabel: `Mark pull request ${number} handled`,
      url: pull.url,
    });
  }
  if (decision.action !== 'merge') return { number, action: decision.action, reason: decision.reason };

  let claim = null;
  if (typeof github.claimMerge === 'function') {
    try {
      claim = await github.claimMerge({
        token: config.token, repo: config.repo, number, sha: pull.headSha, settleMs: config.claimSettleMs,
      });
    } catch (err) {
      log.info('merge bot could not claim a merge', { pr: number, code: safeErrorCode(err) });
      return { number, action: 'wait', reason: 'claim-failed' };
    }
    if (!claim.ok) return { number, action: 'wait', reason: claim.reason || 'claimed-elsewhere' };

    // The claim waited a few seconds: a review written meanwhile ("needs
    // changes", a new commit, red checks) must still stop the merge.
    const again = await judge({ config, github, lock, revokes, number, fileLock: first.fileLock });
    const still = again.stop
      || (again.decision.action !== 'merge' && { number, action: again.decision.action, reason: again.decision.reason })
      || (again.pull.headSha !== pull.headSha && { number, action: 'wait', reason: 'head-moved' });
    if (still) {
      await releaseClaim(claim, number);
      return still;
    }
  }

  try {
    await github.squashMerge({ token: config.token, repo: config.repo, number, sha: pull.headSha });
    store.resolveRisky(number);
    return { number, action: 'merge', reason: 'clear' };
  } catch (err) {
    log.info('squash merge refused', { pr: number, code: safeErrorCode(err) });
    await releaseClaim(claim, number);
    return { number, action: 'wait', reason: 'merge-failed' };
  }
}

async function releaseClaim(claim, number) {
  if (!claim?.release) return;
  await claim.release().catch((err) => {
    log.info('merge bot could not take its claim back', { pr: number, code: safeErrorCode(err) });
  });
}

export function startMergeBotWorker(deps = {}) {
  if (handle) return;
  const config = deps.config || mergeBotConfig();
  if (!config.enabled) {
    log.info('merge bot is off');
    return;
  }
  log.info('merge bot scheduled', { dryRun: config.dryRun, intervalMs: config.intervalMs });
  const tick = () => {
    runMergeBotTick({ ...deps, config }).catch((err) => {
      log.error('merge bot tick failed', { code: safeErrorCode(err) });
    });
  };
  handle = setInterval(tick, config.intervalMs);
  if (typeof handle.unref === 'function') handle.unref();
  const first = setTimeout(tick, 15_000);
  if (typeof first.unref === 'function') first.unref();
}
