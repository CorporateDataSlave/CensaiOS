// The send tools hand the wake they run in, and needs_reply / work_request,
// to the mail layer, and tell the agent plainly when a reply did not wake.
import { jest } from '@jest/globals';

const sendAgentMessage = jest.fn();
const getMessageThreadRoot = jest.fn();

jest.unstable_mockModule('../server/memory.js', () => ({
  storeMemory: jest.fn(),
  writeJournal: jest.fn(),
  addTriple: jest.fn(),
  addNugget: jest.fn(),
  addAssociation: jest.fn(),
  updateConsciousness: jest.fn(),
  sendAgentMessage,
  recallMemories: jest.fn(),
  readJournals: jest.fn(),
  queryGraph: jest.fn(),
  getAgentMessages: jest.fn().mockResolvedValue([]),
  markMessageRead: jest.fn(),
  getAssociations: jest.fn(),
}));
jest.unstable_mockModule('../server/agent-wakeups/store.js', () => ({
  getMessageThreadRoot,
}));

const { handleMemoryTool } = await import('../server/tools/handlers/memory.js');

const wakeCtx = { workspaceId: 'workspace-1', userId: 7, agentWakeId: 'wake-1', sourceMessageId: 'msg-1' };

beforeEach(() => jest.clearAllMocks());

test('message_to inside a wake passes the wake id and no ask by default', async () => {
  sendAgentMessage.mockResolvedValue({ id: 'm2', woke: false, wakeSuppressed: 'reply_no_ask', threadKey: 'm2', wakeCount: 0 });

  const result = await handleMemoryTool('genesis', 'message_to', { agent: 'censai', content: 'Status: all done here.' }, wakeCtx);

  expect(sendAgentMessage).toHaveBeenCalledWith('genesis', 'censai', 'Status: all done here.', expect.objectContaining({
    agentWakeId: 'wake-1', needsReply: undefined, messageType: 'agent-to-agent',
  }));
  expect(result).toContain('will NOT be woken');
  expect(result).toContain('needs_reply: true');
});

test('reply_to passes needs_reply and work_request through', async () => {
  getMessageThreadRoot.mockResolvedValue('thread-1');
  sendAgentMessage.mockResolvedValue({ id: 'm3', woke: true, wakeSuppressed: null, threadKey: 'thread-1', wakeCount: 1 });

  await handleMemoryTool('genesis', 'reply_to', {
    thread_id: 'thread-1', agent: 'censai', content: 'Please review the layout.', needs_reply: true, message_type: 'work_request',
  }, wakeCtx);

  expect(sendAgentMessage).toHaveBeenCalledWith('genesis', 'censai', 'Please review the layout.', expect.objectContaining({
    agentWakeId: 'wake-1', needsReply: true, messageType: 'work_request', threadId: 'thread-1',
  }));
});

test('outside a wake there is no wake id and an unknown message_type stays a normal message', async () => {
  sendAgentMessage.mockResolvedValue({ id: 'm4', woke: true, wakeSuppressed: null, threadKey: 'm4', wakeCount: 0 });

  await handleMemoryTool('genesis', 'message_to', { agent: 'censai', content: 'Hello there, a new idea.', message_type: 'broadcast' },
    { workspaceId: 'workspace-1', userId: 7 });

  expect(sendAgentMessage).toHaveBeenCalledWith('genesis', 'censai', 'Hello there, a new idea.', expect.objectContaining({
    agentWakeId: null, needsReply: undefined, messageType: 'agent-to-agent',
  }));
});
