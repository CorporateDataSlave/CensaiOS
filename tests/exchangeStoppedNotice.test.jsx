/**
 * @jest-environment jsdom
 */
// When family mail stops at its turn cap, the chat of the agent whose last
// message was held says so in one line. The person did not have to stop it.
import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { jest } from '@jest/globals';

jest.unstable_mockModule('../src/lib/chat.js', () => ({ sendMessageWithMeta: jest.fn() }));
jest.unstable_mockModule('../src/lib/api/agentActivity.js', () => ({
  getMailActivity: jest.fn(async () => []),
  getAgentWakeups: jest.fn(),
}));
jest.unstable_mockModule('../src/lib/api/censaiPlans.js', () => ({
  getOpenPlans: jest.fn(async () => []),
  markPlanTold: jest.fn(),
  stopPlanRun: jest.fn(),
}));

const { CensaiPinnedChat } = await import('../src/components/censai/CensaiPinnedChat.jsx');
const { getAgentWakeups } = await import('../src/lib/api/agentActivity.js');
const { useWorkspaceStore } = await import('../src/lib/store.js');
const { exchangeStoppedNotice, newStoppedNotices, REPLY_NOTICE_WINDOW_MS } = await import('../src/lib/chat/familyReply.js');

const stop = () => ({
  id: 'msg-7', from_agent: 'censai', from_name: 'Censai', to_agent: 'atlas', to_name: 'Atlas',
  content: 'Can you look at it once more and tell me what you think?', max_turns: 6,
  created_at: new Date().toISOString(),
});

beforeEach(() => {
  window.localStorage.removeItem('homebase.messenger.v1');
  window.localStorage.removeItem('homebase.censai.pinned.v1');
  useWorkspaceStore.setState({ workspaceId: 'ws-1' });
  getAgentWakeups.mockReset();
  // One answer for all the asked agents, each with the same stop in it.
  getAgentWakeups.mockImplementation(async (ids) => Object.fromEntries(
    ids.map((id) => [id, { unread: 0, wakeups: [], stopped: [stop()] }]),
  ));
});
afterEach(() => { useWorkspaceStore.setState({ workspaceId: null }); });

describe('the line itself', () => {
  test('says who stopped, after how many turns, what was held, and that nothing more happens', () => {
    const notice = exchangeStoppedNotice(stop());
    expect(notice.from).toBe('censai');
    expect(notice.text).toMatch(/Censai and Atlas stopped by themselves after 6 turns of family mail/);
    expect(notice.text).toMatch(/filed without waking them: "Can you look at it once more/);
    expect(notice.text).toMatch(/Nothing more happens on this until you ask/);
    expect(notice.familyReplyWakeId).toBe('stopped:msg-7');
  });

  test('an old stop is not brought up again', () => {
    const old = { ...stop(), created_at: new Date(Date.now() - REPLY_NOTICE_WINDOW_MS - 1000).toISOString() };
    expect(exchangeStoppedNotice(old)).toBeNull();
    expect(exchangeStoppedNotice(null)).toBeNull();
  });
});

describe('which lines a chat still has to show', () => {
  test('a stop is shown once: not on the next load, and not when the chat already holds it', () => {
    const seen = new Set();
    const first = newStoppedNotices({ stopped: [stop()] }, 'censai', [], seen);
    expect(first).toHaveLength(1);
    expect(newStoppedNotices({ stopped: [stop()] }, 'censai', [], seen)).toHaveLength(0);
    expect(newStoppedNotices({ stopped: [stop()] }, 'censai', first, new Set())).toHaveLength(0);
  });

  test('only the agent whose message was held says it', () => {
    const seen = new Set();
    expect(newStoppedNotices({ stopped: [stop()] }, 'atlas', [], seen)).toHaveLength(0);
    expect(newStoppedNotices({ stopped: [stop()] }, 'censai', [], seen)).toHaveLength(1);
    expect(newStoppedNotices({}, 'censai', [], seen)).toEqual([]);
  });
});

describe('in the chat', () => {
  test('the line appears by itself, once', async () => {
    render(<CensaiPinnedChat workspaceId="ws-1" />);
    fireEvent.click(screen.getByLabelText('Open chat with Censai'));
    expect(await screen.findByText(/stopped by themselves after 6 turns/)).toBeInTheDocument();
    expect(screen.getAllByText(/stopped by themselves after 6 turns/)).toHaveLength(1);
  });
});
