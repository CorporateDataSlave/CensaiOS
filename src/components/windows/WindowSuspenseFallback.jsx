import React from 'react';
import { windowDisplayName } from './windowDisplayName.js';

// When a window's code takes long to arrive, say so instead of spinning
// forever: a gentle note first, then a way out.
export const SLOW_AFTER_MS = 6000;
export const STUCK_AFTER_MS = 20000;

export function WindowSuspenseFallback({ win, type }) {
  const [phase, setPhase] = React.useState('opening');
  React.useEffect(() => {
    const slow = setTimeout(() => setPhase('slow'), SLOW_AFTER_MS);
    const stuck = setTimeout(() => setPhase('stuck'), STUCK_AFTER_MS);
    return () => { clearTimeout(slow); clearTimeout(stuck); };
  }, []);
  const name = windowDisplayName(win, type);

  return (
    <div className="hb-win-state" role="status" aria-live="polite" data-phase={phase}>
      <div className="hb-empty">
        <span className="hb-win-spinner" aria-hidden="true" />
        <div className="hb-empty-title">Opening {name}</div>
        {phase === 'slow' && (
          <div className="hb-empty-text">Still opening. This can take a little longer on a slow connection.</div>
        )}
        {phase === 'stuck' && (
          <>
            <div className="hb-empty-text">
              This is taking longer than it should. Check your connection, then reload the app. Your board is saved.
            </div>
            <div className="hb-empty-actions">
              <button type="button" className="hb-win-state-btn" onClick={() => window.location.reload()}>Reload the app</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
