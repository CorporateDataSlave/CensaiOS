// Coding jobs an agent hands to the repository's GitHub coding agent
// (docker/095-agent-github-tasks.sql, docker/100-agent-task-tracking.sql). The
// hand_coding_job_to_github tool files an issue that tags @grok or @claude;
// the worker builds it and opens a pull request. GitHub then calls
// /api/webhooks/github-agent, and this file ties the pull request to the job
// by the job's own key (taskMarker.js), follows it through checks,
// review and merge (agentTaskProgress.js has the rules), tells the agent
// through the ordinary family mail wake-up (server/memory/core/messaging.js)
// and, once the job is proven done, releases the next one (onTaskDone).
// Nothing here calls GitHub; agentTaskReconcile.js does, to catch up on
// anything a delivery missed.
import crypto from 'node:crypto';
import { isRepoName } from '../github.js';
import { taskMarker } from './taskMarker.js';
import { taskProgress, taskView } from './agentTaskProgress.js';

// Following a job, telling the agent and releasing the next one live in the
// two files below; everything is reached through this one.
export * from './agentTaskStore.js';
export { handleGithubAgentDelivery } from './agentTaskDelivery.js';

export const AGENT_TASK_WORKERS = Object.freeze(['grok', 'claude']);
export const AGENT_TASK_LABELS = Object.freeze(['agent-task', 'auto-implement']);
// Always allowed. More come from approved projects and CENSAI_AGENT_TASK_REPOS.
export const AGENT_TASK_REPOS = Object.freeze([
  'oogalieboogalie/Homebase',
  'oogalieboogalie/censai-coordination',
]);
export const NO_TASK_REPO = 'No repository for coding jobs: pass repo as owner/name, or set CENSAI_AGENT_TASK_REPO in .env.';
export const TASK_REPO_CHECK_FAILED = 'Could not check whether that repository is approved for coding jobs. Try again in a moment.';
/** What a person reads when a repository is not approved, with the two ways to approve it. */
export const taskRepoNotApproved = (repo) => `Coding jobs cannot be filed in ${repo} yet. To approve it, add it as a project on this board and let this agent work in it, or add it to CENSAI_AGENT_TASK_REPOS in .env (owner/name, comma separated) and restart.`;

const clean = (value) => String(value ?? '').trim();
const list = (value) => (Array.isArray(value) ? value : [value]).map(clean).filter(Boolean);
const same = (a, b) => clean(a).toLowerCase() === clean(b).toLowerCase();
// A refusal's words are written for the person; any other error's are not shown.
const refusal = (message) => Object.assign(new Error(message), { refusal: true });

/** The worker the issue tags: grok unless the agent asked for claude. */
export function taskWorker(value) {
  const worker = clean(value).toLowerCase() || 'grok';
  if (!AGENT_TASK_WORKERS.includes(worker)) throw refusal('worker must be grok or claude.');
  return worker;
}

/** The repositories CENSAI_AGENT_TASK_REPOS approves (comma separated owner/name). */
export function envTaskRepos(env = process.env) {
  return clean(env.CENSAI_AGENT_TASK_REPOS).split(',').map(clean).filter(isRepoName);
}

// The repository of a project on the acting board that the acting person may
// use there. Only that board's own projects are looked at, never another
// board's or another person's, and capitals do not matter. It counts when the
// board gave this agent the project to work in, or when this computer's owner
// drives the chat and the project is on the board at all
// (server/workspaces/ownerProjects.js). A project this agent was given to
// read only is refused for everyone. Off a board there is nothing to look at,
// so only the lists above approve.
async function approvedProjectRepo(db, repo, { agentId, context = {}, ownerDrives } = {}) {
  const board = clean(context.workspaceId);
  if (!board) return null;
  const { rows } = await db.query(
    `SELECT p.repo, wap.agent_id, wap.permission
       FROM workspace_agent_projects wap
       JOIN projects p ON p.id = wap.project_id
      WHERE wap.workspace_id = $1 AND lower(p.repo) = lower($2)
      ORDER BY p.repo`,
    [board, repo],
  );
  const mine = rows.filter((row) => row.agent_id === agentId);
  const work = mine.find((row) => row.permission === 'work');
  if (work) return clean(work.repo);
  if (mine.length || !rows.length) return null;
  const owner = ownerDrives || (await import('../workspaces/ownerProjects.js')).ownerDrives;
  return (await owner(context, { db })) ? clean(rows[0].repo) : null;
}

/**
 * The repository a coding job is filed in: the one named in the call, else
 * CENSAI_AGENT_TASK_REPO. It must be one of the two built-in ones, listed in
 * CENSAI_AGENT_TASK_REPOS, or the repository of a project this agent may work
 * in on this board. Anything else is refused with how to approve it.
 */
export async function approvedTaskRepo(db, { repo, env = process.env, agentId, context, ownerDrives } = {}) {
  const named = clean(repo) || clean(env.CENSAI_AGENT_TASK_REPO);
  if (!named) throw refusal(NO_TASK_REPO);
  if (!isRepoName(named)) throw refusal('repo must be owner/name.');
  const listed = [...AGENT_TASK_REPOS, ...envTaskRepos(env)].find((item) => same(item, named));
  if (listed) return listed;
  const project = await approvedProjectRepo(db, named, { agentId, context, ownerDrives });
  if (!project) throw refusal(taskRepoNotApproved(named));
  return project;
}

/** Issue body: Goal / Steps / Done when, the line that ties the pull request to the job, then the tag. */
export function buildTaskBody({ goal, steps, acceptance, worker = 'grok', taskKey = null }) {
  const numbered = list(steps).map((step, i) => `${i + 1}. ${step}`);
  const checks = list(acceptance).map((item) => `- [ ] ${item}`);
  // Shown in a code block so it reads as plain text here; the worker pastes it on a line of its own.
  const tracking = taskKey ? [
    '## Tracking',
    'Put the line below in the pull request description, on a line of its own and outside any code block, so the job can be followed to its merge:',
    '', '```', taskMarker(taskKey), '```', '',
  ] : [];
  return [
    '## Goal', clean(goal) || '(none given)', '',
    '## Steps', ...(numbered.length ? numbered : ['(none given)']), '',
    '## Done when', ...(checks.length ? checks : ['(none given)']), '',
    ...tracking,
    `@${taskWorker(worker)} please build this.`,
  ].join('\n');
}

/** A new job's own key: random, so no other install and no reset database has the same one. */
export const newTaskKey = () => crypto.randomUUID();

export async function saveAgentTask(db, task) {
  const { rows } = await db.query(
    `INSERT INTO agent_github_tasks
       (repo, issue_number, issue_url, workspace_id, agent_id, conversation_id, created_by, worker, task_key, blocker)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
     ON CONFLICT (repo, issue_number) DO NOTHING
     RETURNING *`,
    [task.repo, task.issueNumber, task.issueUrl, task.workspaceId || null, task.agentId,
      task.conversationId || null, task.createdBy || null, task.worker, task.taskKey || newTaskKey(),
      taskProgress({ status: 'open' }).blocker],
  );
  return rows[0] || null;
}

/** An agent's coding jobs on a board, newest first, as a person needs to see them. */
export async function listAgentTasks(db, { workspaceId = null, agentId, limit = 20 } = {}) {
  const { rows } = await db.query(
    `SELECT * FROM agent_github_tasks
      WHERE agent_id = $1 AND workspace_id IS NOT DISTINCT FROM $2
      ORDER BY created_at DESC, id DESC
      LIMIT $3`,
    [agentId, workspaceId || null, Math.min(Math.max(Number(limit) || 20, 1), 50)],
  );
  return rows.map(taskView);
}

/**
 * Checks GitHub's X-Hub-Signature-256 over the exact bytes it sent.
 * Returns false for anything missing or wrong; never throws.
 */
export function verifyGithubSignature(rawBody, header, secret) {
  if (!secret || !header || !Buffer.isBuffer(rawBody)) return false;
  const given = String(header).trim();
  if (!given.startsWith('sha256=')) return false;
  const expected = `sha256=${crypto.createHmac('sha256', secret).update(rawBody).digest('hex')}`;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
