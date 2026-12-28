/**
 * @jest-environment jsdom
 */
import React from 'react';
import { jest } from '@jest/globals';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { N8nWindow } from '../src/components/N8nWindow.jsx';
import { useWorkspaceStore } from '../src/lib/store.js';

beforeEach(() => {
  useWorkspaceStore.setState({ wins: [] });
  global.fetch = jest.fn();
});

afterEach(cleanup);

describe('N8nWindow', () => {
  test('renders without throwing and displays empty state when not configured', () => {
    const win = { id: 'w-n8n', kind: 'n8n' };
    const onUpdate = jest.fn();

    render(<N8nWindow win={win} onUpdate={onUpdate} />);

    expect(screen.getByText('n8n')).toBeInTheDocument();
    expect(screen.getByText('Not configured')).toBeInTheDocument();
    expect(screen.getByText('Connect to n8n')).toBeInTheDocument();
  });

  test('submitting URL form calls onUpdate with the typed URL', () => {
    const win = { id: 'w-n8n', kind: 'n8n' };
    const onUpdate = jest.fn();

    render(<N8nWindow win={win} onUpdate={onUpdate} />);

    const input = screen.getByPlaceholderText('http://localhost:5678');
    fireEvent.change(input, { target: { value: 'http://n8n.my-domain.com:5678' } });

    const loadBtn = screen.getByRole('button', { name: 'Load' });
    fireEvent.click(loadBtn);

    expect(onUpdate).toHaveBeenCalledWith({ url: 'http://n8n.my-domain.com:5678' });
  });

  test('renders iframe and Change URL button when configured', () => {
    const win = { id: 'w-n8n', kind: 'n8n', url: 'http://localhost:5678' };
    const onUpdate = jest.fn();

    render(<N8nWindow win={win} onUpdate={onUpdate} />);

    expect(screen.getByText('http://localhost:5678')).toBeInTheDocument();
    const iframe = screen.getByTitle('n8n');
    expect(iframe).toBeInTheDocument();
    expect(iframe).toHaveAttribute('src', 'http://localhost:5678');

    const changeBtn = screen.getByRole('button', { name: 'Change URL' });
    fireEvent.click(changeBtn);

    expect(onUpdate).toHaveBeenCalledWith({ url: null });
  });

  const NOTE = /If n8n says your session expired here, open it in a new tab\. A browser will not keep an n8n sign-in inside this window\./;

  test('offers "Open in a new tab" to the configured address', () => {
    const win = { id: 'w-n8n', kind: 'n8n', url: 'https://n8n.example.test' };

    render(<N8nWindow win={win} onUpdate={jest.fn()} />);

    const link = screen.getByRole('link', { name: 'Open in a new tab' });
    expect(link).toHaveAttribute('href', 'https://n8n.example.test');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByRole('button', { name: 'Change URL' })).toBeInTheDocument();
  });

  test('says why a sign-in will not hold when n8n is on another site than the page', () => {
    const win = { id: 'w-n8n', kind: 'n8n', url: 'https://n8n.example.test' };

    render(<N8nWindow win={win} onUpdate={jest.fn()} />);

    expect(screen.getByText(NOTE)).toBeInTheDocument();
    // The frame still loads the same address.
    expect(screen.getByTitle('n8n')).toHaveAttribute('src', 'https://n8n.example.test');
  });

  test('says nothing about sign-in when n8n is on the same site as the page', () => {
    // Another port on the page's own host is still the same site.
    const win = { id: 'w-n8n', kind: 'n8n', url: `${window.location.protocol}//${window.location.hostname}:5678` };

    render(<N8nWindow win={win} onUpdate={jest.fn()} />);

    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open in a new tab' })).toBeInTheDocument();
  });

  test('makes no link and no line from an address that is not a web address', () => {
    const win = { id: 'w-n8n', kind: 'n8n', url: 'javascript:alert(1)' };

    render(<N8nWindow win={win} onUpdate={jest.fn()} />);

    expect(screen.queryByRole('link', { name: 'Open in a new tab' })).not.toBeInTheDocument();
    expect(screen.queryByText(NOTE)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change URL' })).toBeInTheDocument();
  });
});
