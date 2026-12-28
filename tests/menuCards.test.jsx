/** @jest-environment jsdom */
/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';
import fs from 'node:fs';
import { CommandPalette } from '../src/components/CommandPalette.jsx';
import { HexOrbit } from '../src/components/brand/HexOrbit.jsx';

const sections = (onSelect) => [{
  id: 'chat', label: 'Chat and agents', items: [
    { id: 'chat', label: 'Chat', hint: 'Talk to an agent', icon: <span>i</span>, onSelect },
    { id: 'notes', label: 'Notes', icon: <span>i</span>, onSelect },
  ],
}];

test('each Add menu row is a card: picture tile, name with its hint under it, and a chevron', () => {
  const onSelect = jest.fn();
  render(<CommandPalette open onClose={() => {}} query="" onQueryChange={() => {}} sections={sections(onSelect)} />);
  const row = document.querySelector('[data-palette-item="chat"]');
  expect(row.querySelector('.hb-palette-tile')).toBeInTheDocument();
  const text = row.querySelector('.hb-palette-text');
  expect(text.querySelector('.hb-palette-label')).toHaveTextContent('Chat');
  expect(text.querySelector('.hb-palette-hint')).toHaveTextContent('Talk to an agent');
  expect(row.querySelector('.hb-palette-chevron')).toBeInTheDocument();
  // A row with no hint shows no empty second line.
  expect(document.querySelector('[data-palette-item="notes"] .hb-palette-hint')).toBeNull();
  // Still one keyboard-picked row, and a click still opens it.
  expect(screen.getAllByRole('option').filter((o) => o.getAttribute('aria-selected') === 'true')).toHaveLength(1);
  fireEvent.click(row);
  expect(onSelect).toHaveBeenCalledTimes(1);
});

test('the hexagon ring has the mark in the middle and six module hexagons that turn back to stay upright', () => {
  render(<HexOrbit size={120} />);
  const svg = screen.getByRole('img', { name: 'censaiOS' });
  expect(svg.querySelectorAll('.hb-hex-ring .hb-hex-upright .hb-hex-cell')).toHaveLength(6);
  expect(svg.querySelectorAll('.hb-hex-spoke')).toHaveLength(6);
  expect(svg.querySelector('.hb-hex-core')).toBeInTheDocument();
});

test('the ring stops turning for people who ask for less motion', () => {
  const css = fs.readFileSync('src/index.css', 'utf8');
  const reduced = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
  expect(reduced).toMatch(/\.hb-hex-ring[^{]*\{\s*animation: none/);
});

test('the loading screen shows the same hexagon ring before the app starts', () => {
  const html = fs.readFileSync('index.html', 'utf8');
  expect(html).toContain('class="hb-hex-orbit"');
  expect((html.match(/class="hb-hex-cell"/g) || [])).toHaveLength(6);
});
