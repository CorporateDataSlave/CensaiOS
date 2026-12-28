import { getOpenPlans, markPlanTold, stopPlanRun } from '../../lib/api/censaiPlans.js';
import { logFailure, logToApp } from '../../lib/appLog/browserLog.js';
import { planIsFinished, planIsRunning } from '../../lib/censai/plans.js';

// Censai the orchestrator: ONE watch on the person's plans per board in this
// tab, shared by every place Censai talks (the pinned chat in the corner and
// any Censai chat window on the board). While a plan runs it looks every few
// seconds, so each step shows as it happens; otherwise now and then, to pick
// up plans Censai made in a reply. When a plan finishes, this tab asks the
// server once whether it is the first to tell it; if so, every open Censai
// chat gets the one result line. Two separate watches would race for that
// line and only one chat would ever show it.
const RUNNING_MS = 3000;
const IDLE_MS = 30000;

const EMPTY = { plans: [], stopping: null, stopError: '', pollError: '' };
const watches = new Map();

// Same plans at the same stage: keep the old list, so nothing re-renders.
const samePlans = (a, b) => a.length === b.length
  && a.every((plan, i) => plan.id === b[i].id && plan.updatedAt === b[i].updatedAt);

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden';

function createWatch(workspaceId) {
  let state = EMPTY;
  const subscribers = new Set();
  const chats = new Set();
  const told = new Set();
  let timer = null;
  let inflight = null;
  let again = null;
  let failing = false;
  // Result lines this tab won while no chat was open: the next chat to open gets them.
  const waiting = [];

  // Nothing changed: no new state, so no chat re-renders.
  const set = (patch) => {
    if (Object.keys(patch).every((key) => Object.is(state[key], patch[key]))) return;
    state = { ...state, ...patch };
    for (const fn of subscribers) fn();
  };

  const schedule = () => {
    clearTimeout(timer);
    timer = null;
    if (!chats.size || hidden()) return;
    timer = setTimeout(() => { watch.refresh(); }, state.plans.length ? RUNNING_MS : IDLE_MS);
  };

  const onVisible = () => {
    if (hidden()) { clearTimeout(timer); timer = null; } else watch.refresh();
  };

  const tell = async (plan) => {
    // No chat open to show it: leave it for the next one.
    if (told.has(plan.id) || !chats.size) return;
    told.add(plan.id);
    try {
      const { first, plan: full } = await markPlanTold({ workspaceId, id: plan.id });
      if (!first) return;
      if (!chats.size) { waiting.push(full || plan); return; }
      for (const chat of chats) {
        try { chat.onResult?.(full || plan); } catch (error) { logFailure('censai-orchestrator: a chat could not show a plan\'s result line', error, 'censai-orchestrator'); }
      }
      logToApp('info', `censai-orchestrator: plan ${plan.status}, result line shown in ${chats.size} ${chats.size === 1 ? 'chat' : 'chats'}`, { where: 'censai-orchestrator' });
    } catch (error) {
      told.delete(plan.id);
      logFailure('censai-orchestrator: could not post a plan\'s result line', error, 'censai-orchestrator');
    }
  };

  const look = async () => {
    let open;
    try {
      open = await getOpenPlans({ workspaceId });
    } catch (error) {
      // Offline or signed out: say so where the cards are, try again next look.
      if (!chats.size) return;
      if (!failing) logFailure('censai-orchestrator: could not check on the plans', error, 'censai-orchestrator');
      failing = true;
      set({ pollError: `Could not check on your plans just now (${error?.message || 'no answer'}). Trying again in a few seconds.` });
      return;
    }
    if (!chats.size) return;
    failing = false;
    const running = open.filter(planIsRunning);
    set({ plans: samePlans(state.plans, running) ? state.plans : running, pollError: '' });
    for (const plan of open.filter(planIsFinished)) await tell(plan);
  };

  const watch = {
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    getSnapshot: () => state,
    /** A chat starts listening; the first one starts the looks, the last one to leave stops them. */
    join(chat) {
      chats.add(chat);
      for (const plan of waiting.splice(0)) {
        try { chat.onResult?.(plan); } catch (error) { logFailure('censai-orchestrator: a chat could not show a plan\'s result line', error, 'censai-orchestrator'); }
      }
      if (chats.size === 1) {
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible);
        watch.refresh();
      }
      return () => {
        chats.delete(chat);
        if (chats.size) return;
        // Nobody is watching: forget what was seen, the next chat starts fresh
        // (the server still lets only the first tab post a result line).
        clearTimeout(timer);
        timer = null;
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible);
        told.clear();
        failing = false;
        set(EMPTY);
      };
    },
    /** Look now. One look at a time: an ask during a look gets one more look right after it. */
    refresh() {
      if (inflight) {
        again ??= inflight.then(() => { again = null; return watch.refresh(); });
        return again;
      }
      inflight = look().finally(() => { inflight = null; schedule(); });
      return inflight;
    },
    async stop(id) {
      set({ stopping: id, stopError: '' });
      try {
        await stopPlanRun({ workspaceId, id });
        logToApp('info', 'censai-orchestrator: plan stopped from the chat', { where: 'censai-orchestrator' });
      } catch (error) {
        set({ stopError: `Stop did not go through: ${error?.message || 'no answer'}` });
        logFailure('censai-orchestrator: stop did not go through', error, 'censai-orchestrator');
      } finally {
        set({ stopping: null });
        await watch.refresh();
      }
    },
  };
  return watch;
}

/** The one watch for this board in this tab, kept for the tab's life so a chat that comes back finds it. */
export function planWatchFor(workspaceId) {
  if (!watches.has(workspaceId)) watches.set(workspaceId, createWatch(workspaceId));
  return watches.get(workspaceId);
}

export const EMPTY_PLAN_WATCH = EMPTY;
