import React from 'react';
import { watchAgentWakeups } from '../../lib/agentWakeupRounds.js';
import { useWorkspaceStore } from '../../lib/store.js';

export function useAgentActivity(agentId) {
  const [activity, setActivity] = React.useState({ wakeups: [], unread: 0 });
  const workspaceId = useWorkspaceStore((s) => s.workspaceId);

  // Rides on the page's shared round, so an open agent is not asked for twice.
  React.useEffect(() => {
    if (!agentId) return undefined;
    return watchAgentWakeups({
      workspaceId,
      agentIds: [agentId],
      onData: (_id, data) => setActivity(data),
    });
  }, [agentId, workspaceId]);

  const active = activity.wakeups?.find(wake =>
    ['queued', 'in_progress', 'waiting_children'].includes(wake.status)
  );
  const latest = activity.wakeups?.[0];
  return {
    unread: activity.unread || 0,
    status: active?.status || (activity.unread ? 'notified' : latest?.status === 'failed' ? 'failed' : 'idle'),
    detail: active?.subject || active?.sender_name || latest?.error || '',
  };
}
