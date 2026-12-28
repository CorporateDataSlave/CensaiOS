import React from 'react';
import { MoreIcon } from './CensaiIcons.jsx';
import { MenuSep } from '../chrome/Buttons.jsx';
import { usePresentStore } from '../../lib/presentStore.js';
import { useEscapeDismiss } from '../../lib/useEscapeDismiss.js';
import { GLASS_HOST, glossButton, glossContainer } from '../../lib/theme/gloss.js';

// Top bar "More" (replaces the settings cog): Settings, plus Present and
// Edit scenes until the slides module has its own Present control.
// Items are real <button role="menuitem"> (not chrome/Buttons MenuItem, which
// is a plain div) so Present stays reachable from the keyboard.
function Item({ label, onClick, testId, title }) {
  return (
    <button
      type="button" role="menuitem" onClick={onClick} data-testid={testId} title={title}
      style={{ all: 'unset', boxSizing: 'border-box', display: 'block', width: '100%', padding: '7px 10px', borderRadius: 'var(--radius-float-sm)', fontSize: 'var(--text-sm)', color: 'var(--ink)', cursor: 'pointer' }}
      onMouseEnter={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; }}
      onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent'; }}
      onFocus={(e) => { e.currentTarget.style.background = 'var(--surface-2)'; }}
      onBlur={(e) => { e.currentTarget.style.background = 'transparent'; }}
    >
      {label}
    </button>
  );
}

export function MoreButton({ onOpenSettings }) {
  const [open, setOpen] = React.useState(false);
  const rootRef = React.useRef(null);
  const start = usePresentStore((s) => s.start);
  const setEditorOpen = usePresentStore((s) => s.setEditorOpen);
  useEscapeDismiss(open, () => setOpen(false));

  React.useEffect(() => {
    if (!open) return undefined;
    const onDown = (e) => {
      if (rootRef.current?.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [open]);

  const run = (fn) => () => { setOpen(false); fn?.(); };

  return (
    <div ref={rootRef} style={{ position: 'relative' }}>
      <button
        type="button" className="ci-hov" aria-label="More" aria-haspopup="menu" aria-expanded={open}
        title="More" onClick={() => setOpen((o) => !o)} data-testid="topbar-more"
        style={{
          all: 'unset',
          ...glossButton({ cursor: 'pointer', width: 26, height: 26, borderRadius: 'var(--radius-float-btn)', display: 'grid', placeItems: 'center', color: 'var(--ink-soft)' }),
          ...(open ? { background: 'var(--accent-soft)', color: 'var(--accent-ink)' } : {}),
        }}
      >
        <MoreIcon size={16} />
      </button>
      {open && (
        <div role="menu" aria-label="More" data-testid="topbar-more-menu" className={GLASS_HOST}
          style={glossContainer({ position: 'absolute', top: 34, right: 0, minWidth: 180, padding: 4, borderRadius: 'var(--radius-float)', zIndex: 1200 })}>
          <Item label="Settings" testId="topbar-more-settings" onClick={run(onOpenSettings)} />
          <MenuSep />
          <Item label="Present" testId="present-button" title="Present: F1 to F9 jump to a scene, arrows move, Esc ends" onClick={run(() => start())} />
          <Item label="Edit scenes" testId="present-scenes-button" onClick={run(() => setEditorOpen(true))} />
        </div>
      )}
    </div>
  );
}
