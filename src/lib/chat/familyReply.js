// A completed family-reply wake, turned into one chat line from the agent
// who was woken (the original sender). Not a person saying "check your
// messages" — the wake already accepted the reply.

export const REPLY_NOTICE_WINDOW_MS = 6 * 60 * 60 * 1000;

// A thread id is not enough: an opening agent-to-agent message can already
// belong to a thread. Only a report back to the sender is a return.
function isReturnWake(wake) {
  return wake.message_type === 'agent_report';
}

function clip(text, max = 700) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, max - 1).trimEnd()}…`;
}

export function familyReplyNotice(wake, now = Date.now()) {
  if (!wake || wake.status !== 'completed' || !wake.agent_id) return null;
  if (!isReturnWake(wake)) return null;
  const answer = String(wake.response || '').trim();
  if (!answer || /check your messages/i.test(answer)) return null;
  const at = Date.parse(wake.updated_at || '');
  if (!Number.isFinite(at) || now - at > REPLY_NOTICE_WINDOW_MS || at - now > 60_000) return null;
  const quote = clip(wake.content);
  const who = wake.sender_name || 'Family';
  const text = quote ? `${who} replied: ${quote}\n\n${answer}` : answer;
  return {
    from: wake.agent_id,
    text,
    ts: now,
    at: new Date(now).toISOString(),
    familyReplyWakeId: String(wake.id),
  };
}

// Family mail that stopped at its turn cap (server/agent-wakeups/threadGuards.js),
// as one chat line from the agent whose last message was held. The person did
// not have to stop anything; this tells them it ended and where it stands.
export function exchangeStoppedNotice(stop, now = Date.now()) {
  if (!stop || !stop.id || !stop.from_agent) return null;
  const at = Date.parse(stop.created_at || '');
  if (!Number.isFinite(at) || now - at > REPLY_NOTICE_WINDOW_MS || at - now > 60_000) return null;
  const me = stop.from_name || stop.from_agent;
  const them = stop.to_name || stop.to_agent || 'the other family member';
  const turns = Number(stop.max_turns) || 0;
  const quote = clip(stop.content, 300);
  const text = `${me} and ${them} stopped by themselves${turns ? ` after ${turns} turns of family mail` : ''}. `
    + `My last message to ${them} was filed without waking them${quote ? `: "${quote}"` : '.'}`
    + '\n\nNothing more happens on this until you ask.';
  return {
    from: stop.from_agent,
    text,
    ts: now,
    at: new Date(now).toISOString(),
    familyReplyWakeId: `stopped:${stop.id}`,
  };
}

// The stop lines a chat has not shown yet, from one load of an agent's
// activity. `seen` is the hook's own set of ids it has already handled.
export function newStoppedNotices(data, agentId, current = [], seen = new Set()) {
  const notices = [];
  for (const stop of data?.stopped || []) {
    const key = `stopped:${stop?.id ?? ''}`;
    if (!stop?.id || seen.has(key)) continue;
    // Only the agent whose message was held says it, in its own chat.
    if (stop.from_agent && String(stop.from_agent) !== String(agentId)) continue;
    seen.add(key);
    const notice = exchangeStoppedNotice({ ...stop, from_agent: agentId });
    if (!notice) continue;
    if (current.some((message) => message?.familyReplyWakeId === notice.familyReplyWakeId)) continue;
    notices.push(notice);
  }
  return notices;
}
