/**
 * @jest-environment jsdom
 */
// Censai's chat window on the board follows a plan live, like the pinned chat
// in the corner: the running plan's card with Stop, its one result line with
// "What I checked", and the "Handed to …" line. Both chats share one look at
// the plans, so the result line is posted once and shows in both.
/* eslint-disable no-unused-vars -- JSX references are not detected by the legacy lint config. */
import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';

jest.unstable_mockModule('../src/lib/api/agentActivity.js', () => ({ getMailActivity: jest.fn(), getAgentActivity: jest.fn(), getAgentWakeups: jest.fn(async () => ({})) }));
jest.unstable_mockModule('../src/lib/api/censaiPlans.js', () => ({
  getOpenPlans: jest.fn(), markPlanTold: jest.fn(), stopPlanRun: jest.fn(),
}));

const { ChatWindow } = await import('../src/components/ChatWindow.jsx');
const { ChatBubble } = await import('../src/components/chat/ChatBubble.jsx');
const { CensaiPinnedChat } = await import('../src/components/censai/CensaiPinnedChat.jsx');
const { answerMessage } = await import('../src/components/chat/landChatReply.js');
const { planResultMessage } = await import('../src/lib/censai/plans.js');
const { getMailActivity } = await import('../src/lib/api/agentActivity.js');
const { getOpenPlans, markPlanTold, stopPlanRun } = await import('../src/lib/api/censaiPlans.js');

const step = (text, state) => ({ at: '2026-11-25T10:00:00Z', text, state });
const running = {
  id: 'plan-7', goal: 'Put the date in the header', status: 'running', summary: null, updatedAt: 'a',
  jobs: [{
    n: 1, agentId: 'nexus', agent: 'Nexus', title: 'Add the date to the header.', status: 'working', seen: [],
    steps: [step('Handed to Nexus', 'done'), step('Nexus is working on it', 'now')],
    checklist: [{ n: 1, text: 'The header shows today\'s date', how: 'answer', state: 'open', line: '' }],
  }],
};
const done = {
  ...running, status: 'done', updatedAt: 'b', summary: 'Nexus put the date in the header and it checks out.',
  jobs: [{ ...running.jobs[0], status: 'done', steps: [step('All 1 checked off', 'done')], checklist: [{ ...running.jobs[0].checklist[0], state: 'ticked', line: 'The header shows the date.' }] }],
};

function jsonResponse(body) {
  return { ok: true, status: 200, headers: { get: (n) => (n.toLowerCase() === 'content-type' ? 'application/json' : null) }, json: async () => body };
}

// A board chat window that keeps its own messages, the way the canvas does.
const shared = {};
function BoardChat({ agentId = 'censai', winId = 'w-censai' }) {
  const [win, setWin] = React.useState({ id: winId, kind: 'chat', agentId, msgs: [] });
  shared[winId] = win.msgs;
  const onUpdate = React.useCallback((patch) => setWin((w) => ({ ...w, ...patch })), []);
  return <div data-testid={`board-${winId}`}><ChatWindow win={win} onUpdate={onUpdate} allWins={[]} canvasGroups={[]} currentProject={null} isActive workspaceId="ws-1" /></div>;
}

beforeEach(() => {
  window.localStorage.clear();
  for (const mock of [getMailActivity, getOpenPlans, markPlanTold, stopPlanRun]) mock.mockReset();
  getMailActivity.mockResolvedValue([]);
  getOpenPlans.mockResolvedValue([]);
  global.fetch = jest.fn(async () => jsonResponse([]));
});
afterEach(() => { delete global.fetch; });

describe('Censai\'s chat window on the board', () => {
  test('shows the running plan live with its Stop button, and Stop stops it', async () => {
    getOpenPlans.mockResolvedValue([running]);
    stopPlanRun.mockResolvedValue({ ...running, status: 'stopped' });
    markPlanTold.mockResolvedValue({ first: false });
    render(<BoardChat />);
    const card = await screen.findByTestId('censai-plan');
    expect(within(card).getByText('Put the date in the header')).toBeInTheDocument();
    expect(within(card).getByText('Nexus is working on it')).toBeInTheDocument();
    // The empty "say hi" screen gives way to the card.
    expect(screen.queryByTestId('chat-empty-state')).not.toBeInTheDocument();
    getOpenPlans.mockResolvedValue([]);
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: 'Stop the plan: Put the date in the header' })); });
    expect(stopPlanRun).toHaveBeenCalledWith({ workspaceId: 'ws-1', id: 'plan-7' });
    await waitFor(() => expect(screen.queryByTestId('censai-plan')).not.toBeInTheDocument());
  });

  test('a stop that fails says so in words', async () => {
    getOpenPlans.mockResolvedValue([running]);
    stopPlanRun.mockRejectedValue(new Error('the server did not answer'));
    render(<BoardChat />);
    const card = await screen.findByTestId('censai-plan');
    await act(async () => { fireEvent.click(within(card).getByRole('button', { name: /Stop the plan/ })); });
    expect(await screen.findByText('Stop did not go through: the server did not answer')).toBeInTheDocument();
  });

  test('a look at the plans that fails says so in words instead of the cards just vanishing', async () => {
    getOpenPlans.mockRejectedValue(new Error('Could not reach your plans.'));
    render(<BoardChat />);
    expect(await screen.findByText(/Could not check on your plans just now \(Could not reach your plans\.\)/)).toBeInTheDocument();
  });

  test('another agent\'s chat window shows no plans and never looks for them', async () => {
    getOpenPlans.mockResolvedValue([running]);
    render(<BoardChat agentId="atlas" winId="w-atlas" />);
    await screen.findByTestId('chat-empty-state');
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(screen.queryByTestId('censai-plan')).not.toBeInTheDocument();
    expect(getOpenPlans).not.toHaveBeenCalled();
  });
});

describe('the pinned chat and a board window open together', () => {
  test('one look serves both, and the result line is posted once and lands in both', async () => {
    getOpenPlans.mockResolvedValue([running]);
    render(<><CensaiPinnedChat workspaceId="ws-1" /><BoardChat /></>);
    fireEvent.click(screen.getByLabelText('Open chat with Censai'));
    const pinned = screen.getByTestId('censai-pinned-chat');
    const board = screen.getByTestId('board-w-censai');
    await within(board).findByTestId('censai-plan');
    expect(await within(pinned).findByTestId('censai-plan')).toBeInTheDocument();
    expect(getOpenPlans).toHaveBeenCalledTimes(1);

    // The plan finishes: the next look sees it done.
    getOpenPlans.mockResolvedValue([done]);
    markPlanTold.mockResolvedValue({ first: true, plan: done });
    // Stop with a failed stop call still looks again, which is the next look here.
    stopPlanRun.mockRejectedValue(new Error('already finished'));
    await act(async () => { fireEvent.click(within(board).getByRole('button', { name: /Stop the plan/ })); });

    expect(await within(board).findByText(done.summary)).toBeInTheDocument();
    expect(await within(pinned).findByText(done.summary)).toBeInTheDocument();
    expect(within(board).getByText('What I checked')).toBeInTheDocument();
    expect(within(pinned).getByText('What I checked')).toBeInTheDocument();
    expect(markPlanTold).toHaveBeenCalledTimes(1);
    expect(within(board).queryByTestId('censai-plan')).not.toBeInTheDocument();
    expect(within(pinned).queryByTestId('censai-plan')).not.toBeInTheDocument();
    // Two looks in all (the first and the one after Stop), not one per chat.
    expect(getOpenPlans).toHaveBeenCalledTimes(2);
    // The plan is this person's own: the line is kept in this browser, not
    // written into the board window's chat that teammates on the board share.
    expect(shared['w-censai']).toEqual([]);
    const kept = JSON.parse(window.localStorage.getItem('homebase.censai.boardPlanLines.v1'));
    expect(kept['w-censai:'][0]).toMatchObject({ from: 'censai', text: done.summary });
  });
});

describe('a message in the board chat', () => {
  test('a plan\'s result line folds out to what Censai checked', () => {
    const message = { ...planResultMessage(done), at: '2026-11-25T10:05:00Z' };
    render(<ChatBubble message={message} index={0} agent={{ id: 'censai', name: 'Censai' }} />);
    expect(screen.getByText(done.summary)).toBeInTheDocument();
    expect(screen.getByText('What I checked')).toBeInTheDocument();
    expect(screen.getByText('The header shows the date.')).toBeInTheDocument();
  });

  test('a reply where Censai passed work on says who has it', () => {
    const reply = { text: 'Nexus and Echo are on it.', tools: [
      { tool: 'message_to', ok: true, summary: { target: 'nexus' } },
      { tool: 'message_to', ok: true, summary: { target: 'echo' } },
      { tool: 'message_to', ok: false, summary: { target: 'atlas' } },
    ] };
    const message = answerMessage('censai', reply);
    expect(message.handoffs).toEqual([{ agentId: 'nexus', name: 'Nexus' }, { agentId: 'echo', name: 'Echo' }]);
    render(<ChatBubble message={message} index={0} agent={{ id: 'censai', name: 'Censai' }} />);
    expect(screen.getByTestId('chat-handoffs')).toHaveTextContent('Handed to Nexus and Echo');
    expect(answerMessage('atlas', { text: 'Hi', tools: [] }).handoffs).toBeUndefined();
  });
});

describe('the shared watch', () => {
  test('a result line won while the last chat was closing waits for the next chat', async () => {
    const { planWatchFor } = await import('../src/components/censai/planWatch.js');
    let answer;
    getOpenPlans.mockResolvedValue([done]);
    markPlanTold.mockReturnValue(new Promise((resolve) => { answer = resolve; }));
    const watch = planWatchFor('ws-wait');
    const first = jest.fn();
    const leave = watch.join({ onResult: first });
    await waitFor(() => expect(markPlanTold).toHaveBeenCalledTimes(1));
    leave();
    await act(async () => { answer({ first: true, plan: done }); await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(first).not.toHaveBeenCalled();
    const next = jest.fn();
    getOpenPlans.mockResolvedValue([]);
    const leaveNext = watch.join({ onResult: next });
    expect(next).toHaveBeenCalledWith(done);
    leaveNext();
  });
});
