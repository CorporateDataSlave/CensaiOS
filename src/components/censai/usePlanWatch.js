import React from 'react';
import { EMPTY_PLAN_WATCH, planWatchFor } from './planWatch.js';

// Censai the orchestrator: one Censai chat's view of the shared plan watch
// (planWatch.js). The pinned chat and every Censai chat window on the board
// read the same plans from the same looks; when a plan finishes, each of
// them gets its result line through onResult, and the server still lets only
// the first tab post it. No workspaceId (not Censai's chat): no watch.
const noWatch = { subscribe: () => () => {}, getSnapshot: () => EMPTY_PLAN_WATCH, refresh: async () => {}, stop: async () => {} };

export function usePlanWatch({ workspaceId, onResult, enabled = true }) {
  const watch = enabled && workspaceId ? planWatchFor(workspaceId) : noWatch;
  const state = React.useSyncExternalStore(watch.subscribe, watch.getSnapshot, watch.getSnapshot);
  const onResultRef = React.useRef(onResult);
  onResultRef.current = onResult;

  React.useEffect(() => {
    if (watch === noWatch) return undefined;
    return watch.join({ onResult: (plan) => onResultRef.current?.(plan) });
  }, [watch]);

  const refresh = React.useCallback(() => watch.refresh(), [watch]);
  const stop = React.useCallback((id) => watch.stop(id), [watch]);
  return { ...state, refresh, stop };
}
