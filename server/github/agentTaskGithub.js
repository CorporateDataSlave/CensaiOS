// What the coding-job catch-up (agentTaskReconcile.js) reads from GitHub, and
// what GitHub's view of a commit's checks says. Reads only.
import { lower } from './agentTaskFacts.js';

const FAILED = new Set(['failure', 'timed_out', 'action_required', 'cancelled', 'startup_failure', 'stale']);

const parts = (repo) => {
  const [owner, name] = String(repo).split('/');
  return { owner, repo: name };
};

/** The few GitHub reads a catch-up needs, over an Octokit client. Rows come back as GitHub sends them. */
export function createTaskGithub(octokit) {
  return {
    async pull(repo, number) {
      return (await octokit.rest.pulls.get({ ...parts(repo), pull_number: number })).data;
    },
    // The 100 most recently changed pull requests, open or closed: where an unlinked job's is looked for.
    async recentPulls(repo) {
      return (await octokit.rest.pulls.list({ ...parts(repo), state: 'all', sort: 'updated', direction: 'desc', per_page: 100 })).data;
    },
    async comments(repo, number, { reviews = false } = {}) {
      const said = await octokit.paginate(octokit.rest.issues.listComments, { ...parts(repo), issue_number: number, per_page: 100 });
      const formal = reviews
        ? await octokit.paginate(octokit.rest.pulls.listReviews, { ...parts(repo), pull_number: number, per_page: 100 })
        : [];
      return [...said, ...formal];
    },
    // GitHub's whole view of a commit: the latest run of every check in each
    // check suite, the commit statuses rolled into one (GitHub keeps the latest
    // per context), and the workflow runs on the commit (workflowView).
    async checksView(repo, sha) {
      const runs = await octokit.paginate(octokit.rest.checks.listForRef, { ...parts(repo), ref: sha, filter: 'latest', per_page: 100 });
      const { data } = await octokit.rest.repos.getCombinedStatusForRef({ ...parts(repo), ref: sha, per_page: 1 });
      return { runs, status: { state: data.state, total: data.total_count }, ...workflowView(await workflowRuns(octokit, repo, sha)) };
    },
    /** Whether a commit is on the repository's main branch. */
    async onDefaultBranch(repo, sha) {
      const branch = (await octokit.rest.repos.get(parts(repo))).data.default_branch;
      try {
        const { data } = await octokit.rest.repos.compareCommitsWithBasehead({ ...parts(repo), basehead: `${sha}...${branch}`, per_page: 1 });
        return data.status === 'ahead' || data.status === 'identical';
      } catch (err) {
        if (err?.status === 404) return false; // GitHub does not know that commit
        throw err;
      }
    },
  };
}

// The key this computer already uses for GitHub (server/github/mergeDesk.js): GITHUB_TOKEN.
export async function defaultTaskGithub() {
  const { resolveGithubToken, createOctokit } = await import('./mergeDesk.js');
  const { token } = await resolveGithubToken(null);
  return token ? createTaskGithub(createOctokit(token)) : null;
}

// GitHub's rate limit: answered 429, or 403 with no requests left. Not a refusal: try later.
const rateLimited = (err) => err?.status === 429
  || (err?.status === 403 && String(err?.response?.headers?.['x-ratelimit-remaining'] ?? '') === '0');

// The workflow runs on a commit, or null when this key may not read them
// (403 or 404). A rate limit is thrown: the job is asked again on a later run.
async function workflowRuns(octokit, repo, sha) {
  try {
    return await octokit.paginate(octokit.rest.actions.listWorkflowRunsForRepo, { ...parts(repo), head_sha: sha, per_page: 100 });
  } catch (err) {
    if (!rateLimited(err) && (err?.status === 403 || err?.status === 404)) return null;
    throw err;
  }
}

const when = (row) => Date.parse(row?.created_at || row?.started_at || '') || 0;
const newer = (row, than) => !than || when(row) > when(than) || (when(row) === when(than) && Number(row?.id) > Number(than?.id));
// Runs of one workflow started the same way on the same branch replace each
// other; a pull_request run and one started by hand do not.
const lineOf = (run) => `${run?.workflow_id}:${lower(run?.event)}:${lower(run?.head_branch)}`;

/**
 * What the workflow runs on a commit say: { workflowsKnown, superseded, unfinished }.
 * superseded: the check suites of runs a later run of the same workflow (same
 * event, same branch) replaced; their checks keep their old result (a
 * cancelled or failed run stays so) but no longer count. unfinished: how many
 * of the latest runs have not finished, also before their first check exists
 * (a run still queued). Pass null when the runs could not be read.
 */
export function workflowView(runs) {
  if (!Array.isArray(runs)) return { workflowsKnown: false, superseded: [], unfinished: 0 };
  const latest = new Map();
  for (const run of runs) if (newer(run, latest.get(lineOf(run)))) latest.set(lineOf(run), run);
  const kept = new Set(latest.values());
  return {
    workflowsKnown: true,
    superseded: runs.filter((run) => !kept.has(run)).map((run) => run?.check_suite_id).filter(Boolean),
    unfinished: [...kept].filter((run) => lower(run?.status) !== 'completed').length,
  };
}

/** The check suites replaced by a later run of the same workflow (workflowView). */
export const replacedSuites = (runs = []) => workflowView(runs).superseded;

/**
 * The check runs that count: not in a replaced suite, and only the latest of
 * each name within one suite. Two workflows (or two apps) that happen to use
 * the same job name are kept apart, so one never hides the other's failure.
 */
export function latestRuns(runs = [], superseded = []) {
  const gone = new Set(superseded.map(String));
  const latest = new Map();
  for (const run of runs) {
    const suite = run?.check_suite?.id;
    if (suite !== undefined && gone.has(String(suite))) continue;
    const name = `${run?.app?.id ?? run?.app?.slug ?? ''}:${suite ?? ''}:${lower(run?.name)}`;
    if (newer(run, latest.get(name))) latest.set(name, run);
  }
  return [...latest.values()];
}

/**
 * passed, failed, pending, unknown or none for GitHub's whole view of a
 * commit, from the latest run of each check. "none" (the repository has no
 * checks) is only said once the commit is `settled`: merged, or old enough
 * that checks would have started. When the workflow runs could not be read, a
 * failed check might belong to a run that was replaced since: that is
 * "unknown", never "failed".
 */
export function checksVerdict({ runs = [], status = {}, superseded = [], unfinished = 0, workflowsKnown = true } = {}, { settled = false } = {}) {
  const real = latestRuns(runs, superseded);
  const statuses = Number(status.total) > 0 ? lower(status.state) : '';
  if (statuses === 'failure' || statuses === 'error') return 'failed';
  if (real.some((run) => FAILED.has(lower(run.conclusion)))) return workflowsKnown ? 'failed' : 'unknown';
  if (unfinished > 0 || real.some((run) => lower(run.status) !== 'completed') || statuses === 'pending') return 'pending';
  if (!real.length && !statuses) return settled ? 'none' : 'pending';
  return 'passed';
}
