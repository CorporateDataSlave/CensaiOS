/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';

// The Grid mark in a hexagon, with six module hexagons (chat, terminal,
// calendar, music, files, agents) on spokes around it. The ring turns slowly
// and each small hexagon turns back the other way, so its icon stays upright.
// Motion lives in index.css (.hb-hex-orbit) and stops for reduced motion.
// index.html carries a static copy of this drawing for the loading screen.

const RING = 84;
const OUTER = 24;
const CENTER = 36;

function hexPoints(r) {
  return Array.from({ length: 6 }, (_, k) => {
    const a = ((-90 + k * 60) * Math.PI) / 180;
    return `${(r * Math.cos(a)).toFixed(2)},${(r * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
}

const GLYPHS = [
  { id: 'chat', d: 'M-7 -5h14v9h-8l-3 3v-3h-3z' },
  { id: 'terminal', d: 'M-6 -4l4 4-4 4M0 4h6' },
  { id: 'calendar', d: 'M-6 -5h12v11h-12zM-6 -1h12M-3 -7v3M3 -7v3' },
  { id: 'music', d: 'M-1 5V-6l6-1.5V3', dots: [[-3, 5], [3, 3]] },
  { id: 'files', d: 'M-7 -5h5l2 2h7v9h-14z' },
  { id: 'agents', d: 'M-6 6c1-4.5 11-4.5 12 0', dots: [[0, -2.5, 3]] },
];

const MARK = [-14, 0, 14];
const MARK_DOTS = [[0, 0], [1, 0], [2, 0], [0, 1], [0, 2], [1, 2], [2, 2]];

export function HexOrbit({ size = 120, title = 'censaiOS', style }) {
  const outer = hexPoints(OUTER);
  return (
    <svg
      className="hb-hex-orbit" width={size} height={size} viewBox="-112 -112 224 224"
      role={title ? 'img' : undefined} aria-label={title || undefined} aria-hidden={title ? undefined : true}
      style={{ display: 'block', flexShrink: 0, overflow: 'visible', ...style }}
    >
      <g className="hb-hex-ring">
        {GLYPHS.map((g, k) => {
          const a = ((-90 + k * 60) * Math.PI) / 180;
          const cos = Math.cos(a);
          const sin = Math.sin(a);
          return (
            <g key={g.id}>
              <line className="hb-hex-spoke" x1={cos * (CENTER + 3)} y1={sin * (CENTER + 3)} x2={cos * (RING - OUTER - 2)} y2={sin * (RING - OUTER - 2)} />
              <circle className="hb-hex-joint" cx={cos * ((CENTER + RING - OUTER) / 2)} cy={sin * ((CENTER + RING - OUTER) / 2)} r="2" style={{ animationDelay: `${k * 0.4}s` }} />
              <g transform={`translate(${(cos * RING).toFixed(2)} ${(sin * RING).toFixed(2)})`}>
                <g className="hb-hex-upright">
                  <polygon className="hb-hex-cell" points={outer} />
                  <path className="hb-hex-glyph" d={g.d} />
                  {(g.dots || []).map(([x, y, r = 2]) => <circle key={`${x}-${y}`} className="hb-hex-glyph" cx={x} cy={y} r={r} />)}
                </g>
              </g>
            </g>
          );
        })}
      </g>
      <polygon className="hb-hex-core" points={hexPoints(CENTER)} />
      {MARK_DOTS.map(([i, j]) => <circle key={`${i}-${j}`} cx={MARK[i]} cy={MARK[j]} r="5" fill="var(--brand-ink)" />)}
      <circle cx={MARK[1]} cy={MARK[1]} r="5" fill="var(--brand-ultem)" />
    </svg>
  );
}

export default HexOrbit;
