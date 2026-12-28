import { jest } from '@jest/globals';

// A family agent asked to build something used to do a step and ask "want me to continue?".
// Every agent's instructions now say to do all of it; Censai, which plans and hands work
// off, keeps its own instructions unchanged.
const mockPool = { query: jest.fn(async () => ({ rows: [] })), connect: jest.fn(), on: jest.fn(), end: jest.fn() };
jest.unstable_mockModule('../server/db.js', () => ({ default: mockPool, createDbPool: () => mockPool }));
jest.unstable_mockModule('../server/embeddings.js', () => ({ embed: jest.fn(), embeddingsAvailable: () => false }));
jest.unstable_mockModule('../server/qdrant.js', () => ({ upsertVector: jest.fn(), searchVectors: jest.fn().mockResolvedValue([]) }));
jest.unstable_mockModule('../server/memory/journal.js', () => ({ readJournals: jest.fn().mockResolvedValue([]) }));
jest.unstable_mockModule('../server/memory/subagentRoster.js', () => ({ buildSubAgentRosterPrompt: jest.fn().mockResolvedValue('') }));

const { buildSystemPrompt } = await import('../server/memory/prompt.js');

beforeEach(() => {
  mockPool.query.mockImplementation(async (sql, params = []) => (
    String(sql) === 'SELECT * FROM agents WHERE id = $1'
      ? { rows: [{ id: params[0], name: params[0], role: 'helper', system_prompt: `You are ${params[0]}.` }] }
      : { rows: [] }
  ));
});

test('a family agent is told to do all of what it was asked, without stopping to ask for the next step', async () => {
  const prompt = await buildSystemPrompt('genesis', 'Build the landing page', { workspaceId: 'workspace-1' });
  expect(prompt).toMatch(/do all of it in this turn/);
  expect(prompt).toMatch(/Do not stop to ask permission for the next step/);
  expect(prompt).toMatch(/Ask only when there is a real choice that only the person can make/);
});

test('Censai, the orchestrator, keeps its own instructions', async () => {
  const prompt = await buildSystemPrompt('censai', 'Build the landing page', { workspaceId: 'workspace-1' });
  expect(prompt).not.toMatch(/do all of it in this turn/);
});
