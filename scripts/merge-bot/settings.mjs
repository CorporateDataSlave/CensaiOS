// Settings for the merge-bot that runs without Homebase (run.mjs). The same
// switches as inside the app (server/mergeBot/config.js), plus:
//   MERGE_BOT_REPOS   several repos, separated by commas or spaces
//   GH_TOKEN / GITHUB_TOKEN   used when MERGE_BOT_GITHUB_TOKEN is not set
//                             (a workflow run has GITHUB_TOKEN of its own)
import { mergeBotConfig, repoParts } from '../../server/mergeBot/config.js';

export function standaloneSettings(env = process.env) {
  const base = mergeBotConfig(env);
  const token = String(env.MERGE_BOT_GITHUB_TOKEN || env.GH_TOKEN || env.GITHUB_TOKEN || '').trim();
  const listed = String(env.MERGE_BOT_REPOS || '').split(/[\s,]+/).map((item) => item.trim()).filter(Boolean);
  const wanted = listed.length ? listed : [base.repo].filter(Boolean);
  const repos = [];
  const bad = [];
  for (const repo of wanted) {
    if (!repoParts(repo)) bad.push(repo);
    else if (!repos.some((seen) => seen.toLowerCase() === repo.toLowerCase())) repos.push(repo);
  }
  return { ...base, token, repos, badRepos: bad };
}

/** The settings for one repo's pass. */
export function forRepo(settings, repo) {
  const { repos: _repos, badRepos: _bad, ...rest } = settings;
  return { ...rest, repo };
}
