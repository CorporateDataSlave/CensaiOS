/** @jest-environment jsdom */
import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';

const { MoreButton } = await import('../src/components/topbar/MoreButton.jsx');
const { usePresentStore } = await import('../src/lib/presentStore.js');

afterEach(() => {
  act(() => { usePresentStore.setState({ editorOpen: false, presenting: false, emptyNotice: false }); });
});

test('More opens Settings and closes', () => {
  const onOpenSettings = jest.fn();
  render(<MoreButton onOpenSettings={onOpenSettings} />);
  expect(screen.queryByRole('menu')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'More' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'Settings' }));
  expect(onOpenSettings).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('menu')).toBeNull();
});

test('Present and Edit scenes stay reachable from More', () => {
  const start = jest.fn();
  act(() => { usePresentStore.setState({ start }); });
  render(<MoreButton onOpenSettings={jest.fn()} />);

  fireEvent.click(screen.getByTestId('topbar-more'));
  fireEvent.click(screen.getByTestId('present-button'));
  expect(start).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByTestId('topbar-more'));
  fireEvent.click(screen.getByTestId('present-scenes-button'));
  expect(usePresentStore.getState().editorOpen).toBe(true);
});

test('More closes on Escape and on an outside pointerdown', () => {
  render(<><div data-testid="outside" /><MoreButton onOpenSettings={jest.fn()} /></>);
  fireEvent.click(screen.getByTestId('topbar-more'));
  fireEvent.keyDown(document, { key: 'Escape' });
  expect(screen.queryByRole('menu')).toBeNull();

  fireEvent.click(screen.getByTestId('topbar-more'));
  fireEvent.pointerDown(screen.getByTestId('outside'));
  expect(screen.queryByRole('menu')).toBeNull();
});
