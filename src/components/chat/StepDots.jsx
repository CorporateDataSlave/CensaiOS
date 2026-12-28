/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { ToolCallList } from './ToolCallCard.jsx';
import { describeToolEvent } from './toolActivity.js';

/**
 * The steps of a reply as a small grid of dots, one dot per step, three to a
 * row (the owner's sketch, "number of steps"). It stands in for the list of
 * step cards and the pulsing "Thinking" dots.
 *
 * While the reply is coming, the step under way is the one dot in the success
 * colour, with a slow ring rippling out of it; finished steps are amber. The
 * line beside the grid says what the current step is, and changes with a slow
 * cross-fade, never a jump. A step that waits for an OK is a hollow ring and a
 * failed one is red, so neither hides inside the grid.
 *
 * Once the reply is in, the grid stays as a quiet "6 steps" button; pressing it
 * opens the full list of step cards underneath.
 *
 *   tools      finished steps (activity entries: { tool, summary, ok, ... })
 *   running    the step under way, or null
 *   live       true while the reply is still coming
 *   streaming  true once the reply's text has started
 */
export function StepDots({ tools = [], running = null, live = false, streaming = false }) {
  const [open, setOpen] = React.useState(false);
  const steps = tools.map((detail) => {
    const d = describeToolEvent(detail, { past: true });
    const state = d.waiting ? 'waiting' : (d.ok === false ? 'failed' : 'done');
    return { state, label: d.label };
  });
  if (live) {
    // Between steps the agent is thinking about the next one, so that next
    // step is the green dot until it has a name.
    if (running) steps.push({ state: 'active', label: describeToolEvent(running).label });
    else if (!streaming) steps.push({ state: 'active', label: steps.length ? 'Thinking it over' : 'Thinking' });
  }
  if (steps.length === 0) return null;

  const waiting = steps.filter((s) => s.state === 'waiting').length;
  const failed = steps.filter((s) => s.state === 'failed').length;
  const doneCount = steps.filter((s) => s.state !== 'active').length;
  const current = steps.find((s) => s.state === 'active');

  const grid = (
    <span className="hb-steps-grid" aria-hidden="true">
      {steps.map((s, i) => <span key={i} className="hb-steps-dot" data-state={s.state} />)}
    </span>
  );

  if (live) {
    const label = current ? current.label : 'Writing the answer';
    return (
      <div className="hb-steps" data-live="true" role="status" aria-live="polite" data-testid="step-dots">
        {grid}
        <span className="hb-steps-text">
          {/* A new key on each step lets the line fade in again, slowly. */}
          <span key={label} className="hb-steps-now">{label}</span>
          {doneCount > 0 && <span className="hb-steps-count">{doneCount} done</span>}
        </span>
      </div>
    );
  }

  const summary = [
    `${steps.length} ${steps.length === 1 ? 'step' : 'steps'}`,
    waiting ? `${waiting} waiting for an OK` : null,
    failed ? `${failed} failed` : null,
  ].filter(Boolean).join(' · ');
  return (
    <div className="hb-steps-wrap" data-testid="step-dots">
      <button type="button" className="hb-steps" aria-expanded={open} onClick={() => setOpen((o) => !o)}
        title={open ? 'Hide the steps' : 'See each step'}>
        {grid}
        <span className="hb-steps-text"><span className="hb-steps-now">{summary}</span></span>
      </button>
      {open && <div className="hb-steps-detail"><ToolCallList tools={tools} /></div>}
    </div>
  );
}
