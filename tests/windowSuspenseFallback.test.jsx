/**
 * @jest-environment jsdom
 */
import React from 'react';
import { jest } from '@jest/globals';
import { act, render, screen } from '@testing-library/react';
import { WindowSuspenseFallback, SLOW_AFTER_MS, STUCK_AFTER_MS } from '../src/components/windows/WindowSuspenseFallback.jsx';
import { windowDisplayName, isDownloadFailure } from '../src/components/windows/windowDisplayName.js';

describe('WindowSuspenseFallback', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  test('says which window is opening, then that it is slow, then offers a way out', () => {
    render(React.createElement(WindowSuspenseFallback, { win: { id: 'w1', kind: 'x', title: 'Floor plan' } }));
    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Opening Floor plan');
    expect(screen.queryByRole('button')).toBeNull();

    act(() => { jest.advanceTimersByTime(SLOW_AFTER_MS); });
    expect(status).toHaveTextContent('Still opening');

    act(() => { jest.advanceTimersByTime(STUCK_AFTER_MS - SLOW_AFTER_MS); });
    expect(status).toHaveTextContent('taking longer than it should');
    expect(screen.getByRole('button', { name: /reload the app/i })).toBeInTheDocument();
  });
});

describe('windowDisplayName', () => {
  test('uses the window title, then the manifest title, never the internal kind', () => {
    expect(windowDisplayName({ title: '  My sheet ' })).toBe('My sheet');
    expect(windowDisplayName({ kind: 'not-a-real-kind' })).toBe('this window');
    expect(windowDisplayName({ kind: 'terminal' })).toBe('Terminal');
  });

  test('tells a failed code download from a crash', () => {
    expect(isDownloadFailure(new TypeError('Failed to fetch dynamically imported module: /a.js'))).toBe(true);
    expect(isDownloadFailure(new Error('Importing a module script failed.'))).toBe(true);
    expect(isDownloadFailure(new Error('Loading chunk 42 failed.'))).toBe(true);
    expect(isDownloadFailure(new Error("Cannot read properties of undefined (reading 'map')"))).toBe(false);
  });
});
