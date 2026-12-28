import React from 'react';
import { logFailure } from '../../lib/appLog/browserLog.js';

// A plan's result line in a Censai chat window on the board. Plans belong to
// one person, and a board window's chat is shared with everyone on the board,
// so the line is kept in this browser only (like the pinned chat's threads),
// never written into the window's shared messages.
const KEY = 'homebase.censai.boardPlanLines.v1';
const KEEP = 20;

function readAll() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(KEY) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch (error) {
    logFailure('censai-orchestrator: could not read the board chat\'s plan lines', error, 'censai-orchestrator');
    return {};
  }
}

const linesFor = (windowId) => (windowId ? readAll()[windowId] || [] : []);

/** windowId: the window and its conversation ("New chat" starts an empty list); null keeps none. */
export function useBoardPlanLines(windowId) {
  const [kept, setKept] = React.useState(() => ({ windowId, lines: linesFor(windowId) }));
  // Another window or a new chat: its own lines.
  if (kept.windowId !== windowId) setKept({ windowId, lines: linesFor(windowId) });
  const lines = kept.windowId === windowId ? kept.lines : [];

  const add = React.useCallback((line) => {
    if (!windowId) return;
    setKept((now) => {
      const next = [...(now.windowId === windowId ? now.lines : []), line].slice(-KEEP);
      try {
        window.localStorage.setItem(KEY, JSON.stringify({ ...readAll(), [windowId]: next }));
      } catch (error) {
        logFailure('censai-orchestrator: could not keep a plan line for the board chat', error, 'censai-orchestrator');
      }
      return { windowId, lines: next };
    });
  }, [windowId]);

  return { lines, add };
}

/** Where each line goes: after the last message sent at or before it (-1 = before them all). */
export function placeLines(msgs, lines) {
  const byIndex = new Map();
  for (const line of lines) {
    const at = Date.parse(line.at || '') || 0;
    let after = msgs.length - 1;
    while (after >= 0 && (Date.parse(msgs[after]?.at || '') || 0) > at) after -= 1;
    if (!byIndex.has(after)) byIndex.set(after, []);
    byIndex.get(after).push(line);
  }
  return byIndex;
}
