// What a coding job's agent is told, and the mail that carries it.
// Reached through agentTaskStore.js and agentTasks.js.

// ── Telling the agent, once ────────────────────────────────────────

/** What the agent is told about, as one word per notice: pr_open:77, merged:77, done:77. */
export function noticeKey(task) {
  return ['pr_open', 'merged', 'done'].includes(task.status) ? `${task.status}:${task.pr_number ?? 0}` : null;
}

export function noticeText(task) {
  const job = `task #${task.issue_number}`;
  if (task.status === 'done') {
    const checks = task.checks_state === 'none' ? 'this repository has no checks, so none ran' : 'its checks passed';
    const proof = task.pr_number && task.already_fixed_state !== 'verified'
      ? `pull request #${task.pr_number} is merged${task.merge_commit_sha ? ` as ${String(task.merge_commit_sha).slice(0, 7)}` : ''}, ${checks} and a review covers its latest commit: ${task.pr_url}`
      : `commit ${String(task.merge_commit_sha || '').slice(0, 7)} on the main branch already fixes it, and a review confirmed that`;
    return `Done: for ${job}, ${proof}. Run read_app_log and check the fix.`;
  }
  const state = task.status === 'merged' ? 'merged' : 'open';
  const gap = task.status === 'merged' && task.blocker ? ` Not done yet: ${task.blocker}` : '';
  return `Pull request #${task.pr_number} for ${job} is ${state}: ${task.pr_url}.${gap} Run read_app_log and check the fix.`;
}

// The mail comes from another family agent so it can wake the recipient
// (an agent never wakes itself). As an agent_report it wakes the agent
// without the agent mailing a reply back to the sender.
const noticeSender = (agentId) => (agentId === 'architect' ? 'censai' : 'architect');
const NOTICE_SUBJECT = { pr_open: 'pull request open', merged: 'pull request merged', done: 'done' };

/** Default notice: one wakeable family mail into the agent's chat. */
export async function sendTaskNotice(task, { sendMail } = {}) {
  // Family mail needs a board and a person; a job filed without them has nobody to tell.
  if (!task.workspace_id || !task.created_by) return null;
  const send = sendMail || (await import('../memory.js')).sendAgentMessage;
  return send(noticeSender(task.agent_id), task.agent_id, noticeText(task), {
    workspaceId: task.workspace_id,
    userId: task.created_by,
    messageType: 'agent_report',
    priority: 'high',
    subject: `GitHub task #${task.issue_number}: ${NOTICE_SUBJECT[task.status] || 'pull request open'}`,
    importanceScore: 0.8,
    // The same key on every try, so the mail layer drops a second copy of a try that did go out.
    idempotencyKey: noticeMailKey(task),
  });
}

/** The key a notice's mail is stored under (agent_messages.idempotency_key), the same on every try. */
export const noticeMailKey = (task) => `github-agent-task:${task.id}:${task.status}:${task.pr_number}`;
