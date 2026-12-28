import React from 'react';

// The typed copy of the Sketchpad's handwriting, beside the drawing. It is
// kept on the window (state.handwriting), so it syncs and survives a reload.
const panel = {
  position: 'absolute', top: 56, right: 'var(--space-3)', bottom: 64, width: 'min(44%, 380px)', // clear of the toolbar above and the action bar below
  display: 'flex', flexDirection: 'column', gap: 'var(--space-2)', padding: 'var(--space-3)', zIndex: 11,
  background: 'var(--surface-raised)', border: '1px solid var(--hairline)', borderRadius: 'var(--radius-md)',
  boxShadow: 'var(--elevation-2)', fontFamily: 'var(--font-ui)', fontSize: 'var(--text-sm)', color: 'var(--ink)',
};
const btn = {
  all: 'unset', cursor: 'pointer', padding: 'var(--space-1) var(--space-2)', borderRadius: 'var(--radius-sm)',
  fontSize: 'var(--text-xs)', color: 'var(--ink-soft)', border: '1px solid var(--hairline)',
};

export function handwritingState(win, patch) {
  return { state: { ...(win.state || {}), handwriting: patch } };
}

export function HandwritingNotes({ win, onUpdate }) {
  const notes = win.state?.handwriting || null;
  const [draft, setDraft] = React.useState(notes?.text || '');
  const [copied, setCopied] = React.useState(false);
  React.useEffect(() => { setDraft(notes?.text || ''); }, [notes?.text]);
  if (!notes || (!notes.text && !notes.error && !notes.reading)) return null;

  const save = () => { if (draft !== (notes.text || '')) onUpdate?.(handwritingState(win, { text: draft })); };
  const copy = async () => {
    try { await navigator.clipboard.writeText(draft); setCopied(true); } catch { /* quiet: the browser refused the clipboard; the text stays selectable */ setCopied(false); }
    window.setTimeout(() => setCopied(false), 1800);
  };
  const stop = (e) => e.stopPropagation();

  return (
    <div data-testid="handwriting-notes" data-canvas-ui style={panel} onPointerDown={stop} onPointerMove={stop} onPointerUp={stop} onWheel={stop}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
        <strong style={{ flex: 1, fontSize: 'var(--text-sm)' }}>Typed from your handwriting</strong>
        {notes.text ? <button type="button" style={btn} onClick={copy}>{copied ? 'Copied' : 'Copy'}</button> : null}
        <button type="button" style={btn} onClick={() => onUpdate?.(handwritingState(win, null))} title="Close this. Your handwriting stays.">Close</button>
      </div>
      {notes.reading && <div role="status" style={{ color: 'var(--ink-soft)' }}>Reading your handwriting…</div>}
      {notes.error && <div role="alert" style={{ color: 'var(--danger, var(--ink))' }}>{notes.error}</div>}
      {notes.text ? (
        <textarea
          aria-label="Typed notes" value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={save}
          style={{ flex: 1, minHeight: 0, resize: 'none', padding: 'var(--space-2)', borderRadius: 'var(--radius-sm)', border: '1px solid var(--hairline)', background: 'var(--surface)', color: 'var(--ink)', font: 'inherit', lineHeight: 1.5 }}
        />
      ) : null}
      {notes.text ? <div style={{ fontSize: 'var(--text-xs)', color: 'var(--ink-faint)' }}>You can fix words here. Press "Read handwriting" again after writing more.</div> : null}
    </div>
  );
}
