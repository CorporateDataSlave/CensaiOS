export async function getAgentActivity(agentId, { workspaceId } = {}) {
  const qs = workspaceId ? `?workspaceId=${encodeURIComponent(workspaceId)}` : '';
  const res = await fetch(`/api/agent-wakeups/${encodeURIComponent(agentId)}${qs}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to load agent activity');
  return data;
}

// Every asked agent's recent wake-ups in one request, keyed by agent id:
// { [agentId]: { wakeups, unread, stopped } }.
export async function getAgentWakeups(agentIds, { workspaceId } = {}) {
  const params = new URLSearchParams();
  if (workspaceId) params.set('workspaceId', workspaceId);
  params.set('agentIds', (agentIds || []).join(','));
  const res = await fetch(`/api/agent-wakeups?${params.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to load agent activity');
  return data?.agents || {};
}

export async function getMailActivity({ workspaceId, since = null } = {}) {
  const params = new URLSearchParams();
  if (workspaceId) params.set('workspaceId', workspaceId);
  if (since) params.set('since', since);
  const res = await fetch(`/api/mail-activity?${params.toString()}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data?.error || 'Failed to load mail activity');
  return data?.messages || [];
}
