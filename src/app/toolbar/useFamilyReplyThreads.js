import React from 'react';
import { watchAgentWakeups } from '../../lib/agentWakeupRounds.js';
import { newFamilyNotices } from '../../lib/chat/familyReplyRound.js';

// Watch every family thread, not only the one on screen. A reply that
// finishes while another agent is selected still lands in the right thread
// before it ages out of the five-wakeup window. All the agents are asked for
// in one request per round (the page's shared round, agentWakeupRounds.js).
export function useFamilyReplyThreads({
  agentIds, workspaceId, threads, onReply, inactive = false,
}) {
  const seen = React.useRef(new Set());
  const onReplyRef = React.useRef(onReply);
  const threadsRef = React.useRef(threads);
  onReplyRef.current = onReply;
  threadsRef.current = threads;
  const idsKey = (agentIds || []).filter(Boolean).join('\n');

  React.useEffect(() => {
    if (inactive || !workspaceId || !idsKey) return undefined;
    return watchAgentWakeups({
      workspaceId,
      agentIds: idsKey.split('\n'),
      onData: (asked, data) => {
        const current = threadsRef.current?.[asked] || [];
        for (const notice of newFamilyNotices(data, asked, current, seen.current)) {
          onReplyRef.current(asked, notice);
        }
      },
    });
  }, [idsKey, workspaceId, inactive]);
}
