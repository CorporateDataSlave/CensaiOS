/**
 * @jest-environment jsdom
 */
import React from 'react';
import { jest } from '@jest/globals';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WindowLazyErrorBoundary } from '../src/components/windows/WindowLazyErrorBoundary.jsx';

const h = React.createElement;

describe('WindowLazyErrorBoundary', () => {
  let consoleError;
  beforeEach(() => { consoleError = jest.spyOn(console, 'error').mockImplementation(() => {}); });
  afterEach(() => consoleError.mockRestore());

  test('contains lazy window load failures inside the window body', async () => {
    const LazyBrokenWindow = React.lazy(() => Promise.reject(new Error('chunk unavailable')));
    render(h(WindowLazyErrorBoundary, { win: { id: 'w1', kind: 'agent' }, type: 'agent' },
      h(React.Suspense, { fallback: h('div', null, 'loading window...') }, h(LazyBrokenWindow))));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('stopped working'));
    // The program's own words are kept, folded away under "What went wrong".
    expect(screen.getByText('What went wrong')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('chunk unavailable');
  });

  test('names the window the way a person knows it, not by its internal kind', async () => {
    function Boom() { throw new Error('x is not a function'); }
    render(h(WindowLazyErrorBoundary, { win: { id: 'w2', kind: 'diagram', title: 'Floor plan' }, type: 'diagram' }, h(Boom)));
    expect(screen.getByRole('alert')).toHaveTextContent('Floor plan stopped working');
    expect(screen.getByRole('alert')).toHaveTextContent('The rest of your board is fine');
  });

  test('"Try again" draws the window again, and it shows once it works', () => {
    let broken = true;
    function Flaky() { if (broken) throw new Error('first draw failed'); return h('p', null, 'window content'); }
    render(h(WindowLazyErrorBoundary, { win: { id: 'w3', kind: 'notes', title: 'Notes' } }, h(Flaky)));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    broken = false;
    fireEvent.click(screen.getByRole('button', { name: /try again/i }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('window content')).toBeInTheDocument();
  });

  test('a window whose code did not download offers a reload, not a retry that cannot help', async () => {
    const LazyGone = React.lazy(() => Promise.reject(new TypeError('Failed to fetch dynamically imported module: /assets/Vex-abc.js')));
    render(h(WindowLazyErrorBoundary, { win: { id: 'w4', kind: 'vex', title: 'Vex' }, type: 'vex' },
      h(React.Suspense, { fallback: null }, h(LazyGone))));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Could not load Vex'));
    expect(screen.getByRole('button', { name: /reload the app/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).toBeNull();
  });
});

test('a window that fails again after "Try again" also offers a reload', () => {
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  function Always() { throw new Error('still broken'); }
  render(h(WindowLazyErrorBoundary, { win: { id: 'w5', kind: 'notes', title: 'Notes' } }, h(Always)));
  expect(screen.queryByRole('button', { name: /reload the app/i })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: /try again/i }));
  expect(screen.getByRole('button', { name: /reload the app/i })).toBeInTheDocument();
  spy.mockRestore();
});
