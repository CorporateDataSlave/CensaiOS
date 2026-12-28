/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { Icon } from '../Icons.jsx';
import { AgentAvatar } from '../Agents.jsx';

/**
 * "Agent info": the (i) in a chat's header opens this small card, which holds
 * what used to sit in the header as tabs (Memory, Scout, Tools, Share). The
 * card eases down from the header; Escape or a click outside closes it
 * (onClose gets 'outside' for a click, so the (i) that was clicked can tell
 * the click closed the card and should not open it again).
 *
 *   rows    [{ id, label, hint, icon, onSelect }]
 *   line    the model or role, under the name
 */
export function AgentInfoCard({ agent, line, rows = [], onClose }) {
  const ref = React.useRef(null);
  React.useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') onClose?.('key'); };
    const onDown = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose?.('outside');
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onDown, true);
    };
  }, [onClose]);

  return (
    <div ref={ref} className="hb-agent-info" role="dialog" aria-label={`About ${agent.name}`} data-testid="agent-info" data-no-drag>
      <div className="hb-agent-info-head">
        <AgentAvatar agent={agent} size={28} />
        <div className="hb-agent-info-who">
          <div className="hb-agent-info-name">{agent.name}</div>
          {line && <div className="hb-agent-info-line">{line}</div>}
        </div>
      </div>
      {rows.length > 0 && (
        <div className="hb-agent-info-rows">
          {rows.map((r) => (
            <button key={r.id} type="button" className="hb-agent-info-row" data-testid={`agent-info-${r.id}`}
              onClick={() => r.onSelect?.()}>
              <span className="hb-agent-info-icon" aria-hidden="true">{r.icon}</span>
              <span className="hb-agent-info-text">
                <span className="hb-agent-info-label">{r.label}</span>
                <span className="hb-agent-info-hint">{r.hint}</span>
              </span>
              <Icon.Chevron size={12} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
