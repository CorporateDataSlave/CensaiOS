import { fetchGithub } from '../../helpers.js';
import { recordProvenance } from '../../../operational-intelligence/provenance.js';
import { noteToolFailure } from '../../toolsLog.js';
import { ownerOnlyProjectRead } from '../../rbac/ownerOnlyReads.js';
import { isRepoName, openPR } from '../../../github.js';
import { BAD_PATH, BranchBlocked, branchName, makeVerifiedBranch, repoPathParts, writeBranchRefusal } from '../../../workspaces/branchGuard.js';
import { LINKED_SECRET, linkedSecret } from '../../../security/secretFiles.js';

/**
 * One file from GitHub with this computer's GitHub key. A teammate's agent
 * gets plain words for a file that holds keys by its name, as in a GitHub
 * project (server/tools/rbac/ownerOnlyReads.js), and no one's agent reads one
 * through a link in the repo. The repo and path are checked and spelled out,
 * so neither can reach past the repo's files.
 */
export async function githubReadFile(args, context = {}) {
  const parts = String(args.path || '').split('/');
  if (!isRepoName(args.repo) || parts.includes('..')) return 'Error: repo must be owner/name, and path a file in it.';
  const refused = await ownerOnlyProjectRead(context, { repo: args.repo }, args.path, { tool: 'github_read_file' });
  if (refused) return `Error: ${refused}`;
  const res = await fetchGithub(`/repos/${args.repo}/contents/${parts.map(encodeURIComponent).join('/')}`);
  if (res.type === 'file' && res.content) {
    if (linkedSecret(args.path, res.path)) return `Error: ${LINKED_SECRET}`;
    return Buffer.from(res.content, 'base64').toString('utf8');
  }
  return JSON.stringify(res);
}

export async function githubWriteFile(args) {
  if (!isRepoName(args.repo)) return 'Error: Nothing was changed. repo must be owner/name.';
  // Spelled out part by part, so the path cannot reach another repo or anything that is not a file.
  const parts = repoPathParts(args.path);
  if (!parts) return `Error: Nothing was changed. ${BAD_PATH}`;
  const file = `/repos/${args.repo}/contents/${parts.map(encodeURIComponent).join('/')}`;
  // Only ever on a work branch, made and read back first; never the repo's main branch.
  let branch;
  try {
    branch = await makeVerifiedBranch(args.repo, args.branch);
  } catch (error) {
    if (!(error instanceof BranchBlocked)) throw error;
    return `Error: Nothing was changed. ${error.message}`;
  }
  let sha = null;
  try {
    const fileInfo = await fetchGithub(`${file}?ref=${encodeURIComponent(branch)}`);
    if (fileInfo && fileInfo.sha) sha = fileInfo.sha;
  } catch (e) {
    // intentional: 404 means the file is new, so we PUT without an existing sha to create it.
  }

  const body = {
    message: args.message,
    content: Buffer.from(args.content).toString('base64'),
    branch,
  };
  if (sha) body.sha = sha;

  const res = await fetchGithub(file, {
    method: 'PUT',
    body: JSON.stringify(body)
  });

  if (args.__provenance) {
    await recordProvenance({
      workspace_id: args.__provenance.workspace_id,
      user_id: args.__provenance.user_id,
      agent_id: args.__provenance.agent_id,
      prompt: args.__provenance.prompt,
      model: args.__provenance.model,
      code_snippet: args.content,
      file_path: args.path,
      metadata: { repo: args.repo, commit: res?.commit?.sha }
    }).catch(err => noteToolFailure('provenance not recorded', { agentId: args.__provenance.agent_id }, err));
  }

  return `Successfully wrote file. Commit: ${res?.commit?.html_url || 'Unknown'}`;
}

const NO_PR = 'No pull request was opened.';

const githubStatus = (error) => /GitHub(?: API error)? (\d{3})/.exec(error?.message || '')?.[1] || null;

class LookupFailed extends Error {}

async function openPullFrom(repo, branch) {
  const head = encodeURIComponent(`${repo.split('/')[0]}:${branch}`);
  let list;
  try {
    list = await fetchGithub(`/repos/${repo}/pulls?state=open&head=${head}&per_page=1`);
  } catch (error) {
    const code = githubStatus(error);
    if (!code) throw error;
    throw new LookupFailed(`${NO_PR} GitHub answered ${code} when asked which pull requests are open in ${repo}.`, { cause: error });
  }
  return Array.isArray(list) && list[0] ? list[0] : null;
}

/**
 * Open a pull request from a work branch made with github_write_file, or give
 * back the one already open for it. The same branch rule as the write: never
 * the repo's main branch. It opens; it never merges.
 */
export async function githubOpenPullRequest(args) {
  try {
    return await openPullRequestFor(args);
  } catch (error) {
    if (error instanceof LookupFailed) return `Error: ${error.message}`;
    throw error;
  }
}

async function openPullRequestFor(args) {
  if (!isRepoName(args.repo)) return `Error: ${NO_PR} repo must be owner/name.`;
  const title = String(args.title || '').trim();
  if (!title) return `Error: ${NO_PR} Give it a title: a short summary of what changed.`;
  const refusal = await writeBranchRefusal(args.repo, args.branch);
  if (refusal) return `Error: ${NO_PR} ${refusal}`;
  const branch = branchName(args.branch);
  const already = await openPullFrom(args.repo, branch);
  if (already) return `Pull request #${already.number} is already open for \`${branch}\`: ${already.html_url}`;
  let pr;
  try {
    pr = await openPR(args.repo, branch, title, String(args.body || ''));
  } catch (error) {
    const code = githubStatus(error);
    if (!code) throw error;
    if (code === '422') {
      // GitHub takes no pull request with nothing new on the branch, or a second one for the same branch.
      const raced = await openPullFrom(args.repo, branch).catch((lookupError) => {
        if (lookupError instanceof LookupFailed) return null; // the plain 422 words below still say what happened
        throw lookupError;
      });
      if (raced) return `Pull request #${raced.number} is already open for \`${branch}\`: ${raced.html_url}`;
      return `Error: ${NO_PR} GitHub would not take a pull request from "${branch}" (it answered 422). The branch may not exist yet, or have no change on it that the main branch lacks.`;
    }
    if (code === '401' || code === '403') return `Error: ${NO_PR} GitHub would not let this computer's key open a pull request in ${args.repo} (it answered ${code}).`;
    if (code === '404') return `Error: ${NO_PR} GitHub could not find ${args.repo} or the branch "${branch}" with this computer's key (it answered 404).`;
    return `Error: ${NO_PR} GitHub answered ${code} when asked to open the pull request.`;
  }
  return `Opened pull request #${pr.number}: ${pr.html_url}`;
}

export async function githubListIssues(args) {
  const state = args.state || 'open';
  const res = await fetchGithub(`/repos/${args.repo}/issues?state=${state}&per_page=10`);
  if (!Array.isArray(res)) return 'Failed to list issues.';
  if (res.length === 0) return `No ${state} issues found.`;
  return res.map(i => `#${i.number} [${i.state}] ${i.title} (by ${i.user.login})`).join('\n');
}

export async function githubCreateIssue(args) {
  const body = { title: args.title, body: args.body };
  if (args.assignees && args.assignees.length > 0) body.assignees = args.assignees;
  if (args.labels && args.labels.length > 0) body.labels = args.labels;
  const res = await fetchGithub(`/repos/${args.repo}/issues`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
  return `Created issue #${res.number}: ${res.html_url}`;
}

export async function githubCommentIssue(args) {
  const body = { body: args.body };
  const res = await fetchGithub(`/repos/${args.repo}/issues/${args.issue_number}/comments`, {
    method: 'POST',
    body: JSON.stringify(body)
  });
  return `Added comment to issue #${args.issue_number}: ${res.html_url}`;
}
