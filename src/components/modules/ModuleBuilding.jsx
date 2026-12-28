/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { partialModuleReply } from '../../lib/modules/moduleFormat.js';
import { LiveBuildPreview } from './LiveBuildPreview.jsx';

const STEPS = [
  { id: 'plan', label: 'Reading the request', at: 0 },
  { id: 'manifest', label: 'Writing the manifest', at: 1 },
  { id: 'code', label: 'Writing the module', at: 2 },
  { id: 'check', label: 'Checking it runs in the sandbox', at: 3 },
];

function stageOf(text, partial) {
  if (!text) return 0;
  if (partial.html !== null) return partial.done ? 3 : 2;
  return 1;
}

function useElapsed(startedAt, running) {
  const start = React.useMemo(() => Date.parse(startedAt || '') || Date.now(), [startedAt]);
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    if (!running) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [running]);
  return Math.max(0, Math.floor((now - start) / 1000));
}

function tail(text, lines = 18) {
  const all = String(text || '').split('\n');
  return all.slice(-lines).join('\n');
}

function sizeLabel(chars) {
  return chars >= 1000 ? `${(chars / 1000).toFixed(1)}k` : String(chars);
}

/**
 * A module while it is being written. Once the model starts on the module
 * body, the window shows the module itself being built live (style, then the
 * markup piece by piece); until then it shows the request and the build
 * steps. Everyone on the board sees this, whoever started it.
 */
export function ModuleBuilding({ win, preview, tokens, stalled, onRetry, onCancel }) {
  const failed = win.status === 'error';
  const seconds = useElapsed(win.buildStartedAt, !failed);
  const partial = React.useMemo(() => partialModuleReply(preview), [preview]);
  const stage = stageOf(preview, partial);
  const live = !failed && partial.html !== null;
  const chars = Number(win.buildChars) || String(preview || '').length;

  if (failed) {
    return (
      <div className="hb-module-build" data-module-state="error">
        <div className="hb-module-build-head">
          <span className="hb-module-kicker">Build failed</span>
        </div>
        <p className="hb-module-request">{win.request || 'New module'}</p>
        <p className="hb-module-error">{win.error || 'The build failed.'}</p>
        <div className="hb-module-row">
          <button type="button" className="hb-btn" data-primary="true" onClick={onRetry}>Try again</button>
        </div>
      </div>
    );
  }

  return (
    <div className="hb-module-build" data-module-state="building" data-module-live={live ? 'true' : undefined}>
      <div className="hb-module-build-bar">
        <span className="hb-module-build-dot" aria-hidden="true" />
        <span className="hb-module-build-step" aria-live="polite">{STEPS[stage].label}</span>
        <span className="hb-module-elapsed">{chars ? `${sizeLabel(chars)} · ` : ''}{seconds}s</span>
        {onCancel && <button type="button" className="hb-btn" onClick={onCancel}>Stop</button>}
      </div>
      <div className="hb-module-progress" role="progressbar" aria-label="Building" />
      {stalled && (
        <div className="hb-module-row hb-module-build-pad">
          <span className="hb-module-elapsed">This build stopped reporting.</span>
          <button type="button" className="hb-btn" onClick={onRetry}>Start again</button>
        </div>
      )}
      {live ? (
        <LiveBuildPreview html={partial.html} tokens={tokens} />
      ) : (
        <div className="hb-module-build-intro">
          <p className="hb-module-request">{win.request || 'New module'}</p>
          <ul className="hb-module-steps">
            {STEPS.map(step => (
              <li key={step.id} data-state={step.at < stage ? 'done' : step.at === stage ? 'now' : 'next'}>
                {step.at < stage ? 'Done' : step.at === stage ? 'Now' : 'Next'} · {step.label}
              </li>
            ))}
          </ul>
          <pre className="hb-module-code" aria-label="Code so far">{tail(preview) || 'Waiting for the model…'}</pre>
        </div>
      )}
    </div>
  );
}
