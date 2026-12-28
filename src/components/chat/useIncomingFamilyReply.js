import React from 'react';
import { watchAgentWakeups } from '../../lib/agentWakeupRounds.js';
import { newFamilyNotices } from '../../lib/chat/familyReplyRound.js';

// While this agent's chat is on screen, append the acceptance from a reply
// wake as soon as it finishes. The person does not type anything. It rides on
// the page's shared round (agentWakeupRounds.js), so it adds no request of its own.
export function useIncomingFamilyReply({
  agentId, workspaceId, messages, onReply, inactive = false,
}) {
  const seen = React.useRef(new Set());
  const onReplyRef = React.useRef(onReply);
  const messagesRef = React.useRef(messages);
  onReplyRef.current = onReply;
  messagesRef.current = messages;

  React.useEffect(() => {
    if (inactive || !agentId || !workspaceId) return undefined;
    return watchAgentWakeups({
      workspaceId,
      agentIds: [agentId],
      onData: (asked, data) => {
        const current = messagesRef.current || [];
        for (const notice of newFamilyNotices(data, asked, current, seen.current)) {
          onReplyRef.current(asked, notice);
        }
      },
    });
  }, [agentId, workspaceId, inactive]);
}
