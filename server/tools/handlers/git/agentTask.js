// hand_coding_job_to_github: an agent hands a coding job to the repository's GitHub
// coding agent. The issue tags @grok (or @claude), whose workflow builds it
// and opens a pull request; the job is saved with a key of its own that
// the issue carries, so the webhook (server/routes/githubAgentWebhook.js) can
// follow that pull request through checks, review and merge and tell this
// agent. With list_jobs it files nothing and shows where this agent's jobs
// stand. Owner only (server/tools/rbac/hostOwnerOnly.js): it posts with this
// computer's GitHub key.
import pool from '../../../db.js';
import { createIssue } from '../../../github.js';
import { createLogger } from '../../../logger.js';
import { safeErrorCode } from '../../../security/errorCode.js';
import {
  AGENT_TASK_LABELS, TASK_REPO_CHECK_FAILED, approvedTaskRepo, buildTaskBody, listAgentTasks,
  newTaskKey, saveAgentTask, taskWorker,
} from '../../../github/agentTasks.js';
import { taskMarker } from '../../../github/taskMarker.js';

const log = createLogger('agent-github-task');

async function listJobs(db, agentId, context) {
  try {
    const jobs = await listAgentTasks(db, { agentId, workspaceId: context.workspaceId || null });
    return JSON.stringify({ jobs, note: jobs.length ? undefined : 'No coding jobs handed to GitHub from this board yet.' });
  } catch (error) {
    log.warn('tasks not listed', { agentId, code: safeErrorCode(error) });
    return 'Error: Could not read the coding jobs right now. Try again in a moment.';
  }
}

export async function createGithubTaskIssue(agentId, args = {}, context = {}, deps = {}) {
  const db = deps.db || pool;
  if (args.list_jobs === true) return listJobs(db, agentId, context);
  const fileIssue = deps.createIssue || createIssue;
  const title = String(args.title || '').trim();
  if (!title) return 'Error: title is required.';
  let repo;
  let worker;
  try {
    worker = taskWorker(args.worker);
    repo = await approvedTaskRepo(db, {
      repo: args.repo, env: deps.env || process.env, agentId, context, ownerDrives: deps.ownerDrives,
    });
  } catch (error) {
    if (error?.refusal) return `Error: ${error.message}`;
    log.warn('repo approval not checked', { agentId, code: safeErrorCode(error) });
    return `Error: ${TASK_REPO_CHECK_FAILED}`;
  }
  // The job's key is made first, so the issue can tell the worker which line ties its pull request to it.
  const taskKey = newTaskKey();
  const body = buildTaskBody({ goal: args.goal, steps: args.steps, acceptance: args.acceptance, worker, taskKey });
  const issue = await fileIssue(repo, title.slice(0, 250), body, [...AGENT_TASK_LABELS]);
  const issueNumber = Number(issue?.number);
  const issueUrl = String(issue?.html_url || '');
  if (!Number.isInteger(issueNumber) || issueNumber <= 0) return 'Error: GitHub did not return an issue number.';
  let saved;
  try {
    saved = await saveAgentTask(db, {
      taskKey, repo, issueNumber, issueUrl, worker, agentId,
      workspaceId: context.workspaceId || null,
      conversationId: context.conversationId ? String(context.conversationId) : null,
      createdBy: Number.isInteger(Number(context.userId)) && Number(context.userId) > 0 ? Number(context.userId) : null,
    });
  } catch (error) {
    // The issue is filed either way; only the call back is lost.
    log.warn('task not saved', { agentId, issueNumber, code: safeErrorCode(error) });
    return JSON.stringify({ issue_number: issueNumber, issue_url: issueUrl, note: 'Filed, but not saved here, so no notice will come when its pull request opens.' });
  }
  log.info('task filed', { agentId, issueNumber, worker });
  return JSON.stringify({
    issue_number: issueNumber, issue_url: issueUrl,
    ...(saved ? { task_id: String(saved.id), task_key: saved.task_key, task_marker: taskMarker(saved.task_key) } : {}),
  });
}
