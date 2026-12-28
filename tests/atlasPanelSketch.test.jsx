/**
 * @jest-environment jsdom
 */
/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
// The agent chat panel from the owner's sketch: Memory, Scout, Tools and Share
// behind an (i) "Agent info" card, no Knowledge switch (the board's research
// rides along by itself when it clearly fits), and older messages fading out
// as they scroll up.
import React from 'react';
import { TextDecoder, TextEncoder } from 'node:util';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';
import { ChatWindow } from '../src/components/ChatWindow.jsx';

global.TextDecoder = global.TextDecoder || TextDecoder;
global.TextEncoder = global.TextEncoder || TextEncoder;

function jsonResponse(body) {
  return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body };
}

// Memory's panel reads what the agent remembers; an empty memory is enough here.
const emptyMemory = { facts: [], links: [], identity: { core: '' }, episodes: [] };
const fetchStub = () => jest.fn(async (url) => jsonResponse(String(url).includes('/api/agent-memory') ? emptyMemory : []));

function renderChat(win, onUpdate = jest.fn()) {
  return render(<ChatWindow win={win} onUpdate={onUpdate} allWins={[]} canvasGroups={[]} currentProject={null} isActive workspaceId="ws-1" />);
}

afterEach(() => { delete global.fetch; });

describe('Agent info (i) in the chat header', () => {
  test('the header shows the (i), not Memory and Scout; the card holds all four and opens each', async () => {
    global.fetch = fetchStub();
    renderChat({ id: 'c-info', kind: 'chat', agentId: 'atlas', msgs: [] });

    expect(screen.queryByRole('button', { name: 'Memory' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Scout' })).toBeNull();
    const info = screen.getByTitle('About Atlas');

    fireEvent.click(info);
    const card = screen.getByTestId('agent-info');
    expect(card).toHaveTextContent('Atlas');
    for (const row of ['memory', 'scout', 'tools', 'share']) expect(screen.getByTestId(`agent-info-${row}`)).toBeInTheDocument();

    await act(async () => { fireEvent.click(screen.getByTestId('agent-info-memory')); });
    expect(screen.queryByTestId('agent-info')).toBeNull();
    expect(screen.getByTestId('agent-memory-panel')).toBeInTheDocument();

    // The (i) brings the card back from a panel.
    fireEvent.click(screen.getByTitle('About Atlas'));
    expect(screen.getByTestId('agent-info')).toBeInTheDocument();
  });

  test('Escape closes the card, and a click on the (i) while it is open closes it and keeps it closed', async () => {
    global.fetch = fetchStub();
    renderChat({ id: 'c-info2', kind: 'chat', agentId: 'atlas', msgs: [] });
    await act(async () => {});
    const info = screen.getByTitle('About Atlas');

    fireEvent.click(info);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('agent-info')).toBeNull();

    fireEvent.click(info);
    expect(screen.getByTestId('agent-info')).toBeInTheDocument();
    fireEvent.pointerDown(info);
    fireEvent.click(info);
    expect(screen.queryByTestId('agent-info')).toBeNull();
  });
});

describe('Knowledge is hidden magic', () => {
  test('there is no Knowledge switch, and a message asks the board for passages that clearly fit', async () => {
    const calls = [];
    global.fetch = jest.fn(async (url, init) => {
      calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
      if (url === '/api/chat') return jsonResponse({ text: 'Sure.', tools: [] });
      return jsonResponse([]);
    });
    renderChat({ id: 'c-kb', kind: 'chat', agentId: 'atlas', msgs: [] });

    expect(screen.queryByRole('button', { name: /Knowledge/ })).toBeNull();
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Where is Acme?' } });
    await act(async () => { fireEvent.click(screen.getByLabelText('Send message')); });
    await waitFor(() => expect(calls.some((c) => c.url === '/api/chat')).toBe(true));

    const kb = calls.find((c) => String(c.url).startsWith('/api/research/kb/query'));
    expect(kb.body).toEqual({ query: 'Where is Acme?', k: 6, asPrompt: true, clearOnly: true });
  });
});

describe('fade as it goes up', () => {
  test('no fade at the top; the fade grows with the scroll, up to a limit', async () => {
    global.fetch = fetchStub();
    const { container } = renderChat({ id: 'c-fade', kind: 'chat', agentId: 'atlas', msgs: [] });
    const box = container.querySelector('.hb-chat-scroll');
    expect(box.style.getPropertyValue('--hb-chat-fade')).toBe('0.0px');

    box.scrollTop = 50;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.style.getPropertyValue('--hb-chat-fade')).toBe('30.0px'));

    box.scrollTop = 5000;
    fireEvent.scroll(box);
    await waitFor(() => expect(box.style.getPropertyValue('--hb-chat-fade')).toBe('96.0px'));
  });
});
