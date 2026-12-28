// Family mail ends by itself. Atlas and Genesis once answered each other 33
// times in 21 minutes across 11 threads until the owner stopped them: the
// turn cap was per thread, and each wake's answer was mailed back and woke
// the other side again. These tests run sendAgentMessage against a small
// in-memory copy of the two tables and play the wakes by hand.
import { jest } from '@jest/globals';

const WORKSPACE = 'workspace-1';
const scope = { workspaceId: WORKSPACE, userId: 7 };

let messages = [];
let wakeups = [];
let notes = [];
let nextId = 0;

const byId = (id) => messages.find((m) => m.id === id);

const mockPool = {
  query: jest.fn(async (sql, params = []) => {
    if (sql.includes('idempotency_key = $1')) return { rows: [] };
    if (sql.includes('INSERT INTO agent_messages')) {
      const id = `msg-${++nextId}`;
      messages.push({
        id, from: params[0], to: params[1], content: params[2], thread: params[4], type: params[6],
        needsReply: params[13], root: params[14], turn: params[15],
      });
      return { rows: [{ id }] };
    }
    if (sql.includes('INSERT INTO agent_wakeups')) {
      const id = `wake-${++nextId}`;
      wakeups.push({ id, messageId: params[0], agentId: params[1], senderId: params[2] });
      return { rows: [{ id }] };
    }
    if (sql.includes('SELECT aw.sender_id')) {
      const wake = wakeups.find((w) => w.id === params[0] && w.agentId === params[1]);
      if (!wake) return { rows: [] };
      const m = byId(wake.messageId);
      return { rows: [{ sender_id: wake.senderId, message_id: m.id, message_type: m.type, needs_reply: m.needsReply, exchange_root: m.root, exchange_turn: m.turn }] };
    }
    if (sql.includes('aw.message_id = am.id') && sql.includes('am.exchange_turn = $2')) {
      const [root, turn, from, to, , except] = params;
      const hit = messages.some((m) => m.root === root && m.turn === turn && m.from === from && m.to === to
        && m.id !== except && wakeups.some((w) => w.messageId === m.id));
      return { rows: hit ? [{}] : [] };
    }
    if (sql.includes('UPDATE agent_messages SET wake_held')) {
      byId(params[0]).held = params[1];
      return { rows: [] };
    }
    if (sql.includes("wake_held = 'exchange_cap'") && sql.includes('id <> $3')) {
      const [root, , except] = params;
      const hit = messages.some((m) => m.root === root && m.held === 'exchange_cap' && m.id !== except);
      return { rows: hit ? [{}] : [] };
    }
    if (sql.includes('INSERT INTO conversations')) {
      notes.push({ agentId: params[0], role: params[1], content: params[2] });
      return { rows: [] };
    }
    if (sql.includes('AS message_count')) {
      const key = params[0];
      const inThread = messages.filter((m) => m.thread === key || m.id === key);
      return { rows: [{ message_count: inThread.length, wake_count: wakeups.filter((w) => inThread.some((m) => m.id === w.messageId)).length, recent_sender_count: 0 }] };
    }
    if (sql.includes('AS count')) return { rows: [{ count: 0 }] };
    throw new Error(`unexpected query: ${sql.slice(0, 70)}`);
  }),
  connect: jest.fn(), on: jest.fn(), end: jest.fn(), ended: false,
};

jest.unstable_mockModule('../server/db.js', () => ({ default: mockPool, createDbPool: () => mockPool }));

const { sendAgentMessage } = await import('../server/memory/core/messaging.js');
const {
  decideThreadWake, wantsAnswer, MAX_EXCHANGE_WAKES, MAX_THREAD_WAKES, WAKE_SUPPRESSED_DESCRIPTIONS,
} = await import('../server/agent-wakeups/threadGuards.js');
const { buildWakePrompt } = await import('../server/agent-wakeups/prompt.js');
const { handleMemoryTool } = await import('../server/tools/handlers/memory.js');

const LONG = (n) => `Here is a full status with real content, number ${n}: the import ran, two files changed, and the check passed on my side.`;
const send = (from, to, content, opts = {}) => sendAgentMessage(from, to, content, { ...scope, messageType: 'agent-to-agent', verbose: true, ...opts });
const wakeFor = (messageId) => wakeups.find((w) => w.messageId === messageId);
/** The answer a wake ends with, as execution.js sends it. */
const answer = (wake, content) => send(wake.agentId, wake.senderId, content, { messageType: 'agent_report', agentWakeId: wake.id, threadId: byId(wake.messageId).thread || wake.messageId });

beforeEach(() => { messages = []; wakeups = []; notes = []; nextId = 0; mockPool.query.mockClear(); });

describe('a message says whether it wants an answer', () => {
  test('a message wants one unless it says no; a reply to the agent who woke you does not unless it says yes', () => {
    expect(wantsAnswer({ messageType: 'agent-to-agent' })).toBe(true);
    expect(wantsAnswer({ messageType: 'agent-to-agent', needsReply: false })).toBe(false);
    expect(wantsAnswer({ messageType: 'agent-to-agent', replyToWaker: true })).toBe(false);
    expect(wantsAnswer({ messageType: 'agent-to-agent', replyToWaker: true, needsReply: true })).toBe(true);
    expect(wantsAnswer({ messageType: 'work_request', needsReply: false, replyToWaker: true })).toBe(true);
    expect(wantsAnswer({ messageType: 'agent_report' })).toBe(false);
  });

  test('it is stored on the message', async () => {
    await send('atlas', 'genesis', LONG(1));
    await send('atlas', 'genesis', LONG(2), { needsReply: false });
    expect(messages.map((m) => m.needsReply)).toEqual([true, false]);
  });

  test('the answer to a message that wanted one wakes its sender', async () => {
    const first = await send('atlas', 'genesis', LONG(1));
    const back = await answer(wakeFor(first.id), LONG(2));
    expect(back.woke).toBe(true);
  });

  test('the answer to a message that did not want one is filed without waking its sender', async () => {
    const first = await send('atlas', 'genesis', LONG(1), { needsReply: false });
    expect(first.woke).toBe(true); // Genesis still reads it
    const back = await answer(wakeFor(first.id), LONG(2));
    expect(back.woke).toBe(false);
    expect(back.wakeSuppressed).toBe('answer_not_wanted');
    expect(messages).toHaveLength(2);
    expect(wakeups).toHaveLength(1);
  });

  test('handing work to a third family member during a wake wants an answer, so their answer comes back', async () => {
    const first = await send('censai', 'atlas', LONG(1));
    const handed = await send('atlas', 'genesis', LONG(2), { agentWakeId: wakeFor(first.id).id });
    expect(byId(handed.id).needsReply).toBe(true);
    const back = await answer(wakeFor(handed.id), LONG(3));
    expect(back.woke).toBe(true);
  });

  test('why a message woke nobody is kept on the message', async () => {
    const first = await send('atlas', 'genesis', LONG(1), { needsReply: false });
    const back = await answer(wakeFor(first.id), LONG(2));
    expect(byId(back.id).held).toBe('answer_not_wanted');
    expect(byId(first.id).held).toBeUndefined();
  });

  test('message_to passes needs_reply false through, and leaves it unsaid when the agent does not say', async () => {
    await handleMemoryTool('atlas', 'message_to', { agent: 'genesis', content: LONG(1), needs_reply: false }, scope);
    await handleMemoryTool('atlas', 'message_to', { agent: 'genesis', content: LONG(2) }, scope);
    expect(messages.map((m) => m.needsReply)).toEqual([false, true]);
  });
});

describe('an agent does not answer an acknowledgement or thanks', () => {
  test('a bare thanks is stored and wakes nobody', async () => {
    const thanks = await send('atlas', 'genesis', 'Thanks!');
    expect(thanks.woke).toBe(false);
    expect(wakeups).toHaveLength(0);
  });

  test('a longer thank-you sent back during a wake wakes nobody either, and neither does the answer after it', async () => {
    const first = await send('atlas', 'genesis', LONG(1));
    const report = await answer(wakeFor(first.id), LONG(2)); // wakes Atlas
    const atlasWake = wakeFor(report.id);
    const thanks = await send('atlas', 'genesis', 'Thank you, that is exactly what I needed and both changes sound right to me.', { agentWakeId: atlasWake.id });
    expect(thanks.woke).toBe(false);
    expect(thanks.wakeSuppressed).toBe('reply_no_ask');
    expect(wakeups).toHaveLength(2);
  });

  test('a wake that already woke the sender with reply_to does not wake them a second time with its answer', async () => {
    const first = await send('atlas', 'genesis', LONG(1));
    const genesisWake = wakeFor(first.id);
    const reply = await send('genesis', 'atlas', LONG(2), { agentWakeId: genesisWake.id, needsReply: true, threadId: first.id });
    expect(reply.woke).toBe(true);
    const back = await answer(genesisWake, LONG(3));
    expect(back.woke).toBe(false);
    expect(back.wakeSuppressed).toBe('already_answered');
  });
});

describe('one exchange has a hard cap on turns', () => {
  // The worst case: both sides always ask for an answer.
  async function pingPong({ freshThreads }) {
    let last = await send('atlas', 'genesis', LONG(0));
    let from = 'genesis';
    let to = 'atlas';
    const results = [last];
    for (let i = 1; i <= 30 && last.woke; i++) {
      const wake = wakeFor(last.id);
      last = await send(from, to, LONG(i), {
        agentWakeId: wake.id, needsReply: true, ...(freshThreads ? {} : { threadId: results[0].id }),
      });
      results.push(last);
      [from, to] = [to, from];
    }
    return results;
  }

  test(`two agents that always ask each other stop after ${MAX_EXCHANGE_WAKES} wakes`, async () => {
    const results = await pingPong({ freshThreads: false });
    expect(wakeups).toHaveLength(MAX_EXCHANGE_WAKES);
    expect(results.at(-1).woke).toBe(false);
    expect(results.at(-1).wakeSuppressed).toBe('exchange_cap');
  });

  test('starting a new thread for every message does not get around it', async () => {
    const results = await pingPong({ freshThreads: true });
    expect(new Set(messages.map((m) => m.thread || m.id)).size).toBeGreaterThan(MAX_EXCHANGE_WAKES);
    expect(wakeups).toHaveLength(MAX_EXCHANGE_WAKES);
    expect(results.at(-1).wakeSuppressed).toBe('exchange_cap');
  });

  test('bringing in a third agent does not get around it', async () => {
    const ring = ['atlas', 'genesis', 'echo'];
    let last = await send(ring[0], ring[1], LONG(0));
    for (let i = 1; i <= 30 && last.woke; i++) {
      const wake = wakeFor(last.id);
      last = await send(ring[i % 3], ring[(i + 1) % 3], LONG(i), { agentWakeId: wake.id, needsReply: true });
    }
    expect(wakeups).toHaveLength(MAX_EXCHANGE_WAKES);
    expect(last.wakeSuppressed).toBe('exchange_cap');
  });

  test('when it stops, the person is told once, on the conversation of the agent whose message was held', async () => {
    const results = await pingPong({ freshThreads: true });
    const held = byId(results.at(-1).id);
    expect(notes).toHaveLength(1);
    expect(notes[0].agentId).toBe(held.from);
    expect(notes[0].role).toBe('family');
    expect(notes[0].content).toMatch(/stopped by itself/);
    expect(notes[0].content).toContain(`${MAX_EXCHANGE_WAKES} turns`);
    // The same agent trying again is stored, wakes nobody, and adds no second note.
    const again = await send(held.from, held.to, LONG(99), { agentWakeId: wakeups.at(-1).id, needsReply: true });
    expect(again.woke).toBe(false);
    expect(notes).toHaveLength(1);
  });

  test('a message a person starts afterwards is a new exchange and wakes', async () => {
    await pingPong({ freshThreads: true });
    const fresh = await send('atlas', 'genesis', LONG(500));
    expect(fresh.woke).toBe(true);
    expect(byId(fresh.id).turn).toBe(0);
  });

  test('the cap sits below the thread cap, so it is the one that ends a single-thread exchange', () => {
    expect(MAX_EXCHANGE_WAKES).toBeLessThan(MAX_THREAD_WAKES);
    expect(decideThreadWake({ content: LONG(1) }, { exchangeTurn: MAX_EXCHANGE_WAKES - 1 }).wake).toBe(true);
    expect(decideThreadWake({ content: LONG(1) }, { exchangeTurn: MAX_EXCHANGE_WAKES })).toEqual({ wake: false, reason: 'exchange_cap' });
  });
});

describe('the person is told in the chat', () => {
  test('the wake-ups feed lists an exchange that stopped at its cap, once, by its first held message', async () => {
    mockPool.query.mockImplementationOnce(async (sql, params) => {
      expect(sql).toMatch(/DISTINCT ON \(am\.exchange_root\)/);
      expect(sql).toMatch(/am\.wake_held = 'exchange_cap'/);
      expect(params).toEqual(['atlas', WORKSPACE]);
      return { rows: [{ id: 'm9', from_agent: 'atlas', to_agent: 'genesis', content: 'x', created_at: 'now' }] };
    });
    const { listStoppedExchanges } = await import('../server/agent-wakeups/exchangeStore.js');
    const stopped = await listStoppedExchanges('atlas', { workspaceId: WORKSPACE });
    expect(stopped).toEqual([expect.objectContaining({ id: 'm9', max_turns: MAX_EXCHANGE_WAKES })]);
  });
});

describe('what the agents are told', () => {
  const wake = { sender_name: 'Atlas', sender_id: 'atlas', message_id: 'm1', message_type: 'agent-to-agent', content: 'Hello' };

  test('nothing tells an agent to start a fresh thread when a cap is hit any more', async () => {
    const prompt = buildWakePrompt(wake, [], { round: 8, maxRounds: 8 }, { turn: 6, maxTurns: 6 });
    expect(prompt).not.toMatch(/start a fresh thread/);
    expect(Object.values(WAKE_SUPPRESSED_DESCRIPTIONS).join(' ')).not.toMatch(/start a fresh thread/);
    expect(WAKE_SUPPRESSED_DESCRIPTIONS.exchange_cap).toMatch(/do not start a new thread/);
  });

  test('the wake prompt says whether the message wants an answer and which turn this is', () => {
    expect(buildWakePrompt({ ...wake, needs_reply: false }, [], {}, { turn: 2, maxTurns: 6 })).toMatch(/does not ask for an answer/);
    const asked = buildWakePrompt({ ...wake, needs_reply: true }, [], {}, { turn: 2, maxTurns: 6 });
    expect(asked).toMatch(/asks for an answer/);
    expect(asked).toMatch(/Exchange turn 2 of 6/);
    expect(buildWakePrompt(wake, [], {}, { turn: 6, maxTurns: 6 })).toMatch(/this is the last one/);
  });
});
