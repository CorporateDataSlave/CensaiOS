import React from 'react';
import './censai-icons.css';

// Censai icon set (drawn by the owner, 2026-11-25). Port of _prototypes/censai-icons/index.html.
// Rules: one 24px grid, 2px round strokes, color = currentColor (theme drives it).
// Inline SVG only. Never <symbol>/<use>, or the hover and pulse animations stop running.
// Hover animations fire when any ancestor has className "ci-hov" (put it on the button).

function Svg({ size = 16, className = '', children }) {
  return (
    <svg className={`ci ${className}`} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function ShareIcon({ size }) {
  return (
    <Svg size={size}>
      <g className="ci-stroke ci-share" transform="translate(-0.75 2)">
        <path className="ci-ln" d="M10.3 8.9 13.8 7" />
        <path className="ci-ln" d="M10.4 11 12.9 12.7" />
        <rect className="ci-sq" x="14" y="2.5" width="6" height="6" rx="1" />
        <circle className="ci-ci" cx="8" cy="10" r="2.5" />
        <path className="ci-tr" d="M14.2 11.5 17.6 17.5H10.8Z" />
      </g>
    </Svg>
  );
}

export function PenIcon({ size }) {
  return (
    <Svg size={size}>
      <g className="ci-stroke ci-pen">
        <path className="ci-squiggle" pathLength="1" d="M2 17.5c1.6-2.2 3.2-2.2 3.6-.2s2 2.4 4.9-3.6" />
        <g className="ci-marker">
          <g transform="translate(13.2 12) rotate(-35)">
            <rect x="0" y="-2.6" width="10" height="5.2" rx="1.2" />
            <path d="M0-2.6-3 0 0 2.6" />
            <path d="M2.6-2.6v5.2" />
          </g>
        </g>
      </g>
    </Svg>
  );
}

export function MoreIcon({ size }) {
  return (
    <Svg size={size}>
      <g className="ci-stroke ci-more" strokeWidth="1.75">
        <circle cx="12" cy="5" r="1.9" />
        <circle cx="12" cy="12" r="1.9" />
        <circle cx="12" cy="19" r="1.9" />
      </g>
    </Svg>
  );
}

// state: 'ok' (steady light) | 'busy' (pulse) | 'error' (pulse, danger color) | 'idle' (dim)
export function LiveIcon({ size, state = 'ok' }) {
  return (
    <Svg size={size} className={`ci-live ci-live--${state}`}>
      <g className="ci-stroke ci-live">
        <rect className="ci-bar" x="2" y="8.4" width="20" height="7.2" rx="1.6" />
        <path d="M5 11.4h9" strokeWidth="1.25" />
        <path d="M5 13.4h6.5" strokeWidth="1.25" />
        <g className="ci-ledgroup" style={{ color: state === 'error' ? undefined : 'var(--success)' }}>
          <circle className="ci-glow" cx="18.4" cy="11.6" r="2.6" />
          <circle className="ci-halo" cx="18.4" cy="11.6" r="1.3" />
          <circle className="ci-ping" cx="18.4" cy="11.6" r="1.3" />
          <circle className="ci-led"  cx="18.4" cy="11.6" r="1.3" />
        </g>
      </g>
    </Svg>
  );
}
