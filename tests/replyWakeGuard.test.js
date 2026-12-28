// A reply an agent sends back to the agent whose message woke it is always
// delivered, but it only wakes that agent when it asks for something
// (needs_reply, or a work request). Two agents that each answer with a full
// status used to wake each other until a person stopped them.
import { jest } from '@jest/globals';

const WORKSPACE = 'workspace-1';
const scope = { workspaceId: WORKSPACE, userId: 7 };

// wake id -> { agent_id, sender_id } for the wakes "running" in this test.
const wakes = new Map();
let nextId = 0;

const mockPool = {
  query: jest.fn(async (sql, params = []) => {
    if (sql.includes('idempotency_key = $1')) return { rows: [] };
    if (sql.includes('INSERT INTO agent_messages')) return { rows: [{ id: `msg-${++nextId}` }] };
    if (sql.includes('INSERT INTO agent_wakeups')) {
      const [messageId, agentId, senderId] = params;
      const id = `wake-${++nextId}`;
      wakes.set(id, { agent_id: agentId, sender_id: senderId, message_id: messageId });
      return { rows: [{ id }] };
    }
    if (sql.includes('SELECT aw.sender_id')) {
      const [wakeId, agentId, workspaceId] = params;
      const wake = wakes.get(wakeId);
      if (!wake || wake.agent_id !== agentId || workspaceId !== WORKSPACE) return { rows: [] };
      return { rows: [{ sender_id: wake.sender_id }] };
    }
    if (sql.includes('AS message_count')) {
      return { rows: [{ message_count: 2, wake_count: 1, recent_sender_count: 0 }] };
    }
    if (sql.includes('SET wake_held')) return { rows: [] };
    if (sql.includes('AS count')) return { rows: [{ count: 0 }] };
    throw new Error(`unexpected query: ${sql.slice(0, 60)}`);
  }),
  connect: jest.fn(),
  on: jest.fn(),
  end: jest.fn(),
  ended: false,
};

jest.unstable_mockModule('../server/db.js', () => ({
  default: mockPool,
  createDbPool: () => mockPool,
}));

const { sendAgentMessage } = await import('../server/memory/core/messaging.js');
const { asksForReply, decideThreadWake, WAKE_SUPPRESSED_DESCRIPTIONS } = await import('../server/agent-wakeups/threadGuards.js');
const { memoryTools } = await import('../server/tools/definitions/memory.js');
const { buildWakePrompt } = await import('../server/agent-wakeups/prompt.js');

const STATUS = 'Status: the import step is finished, the report is written, and the board shows the new numbers. Everything on my side is complete.';

function wakeupsEnqueued() {
  return mockPool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO agent_wakeups')).length;
}

function messagesStored() {
  return mockPool.query.mock.calls.filter(([sql]) => sql.includes('INSERT INTO agent_messages')).length;
}

// Alma's message woke Bruno: Bruno is now running inside that wake.
async function brunoWokenByAlma() {
  const first = await sendAgentMessage('alma', 'bruno', 'Please send me the import status when you have it.', {
    ...scope, messageType: 'agent-to-agent', verbose: true,
  });
  expect(first.woke).toBe(true);
  const [wakeId] = [...wakes.keys()];
  mockPool.query.mockClear();
  return { wakeId, threadKey: first.threadKey };
}

beforeEach(() => {
  wakes.clear();
  nextId = 0;
  mockPool.query.mockClear();
});

describe('a reply to the agent who woke you', () => {
  test('is stored but does not wake the sender when it asks for nothing', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();

    const reply = await sendAgentMessage('bruno', 'alma', STATUS, {
      ...scope, messageType: 'agent-to-agent', threadId: threadKey, agentWakeId: wakeId, verbose: true,
    });

    expect(messagesStored()).toBe(1);
    expect(reply.id).toBeTruthy();
    expect(reply.woke).toBe(false);
    expect(reply.wakeSuppressed).toBe('reply_no_ask');
    expect(wakeupsEnqueued()).toBe(0);
  });

  test('is still a reply when sent with a fresh message instead of in the thread', async () => {
    const { wakeId } = await brunoWokenByAlma();

    const reply = await sendAgentMessage('bruno', 'alma', STATUS, {
      ...scope, messageType: 'agent-to-agent', agentWakeId: wakeId, verbose: true,
    });

    expect(reply.wakeSuppressed).toBe('reply_no_ask');
    expect(wakeupsEnqueued()).toBe(0);
  });

  test('wakes the sender when it sets needs_reply', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();

    const reply = await sendAgentMessage('bruno', 'alma', 'The import needs your sign-off on the column names before I can finish.', {
      ...scope, messageType: 'agent-to-agent', threadId: threadKey, agentWakeId: wakeId, needsReply: true, verbose: true,
    });

    expect(reply.woke).toBe(true);
    expect(reply.wakeSuppressed).toBeNull();
    expect(wakeupsEnqueued()).toBe(1);
  });

  test('wakes the sender when it is a work request', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();

    const reply = await sendAgentMessage('bruno', 'alma', 'Please check the three rows I flagged in the import and fix the dates.', {
      ...scope, messageType: 'work_request', threadId: threadKey, agentWakeId: wakeId, verbose: true,
    });

    expect(reply.woke).toBe(true);
    expect(wakeupsEnqueued()).toBe(1);
  });

  test('a question mark alone does not count as asking', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();

    const reply = await sendAgentMessage('bruno', 'alma', `${STATUS} Anything else you need from me?`, {
      ...scope, messageType: 'agent-to-agent', threadId: threadKey, agentWakeId: wakeId, verbose: true,
    });

    expect(reply.wakeSuppressed).toBe('reply_no_ask');
    expect(wakeupsEnqueued()).toBe(0);
  });

  test('two agents trading status replies stop after one wake', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();
    // Bruno answers Alma with a full status from inside the wake...
    await sendAgentMessage('bruno', 'alma', STATUS, {
      ...scope, messageType: 'agent-to-agent', threadId: threadKey, agentWakeId: wakeId, verbose: true,
    });
    // ...nobody is woken, so Alma never runs to answer back. The loop the
    // owner saw needed every one of these replies to wake the other side.
    expect(wakeupsEnqueued()).toBe(0);
    expect(wakes.size).toBe(1);
  });
});

describe('messages that are not replies behave as before', () => {
  test('a fresh message outside any wake still wakes the recipient', async () => {
    const send = await sendAgentMessage('alma', 'bruno', STATUS, {
      ...scope, messageType: 'agent-to-agent', verbose: true,
    });
    expect(send.woke).toBe(true);
    expect(wakeupsEnqueued()).toBe(1);
  });

  test('a message sent during a wake to someone other than the waker still wakes them', async () => {
    const { wakeId } = await brunoWokenByAlma();

    const send = await sendAgentMessage('bruno', 'carla', STATUS, {
      ...scope, messageType: 'agent-to-agent', agentWakeId: wakeId, verbose: true,
    });

    expect(send.woke).toBe(true);
    expect(wakeupsEnqueued()).toBe(1);
  });

  test('a wake id that belongs to another agent does not make it a reply', async () => {
    const { wakeId } = await brunoWokenByAlma();

    const send = await sendAgentMessage('carla', 'alma', STATUS, {
      ...scope, messageType: 'agent-to-agent', agentWakeId: wakeId, verbose: true,
    });

    expect(send.woke).toBe(true);
  });

  test('a failed wake lookup lets the message wake as before', async () => {
    const { wakeId, threadKey } = await brunoWokenByAlma();
    mockPool.query.mockImplementationOnce(async () => ({ rows: [] })) // idempotency
      .mockImplementationOnce(async () => { throw Object.assign(new Error('db down'), { code: 'ECONNRESET' }); }) // wake lookup
      .mockImplementationOnce(async () => ({ rows: [{ id: 'msg-x' }] })) // insert
      .mockImplementationOnce(async () => ({ rows: [{ message_count: 2, wake_count: 1, recent_sender_count: 0 }] }));

    const send = await sendAgentMessage('bruno', 'alma', STATUS, {
      ...scope, messageType: 'agent-to-agent', threadId: threadKey, agentWakeId: wakeId, verbose: true,
    });

    expect(send.woke).toBe(true);
  });
});

describe('the decision itself', () => {
  test('reply_no_ask only applies to replies that ask for nothing', () => {
    expect(decideThreadWake({ content: STATUS, replyToWaker: true }, {})).toEqual({ wake: false, reason: 'reply_no_ask' });
    expect(decideThreadWake({ content: STATUS, replyToWaker: true, needsReply: true }, {})).toEqual({ wake: true, reason: null });
    expect(decideThreadWake({ content: STATUS, replyToWaker: true, messageType: 'work_request' }, {})).toEqual({ wake: true, reason: null });
    expect(decideThreadWake({ content: STATUS }, {})).toEqual({ wake: true, reason: null });
  });

  test('asking does not get past the thread cap', () => {
    expect(decideThreadWake({ content: STATUS, replyToWaker: true, needsReply: true }, { wakeCount: 8, hasThread: true }))
      .toEqual({ wake: false, reason: 'thread_cap' });
  });

  test('asksForReply ignores the wording', () => {
    expect(asksForReply({ content: 'Can you check this?' })).toBe(false);
    expect(asksForReply({ needsReply: true })).toBe(true);
    expect(asksForReply({ messageType: 'work_request' })).toBe(true);
  });

  test('the suppressed reason has a plain description that names needs_reply', () => {
    expect(WAKE_SUPPRESSED_DESCRIPTIONS.reply_no_ask).toMatch(/needs_reply/);
  });
});

describe('agents are told', () => {
  test.each(['message_to', 'reply_to'])('%s offers needs_reply and explains the rule', (name) => {
    const tool = memoryTools.find((t) => t.function.name === name).function;
    expect(tool.parameters.properties.needs_reply.type).toBe('boolean');
    expect(tool.parameters.properties.message_type.enum).toEqual(['agent-to-agent', 'work_request']);
    expect(tool.parameters.required).not.toContain('needs_reply');
    expect(tool.description).toMatch(/will NOT wake them unless you set needs_reply/);
  });

  test('the wake prompt names the agent who woke you and the rule', () => {
    const prompt = buildWakePrompt({
      sender_name: 'Alma', sender_id: 'alma', message_id: 'msg-1', message_type: 'agent-to-agent', content: 'hello',
    });
    expect(prompt).toContain('back to Alma is a reply');
    expect(prompt).toContain('needs_reply: true');
  });
});
