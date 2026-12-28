import React from 'react';
import { useEscapeDismiss } from '../../lib/useEscapeDismiss.js';
import { QuickSharePanel } from '../guest/QuickSharePanel.jsx';
import { ShareIcon } from './CensaiIcons.jsx';

// Top bar: the Share icon opens the quick share panel (make a look or edit
// link, switch links off). Icon only; the title and aria-label name it.
export function ShareButton({ workspaceId, onMoreOptions }) {
  const [open, setOpen] = React.useState(false);
  useEscapeDismiss(open, () => setOpen(false));
  if (!workspaceId) return null;
  return (
    <>
      <button
        type="button" className="hb-share-top ci-hov" aria-label="Share" aria-pressed={open} aria-haspopup="dialog"
        onClick={() => setOpen(!open)} title="Share this board with a link" data-testid="share-button"
      >
        <ShareIcon size={16} />
      </button>
      {open && (
        <QuickSharePanel
          workspaceId={workspaceId}
          onClose={() => setOpen(false)}
          onMoreOptions={() => { setOpen(false); onMoreOptions?.(); }}
        />
      )}
    </>
  );
}
