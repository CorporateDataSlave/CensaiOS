// One shared round for everything on the page that watches agent wake-ups:
// the toolbar's family threads, an open chat and an open agent window. Every
// 3 seconds, while the page is visible, each board gets one request for all
// the agents anyone is watching, and each watcher is handed its agents' part.
import { getAgentWakeups } from './api/agentActivity.js';
import { logFailure } from './appLog/browserLog.js';

export const WAKEUP_ROUND_MS = 3000;
const MAX_PER_REQUEST = 100; // the route's limit (server/routes/agents/wakeupsBatch.js)

const boards = new Map();
let listening = false;

const pageVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';

function hand(board, watcher) {
  if (!board.watchers.has(watcher) || !board.latest) return;
  for (const id of watcher.agentIds) {
    if (board.latest[id]) watcher.onData(id, board.latest[id]);
  }
}

async function runRound(board) {
  if (!pageVisible() || board.busy) return;
  const ids = [...new Set([...board.watchers].flatMap((watcher) => watcher.agentIds))];
  if (!ids.length) return;
  board.busy = true;
  try {
    const parts = [];
    for (let i = 0; i < ids.length; i += MAX_PER_REQUEST) parts.push(ids.slice(i, i + MAX_PER_REQUEST));
    const answers = await Promise.all(
      parts.map((part) => getAgentWakeups(part, { workspaceId: board.workspaceId })),
    );
    board.latest = Object.assign({}, ...answers);
    board.at = Date.now();
    board.failing = false;
    for (const watcher of [...board.watchers]) hand(board, watcher);
  } catch (err) {
    // The next round asks again; one line per outage, not one per round.
    if (!board.failing) logFailure('Could not check for new family replies', err, 'family-replies');
    board.failing = true;
  } finally {
    board.busy = false;
  }
  if (board.soon) clearTimeout(board.soon);
  board.soon = null;
  // Only ask again when a current watcher needs an agent this round did not cover.
  if ([...board.watchers].some((watcher) => watcher.agentIds.some((id) => !ids.includes(id)))) runRound(board);
}

function startSoon(board) {
  if (board.soon) return;
  board.soon = setTimeout(() => {
    board.soon = null;
    runRound(board);
  }, 0);
}

function listenForVisibility() {
  if (listening || typeof document === 'undefined') return;
  listening = true;
  document.addEventListener('visibilitychange', () => {
    if (!pageVisible()) return;
    for (const board of boards.values()) runRound(board);
  });
}

/**
 * Watch some agents' wake-ups on one board. `onData(agentId, { wakeups,
 * unread, stopped })` is called after every round. Returns the function that
 * stops watching.
 */
export function watchAgentWakeups({ workspaceId, agentIds, onData }) {
  const ids = [...new Set((agentIds || []).filter(Boolean).map(String))];
  if (!ids.length || typeof onData !== 'function') return () => {};
  const key = workspaceId || '';
  let board = boards.get(key);
  if (!board) {
    board = { workspaceId: workspaceId || null, watchers: new Set(), latest: null, at: 0, busy: false, failing: false, soon: null, timer: null };
    board.timer = setInterval(() => { if (pageVisible()) runRound(board); }, WAKEUP_ROUND_MS);
    boards.set(key, board);
    listenForVisibility();
  }
  const watcher = { agentIds: ids, onData };
  board.watchers.add(watcher);
  // A late joiner reuses the round that just ran when it covers its agents.
  const covered = board.latest && Date.now() - board.at < WAKEUP_ROUND_MS && ids.every((id) => board.latest[id]);
  if (covered) queueMicrotask(() => hand(board, watcher));
  else startSoon(board);

  return () => {
    board.watchers.delete(watcher);
    if (board.watchers.size) return;
    clearInterval(board.timer);
    if (board.soon) clearTimeout(board.soon);
    board.soon = null;
    if (boards.get(key) === board) boards.delete(key);
  };
}
