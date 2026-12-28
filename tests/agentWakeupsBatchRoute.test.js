// One request answers the recent wake-ups of every asked agent on a board.
// It gives each agent what the one-agent route gives, and nothing from a
// board the caller is not on.
import { jest } from '@jest/globals';
import request from 'supertest';

// Alma (user 7) owns board-a. Sam (user 8) owns board-b. Vic (user 9) is view-only on board-a.
const MEMBERS = { 7: { 'board-a': 'owner' }, 8: { 'board-b': 'owner' }, 9: { 'board-a': 'viewer' } };
const HOME = { 7: 'board-a', 8: 'board-b', 9: 'board-a' };
let messages;
let wakeups;
let failNext;

const resolveWorkspaceContext = jest.fn(async (_db, { userId, workspaceId }) => {
  const id = workspaceId || HOME[userId];
  const role = MEMBERS[userId]?.[id];
  if (!role) throw Object.assign(new Error('Workspace access denied'), { statusCode: 403 });
  return { id, role };
});

const message = (id) => messages.find((m) => m.id === id);

// A stand-in for Postgres. It only narrows to one board when the SQL the route
// sends really filters on workspace_id, so dropping that filter fails these tests.
const query = jest.fn(async (sql, [ids, workspaceId]) => {
  if (failNext) {
    failNext = false;
    throw Object.assign(new Error('connection to 10.0.0.5 refused for alma'), { code: 'ECONNREFUSED' });
  }
  if (/FROM agent_wakeups aw/.test(sql)) {
    const scoped = /am\.workspace_id\s*=\s*\$2/.test(sql);
    const rows = wakeups
      .filter((w) => ids.includes(w.agent_id) && (!scoped || message(w.message_id)?.workspace_id === workspaceId))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
    // LIMIT 5 inside the per-agent part of the query.
    const kept = [];
    for (const row of rows) {
      if (kept.filter((k) => k.agent_id === row.agent_id).length < 5) kept.push(row);
    }
    return { rows: kept };
  }
  if (/COUNT\(\*\)::int AS count/.test(sql)) {
    const scoped = /workspace_id\s*=\s*\$2/.test(sql);
    const counts = {};
    for (const m of messages) {
      if (!ids.includes(m.to_agent) || m.read_at || (scoped && m.workspace_id !== workspaceId)) continue;
      counts[m.to_agent] = (counts[m.to_agent] || 0) + 1;
    }
    return { rows: Object.entries(counts).map(([to_agent, count]) => ({ to_agent, count })) };
  }
  if (/wake_held = 'exchange_cap'/.test(sql)) {
    const scoped = /am\.workspace_id\s*=\s*\$2/.test(sql);
    return {
      rows: messages
        .filter((m) => m.wake_held === 'exchange_cap' && ids.includes(m.from_agent)
          && (!scoped || m.workspace_id === workspaceId))
        .map((m) => ({ id: m.id, from_agent: m.from_agent, to_agent: m.to_agent, content: 'held', from_name: 'Atlas', to_name: 'Nexus' })),
    };
  }
  throw new Error(`Unexpected query: ${sql}`);
});

const warn = jest.fn();
jest.unstable_mockModule('../server/db.js', () => ({ default: { query } }));
jest.unstable_mockModule('../server/dbState.js', () => ({ dbReady: () => true }));
jest.unstable_mockModule('../server/workspaces/context.js', () => ({ resolveWorkspaceContext }));
jest.unstable_mockModule('../server/logger.js', () => ({
  createLogger: () => ({ warn, info: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));

const { default: express } = await import('express');
const { wakeupsBatchRouter, askedAgentIds, MAX_BATCH_AGENTS } = await import('../server/routes/agents/wakeupsBatch.js');

function app(userId) {
  const instance = express();
  instance.use(express.json());
  instance.use((req, _res, next) => {
    req.session = { userId };
    next();
  });
  instance.use('/api', wakeupsBatchRouter);
  return instance;
}

beforeEach(() => {
  jest.clearAllMocks();
  failNext = false;
  messages = [
    { id: 1, to_agent: 'atlas', from_agent: 'censai', workspace_id: 'board-a', read_at: null },
    { id: 2, to_agent: 'atlas', from_agent: 'censai', workspace_id: 'board-b', read_at: null },
    { id: 3, to_agent: 'nexus', from_agent: 'atlas', workspace_id: 'board-a', read_at: null, wake_held: 'exchange_cap' },
    { id: 4, to_agent: 'nexus', from_agent: 'atlas', workspace_id: 'board-b', read_at: null, wake_held: 'exchange_cap' },
  ];
  wakeups = [
    { id: 10, agent_id: 'atlas', message_id: 1, status: 'completed', updated_at: '2026-11-28T10:00:00Z' },
    { id: 20, agent_id: 'atlas', message_id: 2, status: 'failed', updated_at: '2026-11-28T10:01:00Z' },
    { id: 30, agent_id: 'nexus', message_id: 3, status: 'queued', updated_at: '2026-11-28T10:02:00Z' },
  ];
});

describe('one request for all the asked agents', () => {
  test('every asked agent gets its own wake-ups, unread count and stopped mail', async () => {
    const res = await request(app(7)).get('/api/agent-wakeups?workspaceId=board-a&agentIds=atlas,nexus,echo');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.agents).sort()).toEqual(['atlas', 'echo', 'nexus']);
    expect(res.body.agents.atlas.wakeups.map((w) => w.id)).toEqual([10]);
    expect(res.body.agents.atlas.unread).toBe(1);
    expect(res.body.agents.atlas.stopped).toEqual([expect.objectContaining({ id: 3, from_agent: 'atlas', max_turns: 6 })]);
    expect(res.body.agents.nexus.wakeups.map((w) => w.id)).toEqual([30]);
    expect(res.body.agents.nexus.unread).toBe(1);
    // An agent with nothing still has its place, so the page knows it was asked.
    expect(res.body.agents.echo).toEqual({ wakeups: [], unread: 0, stopped: [] });
    // Three reads for the whole board, however many agents are asked.
    expect(query).toHaveBeenCalledTimes(3);
  });

  test('at most five wake-ups per agent, newest first', async () => {
    for (let i = 0; i < 8; i += 1) {
      wakeups.push({ id: 100 + i, agent_id: 'atlas', message_id: 1, status: 'completed', updated_at: `2026-11-28T11:0${i}:00Z` });
    }
    const res = await request(app(7)).get('/api/agent-wakeups?workspaceId=board-a&agentIds=atlas');
    expect(res.body.agents.atlas.wakeups.map((w) => w.id)).toEqual([107, 106, 105, 104, 103]);
  });

  test('an agent\'s work on another board never shows', async () => {
    const sam = await request(app(8)).get('/api/agent-wakeups?workspaceId=board-b&agentIds=atlas,nexus');
    expect(sam.status).toBe(200);
    expect(sam.body.agents.atlas.wakeups.map((w) => w.id)).toEqual([20]);
    expect(sam.body.agents.atlas.stopped.map((s) => s.id)).toEqual([4]);
    expect(sam.body.agents.nexus.wakeups).toEqual([]);
  });

  test('asking for a board you are not on is refused before anything is read', async () => {
    const res = await request(app(8)).get('/api/agent-wakeups?workspaceId=board-a&agentIds=atlas');
    expect(res.status).toBe(403);
    expect(query).not.toHaveBeenCalled();
  });

  test('a view-only member can read, the same as on the one-agent route', async () => {
    const res = await request(app(9)).get('/api/agent-wakeups?workspaceId=board-a&agentIds=atlas');
    expect(res.status).toBe(200);
    expect(res.body.agents.atlas.wakeups.map((w) => w.id)).toEqual([10]);
  });

  test('no agents asked answers empty without reading; too many is refused', async () => {
    const none = await request(app(7)).get('/api/agent-wakeups?workspaceId=board-a');
    expect(none.status).toBe(200);
    expect(none.body).toEqual({ agents: {} });
    const many = Array.from({ length: MAX_BATCH_AGENTS + 1 }, (_, i) => `agent-${i}`).join(',');
    const tooMany = await request(app(7)).get(`/api/agent-wakeups?workspaceId=board-a&agentIds=${many}`);
    expect(tooMany.status).toBe(400);
    expect(query).not.toHaveBeenCalled();
  });

  test('a database failure answers in plain words and logs a code, not the error text', async () => {
    failNext = true;
    const res = await request(app(7)).get('/api/agent-wakeups?workspaceId=board-a&agentIds=atlas');
    expect(res.status).toBe(500);
    expect(res.body.error).toMatch(/Could not load agent activity/);
    expect(JSON.stringify(res.body)).not.toMatch(/10\.0\.0\.5|alma/);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(warn.mock.calls[0])).not.toMatch(/10\.0\.0\.5|alma/);
  });
});

test('the asked list is cleaned: split on commas, trimmed, no repeats, no blanks', () => {
  expect(askedAgentIds('atlas, nexus,,atlas')).toEqual(['atlas', 'nexus']);
  expect(askedAgentIds(['atlas', 'nexus,echo'])).toEqual(['atlas', 'nexus', 'echo']);
  expect(askedAgentIds(undefined)).toEqual([]);
  expect(askedAgentIds({ a: 'b' })).toEqual([]);
});
