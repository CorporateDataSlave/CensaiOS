/**
 * @jest-environment jsdom
 */
// The page asks for agent wake-ups once per round, for all agents at once,
// however many threads, chats and agent windows are watching.
import React from 'react';
import { act, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';

jest.unstable_mockModule('../src/lib/api/agentActivity.js', () => ({
  getMailActivity: jest.fn(async () => []),
  getAgentActivity: jest.fn(),
  getAgentWakeups: jest.fn(),
}));

const { getAgentWakeups } = await import('../src/lib/api/agentActivity.js');
const { useFamilyReplyThreads } = await import('../src/app/toolbar/useFamilyReplyThreads.js');
const { useIncomingFamilyReply } = await import('../src/components/chat/useIncomingFamilyReply.js');
const { useAgentActivity } = await import('../src/components/agent/useAgentActivity.js');
const { WAKEUP_ROUND_MS, watchAgentWakeups } = await import('../src/lib/agentWakeupRounds.js');
const { useWorkspaceStore } = await import('../src/lib/store.js');

const AGENTS = Array.from({ length: 20 }, (_, i) => `agent-${i + 1}`);
let server; // what the server would answer per agent

const reply = (id, agentId, text) => ({
  id, agent_id: agentId, status: 'completed', message_type: 'agent_report',
  sender_name: 'Nexus', content: text, response: `Noted: ${text}`, updated_at: new Date().toISOString(),
});
const stop = (agentId) => ({
  id: `held-${agentId}`, from_agent: agentId, from_name: agentId, to_agent: 'agent-2', to_name: 'Agent Two',
  content: 'One more look?', max_turns: 6, created_at: new Date().toISOString(),
});

// The toolbar's threads, one open chat and one open agent window, all on one page.
function Page({ threadReplies, chatReplies, chatAgent = 'agent-3', windowAgent = 'agent-3' }) {
  const [threads, setThreads] = React.useState({});
  const [messages, setMessages] = React.useState([]);
  useFamilyReplyThreads({
    agentIds: AGENTS,
    workspaceId: 'ws-1',
    threads,
    onReply: (agentId, notice) => {
      threadReplies.push([agentId, notice.text]);
      setThreads((current) => ({ ...current, [agentId]: [...(current[agentId] || []), notice] }));
    },
  });
  useIncomingFamilyReply({
    agentId: chatAgent,
    workspaceId: 'ws-1',
    messages,
    onReply: (agentId, notice) => {
      chatReplies.push([agentId, notice.text]);
      setMessages((current) => [...current, notice]);
    },
  });
  const activity = useAgentActivity(windowAgent);
  return <div data-testid="status">{activity.status}:{activity.unread}</div>;
}

async function pass(ms) {
  await act(async () => { await jest.advanceTimersByTimeAsync(ms); });
}

function setVisibility(state) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  jest.useFakeTimers();
  useWorkspaceStore.setState({ workspaceId: 'ws-1' });
  server = {};
  getAgentWakeups.mockReset();
  getAgentWakeups.mockImplementation(async (ids) => Object.fromEntries(
    ids.map((id) => [id, server[id] || { wakeups: [], unread: 0, stopped: [] }]),
  ));
});

afterEach(() => {
  setVisibility('visible');
  jest.useRealTimers();
  useWorkspaceStore.setState({ workspaceId: null });
});

test('20 agents, an open chat and an open agent window: one request per round', async () => {
  render(<Page threadReplies={[]} chatReplies={[]} />);
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);
  expect(getAgentWakeups.mock.calls[0][0].slice().sort()).toEqual(AGENTS.slice().sort());
  expect(getAgentWakeups.mock.calls[0][1]).toEqual({ workspaceId: 'ws-1' });

  await pass(WAKEUP_ROUND_MS);
  expect(getAgentWakeups).toHaveBeenCalledTimes(2);
  await pass(WAKEUP_ROUND_MS * 10);
  expect(getAgentWakeups).toHaveBeenCalledTimes(12);
});

test('a reply lands in the right thread and the open chat within one round, once', async () => {
  const threadReplies = [];
  const chatReplies = [];
  render(<Page threadReplies={threadReplies} chatReplies={chatReplies} />);
  await pass(0);
  expect(threadReplies).toEqual([]);

  server['agent-7'] = { wakeups: [reply('w-7', 'agent-7', 'the index is ready')], unread: 0, stopped: [] };
  server['agent-3'] = { wakeups: [reply('w-3', 'agent-3', 'the plan is fixed')], unread: 2, stopped: [] };
  await pass(WAKEUP_ROUND_MS);

  expect(threadReplies).toHaveLength(2);
  expect(threadReplies).toEqual(expect.arrayContaining([
    ['agent-7', expect.stringContaining('the index is ready')],
    ['agent-3', expect.stringContaining('the plan is fixed')],
  ]));
  // The open chat is agent-3's: it gets its own reply and not agent-7's.
  expect(chatReplies).toEqual([['agent-3', expect.stringContaining('the plan is fixed')]]);
  // The agent window reads the same answer.
  expect(screen.getByTestId('status')).toHaveTextContent('notified:2');

  await pass(WAKEUP_ROUND_MS * 3);
  expect(threadReplies).toHaveLength(2);
  expect(chatReplies).toHaveLength(1);
});

test('the turn-cap notice shows once, in the thread of the agent whose mail was held', async () => {
  const threadReplies = [];
  const chatReplies = [];
  server['agent-5'] = { wakeups: [], unread: 0, stopped: [stop('agent-5')] };
  render(<Page threadReplies={threadReplies} chatReplies={chatReplies} />);
  await pass(0);
  await pass(WAKEUP_ROUND_MS * 3);
  expect(threadReplies).toEqual([['agent-5', expect.stringMatching(/stopped by themselves after 6 turns/)]]);
  expect(chatReplies).toEqual([]);
});

test('a hidden page asks nothing, and asks at once when it is shown again', async () => {
  render(<Page threadReplies={[]} chatReplies={[]} />);
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);

  setVisibility('hidden');
  await pass(WAKEUP_ROUND_MS * 5);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);

  setVisibility('visible');
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(2);
});

test('a failed round is tried again on the next one, and nothing is asked after the page closes', async () => {
  const threadReplies = [];
  getAgentWakeups.mockRejectedValueOnce(new Error('offline'));
  const view = render(<Page threadReplies={threadReplies} chatReplies={[]} />);
  await pass(0);
  server['agent-1'] = { wakeups: [reply('w-1', 'agent-1', 'back again')], unread: 0, stopped: [] };
  await pass(WAKEUP_ROUND_MS);
  expect(threadReplies).toEqual([['agent-1', expect.stringContaining('back again')]]);

  const asked = getAgentWakeups.mock.calls.length;
  view.unmount();
  await pass(WAKEUP_ROUND_MS * 5);
  expect(getAgentWakeups).toHaveBeenCalledTimes(asked);
});

test('someone who starts watching just after a round reuses its answer', async () => {
  const first = jest.fn();
  const late = jest.fn();
  const stopFirst = watchAgentWakeups({ workspaceId: 'ws-2', agentIds: ['atlas', 'nexus'], onData: first });
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledTimes(2);

  const stopLate = watchAgentWakeups({ workspaceId: 'ws-2', agentIds: ['nexus'], onData: late });
  await pass(0);
  expect(late).toHaveBeenCalledWith('nexus', { wakeups: [], unread: 0, stopped: [] });
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);

  // An agent the round did not cover is asked for straight away, with the others.
  const other = jest.fn();
  const stopOther = watchAgentWakeups({ workspaceId: 'ws-2', agentIds: ['echo'], onData: other });
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(2);
  expect(getAgentWakeups.mock.calls[1][0].slice().sort()).toEqual(['atlas', 'echo', 'nexus']);
  expect(other).toHaveBeenCalledWith('echo', expect.any(Object));

  stopFirst();
  stopLate();
  stopOther();
});

test('a watcher mounted while hidden waits until the page is visible', async () => {
  setVisibility('hidden');
  const onData = jest.fn();
  const unwatch = watchAgentWakeups({ workspaceId: 'ws-hidden', agentIds: ['atlas'], onData });
  await pass(WAKEUP_ROUND_MS * 2);
  expect(getAgentWakeups).not.toHaveBeenCalled();

  setVisibility('visible');
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);
  expect(onData).toHaveBeenCalledWith('atlas', expect.any(Object));
  unwatch();
});

test('watchers for covered agents and timer ticks do not repeat a pending request', async () => {
  let resolve;
  getAgentWakeups.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const first = jest.fn();
  const late = jest.fn();
  const unwatchFirst = watchAgentWakeups({ workspaceId: 'ws-busy', agentIds: ['atlas'], onData: first });
  await pass(0);
  const unwatchLate = watchAgentWakeups({ workspaceId: 'ws-busy', agentIds: ['atlas'], onData: late });
  await pass(WAKEUP_ROUND_MS * 2);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);

  await act(async () => { resolve({ atlas: { wakeups: [], unread: 0, stopped: [] } }); });
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);
  expect(first).toHaveBeenCalledTimes(1);
  expect(late).toHaveBeenCalledTimes(1);
  unwatchFirst();
  unwatchLate();
});

test('a new agent waits for the pending round and is not fetched while hidden', async () => {
  let resolve;
  getAgentWakeups.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const unwatchFirst = watchAgentWakeups({ workspaceId: 'ws-followup', agentIds: ['atlas'], onData: jest.fn() });
  await pass(0);
  const late = jest.fn();
  const unwatchLate = watchAgentWakeups({ workspaceId: 'ws-followup', agentIds: ['nexus'], onData: late });
  await pass(0);
  setVisibility('hidden');
  await act(async () => { resolve({ atlas: { wakeups: [], unread: 0, stopped: [] } }); });
  await pass(WAKEUP_ROUND_MS);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);

  setVisibility('visible');
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(2);
  expect(getAgentWakeups.mock.calls[1][0].slice().sort()).toEqual(['atlas', 'nexus']);
  expect(late).toHaveBeenCalledWith('nexus', expect.any(Object));
  unwatchFirst();
  unwatchLate();
});

test('a new agent still watched after a pending round is fetched immediately', async () => {
  let resolve;
  getAgentWakeups.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const unwatchFirst = watchAgentWakeups({ workspaceId: 'ws-new', agentIds: ['atlas'], onData: jest.fn() });
  await pass(0);
  const late = jest.fn();
  const unwatchLate = watchAgentWakeups({ workspaceId: 'ws-new', agentIds: ['nexus'], onData: late });
  await pass(0);
  await act(async () => { resolve({ atlas: { wakeups: [], unread: 0, stopped: [] } }); });
  expect(getAgentWakeups).toHaveBeenCalledTimes(2);
  expect(getAgentWakeups.mock.calls[1][0].slice().sort()).toEqual(['atlas', 'nexus']);
  expect(late).toHaveBeenCalledWith('nexus', expect.any(Object));
  unwatchFirst();
  unwatchLate();
});

test('an agent no longer watched does not trigger a follow-up', async () => {
  let resolve;
  getAgentWakeups.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  const unwatchFirst = watchAgentWakeups({ workspaceId: 'ws-left', agentIds: ['atlas'], onData: jest.fn() });
  await pass(0);
  const unwatchLate = watchAgentWakeups({ workspaceId: 'ws-left', agentIds: ['nexus'], onData: jest.fn() });
  await pass(0);
  unwatchLate();
  await act(async () => { resolve({ atlas: { wakeups: [], unread: 0, stopped: [] } }); });
  await pass(0);
  expect(getAgentWakeups).toHaveBeenCalledTimes(1);
  unwatchFirst();
});
