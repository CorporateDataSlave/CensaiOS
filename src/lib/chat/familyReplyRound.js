import { familyReplyNotice, newStoppedNotices } from './familyReply.js';

// The chat lines one agent's thread has not shown yet, from one round of its
// wake-ups: finished family replies first, then mail that stopped at its turn
// cap (one line, once). `current` is the thread as it stands, `seen` is the
// caller's own set of ids it has already handled.
export function newFamilyNotices(data, asked, current = [], seen = new Set()) {
  const notices = [];
  for (const wake of data?.wakeups || []) {
    const id = String(wake?.id ?? '');
    if (!id || seen.has(id)) continue;
    if (wake?.agent_id && String(wake.agent_id) !== String(asked)) continue;
    const notice = familyReplyNotice({ ...wake, agent_id: wake.agent_id || asked });
    if (!notice) {
      if (wake?.status === 'completed' || wake?.status === 'failed') seen.add(id);
      continue;
    }
    seen.add(id);
    if (current.some((message) => message?.familyReplyWakeId === notice.familyReplyWakeId)) continue;
    notices.push(notice);
  }
  notices.push(...newStoppedNotices(data, asked, current, seen));
  return notices;
}
