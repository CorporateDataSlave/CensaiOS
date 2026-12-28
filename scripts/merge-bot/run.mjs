#!/usr/bin/env node
// The merge-bot without Homebase: the same pass the app runs
// (server/mergeBot/worker.js), started from a terminal or a workflow.
//
//   node scripts/merge-bot/run.mjs --once    one pass over each repo's open pull requests
//   node scripts/merge-bot/run.mjs --watch   a pass, a pause (MERGE_BOT_INTERVAL_MS, at least a minute), again
//
// Settings come from the environment (settings.mjs; docs in README.md, "Merge
// bot and the needs-you list"). It needs no database and no Homebase folder:
// what it must remember lives on GitHub. A turned-down commit gets a red
// "merge-bot/revoked" status, and a claim comment before each merge keeps two
// merge-bots on one repo from both acting on the same pull request.
// --once exits 1 only when a pass could not be made (no token, no repo, GitHub
// unreachable); a pull request that is not ready is not a failure.
import { pathToFileURL } from 'node:url';
import { createGitHub } from '../../server/mergeBot/github.js';
import { runKrakenLock } from '../../server/mergeBot/lock.js';
import { createGitHubRevokeStore } from '../../server/mergeBot/revokesOnGitHub.js';
import { runMergeBotPass } from '../../server/mergeBot/worker.js';
import { forRepo, standaloneSettings } from './settings.mjs';

const WHY = {
  'never-300': 'pull request 300 is never merged',
  'no-files': 'its file list could not be read',
  risky: 'it changes files the merge-bot never merges by itself',
  fork: 'it comes from another repo',
  draft: 'it is a draft',
  held: 'its title says hold or wip',
  base: 'it does not go into the main branch',
  'no-clear': 'no signed review clears its newest commit',
  'head-moved': 'a commit was added after the review',
  'ci-missing': 'the CI check has not run on its newest commit',
  'ci-sha': 'the CI check ran on another commit',
  'ci-pending': 'the CI check is still running',
  'ci-red': 'the CI check failed',
  'not-mergeable': 'GitHub says it cannot merge (a conflict, or not worked out yet)',
  'file-lock': 'an older open pull request changes the same files, or the file check could not run',
  'dry-run': 'it is ready, but dry-run is on (MERGE_BOT_DRY_RUN=0 lets it merge)',
  clear: 'merged',
  unread: 'GitHub did not answer about it',
  revokes: 'the list of turned-down commits could not be read',
  'claim-failed': 'its claim comment could not be written',
  'claim-unwritten': 'its claim comment could not be written',
  'claimed-elsewhere': 'another merge-bot claimed it first',
  'merge-failed': 'GitHub refused the merge',
};

const say = (line) => process.stdout.write(`${line}\n`);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// Nothing here shows the app's needs-you list, so a risky pull request is
// written to the output. Homebase lists it again when it runs.
function printedNeedsYou(print = say) {
  return {
    upsertRisky(item) { print(`  ${item.title}: ${item.detail}`); },
    resolveRisky() {},
    settleClosed() {},
  };
}

export async function passOverRepos(settings, {
  github = createGitHub(),
  lock = runKrakenLock,
  print = say,
  store = printedNeedsYou(print),
  revokesFor = (gh, token) => createGitHubRevokeStore({ github: gh, token }),
} = {}) {
  let failed = false;
  for (const repo of settings.repos) {
    const config = forRepo(settings, repo);
    const result = await runMergeBotPass({
      config, github, lock, store, revokes: revokesFor(github, config.token),
    });
    if (result.skipped) {
      print(`${repo}: no pass, the open pull requests could not be read (${result.skipped}).`);
      failed = true;
      continue;
    }
    const merged = result.results.filter((row) => row.action === 'merge').length;
    print(`${repo}: looked at ${result.results.length} open pull request(s), merged ${merged}.`);
    for (const row of result.results) print(`  #${row.number}: ${WHY[row.reason] || row.reason}`);
  }
  return { failed };
}

function problems(settings) {
  const out = [];
  if (!settings.token) out.push('No GitHub token: set MERGE_BOT_GITHUB_TOKEN (or GH_TOKEN / GITHUB_TOKEN).');
  if (settings.badRepos.length) out.push(`These are not owner/name: ${settings.badRepos.join(', ')}.`);
  if (!settings.repos.length) out.push('No repo: set MERGE_BOT_REPO=owner/name, or MERGE_BOT_REPOS for several.');
  return out;
}

async function main(argv, env) {
  const mode = argv.includes('--watch') ? 'watch' : argv.includes('--once') ? 'once' : '';
  if (!mode) {
    say('Use --once (one pass) or --watch (a pass every MERGE_BOT_INTERVAL_MS).');
    return 1;
  }
  const settings = standaloneSettings(env);
  if (!settings.enabled) {
    say('The merge-bot is off. Set MERGE_BOT_ENABLED=1 to turn it on.');
    return 0;
  }
  const wrong = problems(settings);
  if (wrong.length) {
    for (const line of wrong) say(line);
    return 1;
  }
  if (settings.dryRun) say('Dry-run: nothing is merged. MERGE_BOT_DRY_RUN=0 lets it merge.');
  if (mode === 'once') return (await passOverRepos(settings)).failed ? 1 : 0;

  let stop = false;
  process.on('SIGINT', () => { stop = true; });
  process.on('SIGTERM', () => { stop = true; });
  while (!stop) {
    try {
      await passOverRepos(settings);
    } catch (err) {
      say(`The pass stopped: ${err?.code || 'unexpected failure'}. Trying again after the pause.`);
    }
    const until = Date.now() + settings.intervalMs;
    while (!stop && Date.now() < until) await sleep(1_000);
  }
  return 0;
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  main(process.argv.slice(2), process.env).then((code) => { process.exitCode = code; }, (err) => {
    say(`The merge-bot stopped: ${err?.code || 'unexpected failure'}.`);
    process.exitCode = 1;
  });
}
