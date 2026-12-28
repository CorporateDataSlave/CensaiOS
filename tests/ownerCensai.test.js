import fs from 'node:fs';
import path from 'node:path';
import { FAMILY_AGENT_SYSTEMS } from '../src/data/family-agents.js';
import { CENSAI_SYSTEM as ownerPrompt } from '../server/agents/ownerPersona.js';
import { getFamilyAgentSystem, __resetFamilyAgentOverrides } from '../server/agents/familyOverrides.js';
import { buildFamilyBlueprintPrompt } from '../server/agents/familyBlueprint.js';
import { isOwnerAccount } from '../server/agents/ownerAccount.js';

// Each account that signs up gets its own family with the neutral Censai. Only
// the computer's owner (the admin account) talks to the owner's own Censai, and
// that prompt never leaves the server: no browser file, no share-link reply and
// no row in the shared agents table carries it.

const neutral = FAMILY_AGENT_SYSTEMS.censai;
// The public copy ships no owner's Censai, so there the owner gets the neutral one too.
const ownersOwn = ownerPrompt || neutral;
const withOwnerPrompt = ownerPrompt ? test : test.skip;

function rolesDb(roles, { fail = false } = {}) {
  return {
    async query(sql, [id]) {
      if (fail) throw Object.assign(new Error('connection refused'), { code: 'ECONNREFUSED' });
      return { rows: id in roles ? [{ role: roles[id] }] : [] };
    },
  };
}

beforeEach(() => {
  process.env.CENSAI_FAMILY_AGENTS_FILE = path.join('/nonexistent', 'family-agents.json');
  __resetFamilyAgentOverrides();
});

afterAll(() => {
  delete process.env.CENSAI_FAMILY_AGENTS_FILE;
  __resetFamilyAgentOverrides();
});

describe("whose Censai answers", () => {
  test('a new account gets the neutral Censai; the owner gets their own', () => {
    expect(getFamilyAgentSystem('censai')).toBe(neutral);
    expect(getFamilyAgentSystem('censai', { owner: false })).toBe(neutral);
    expect(getFamilyAgentSystem('censai', { owner: true })).toBe(ownersOwn);
  });

  test('the rest of the family is the same for everyone', () => {
    for (const id of ['atlas', 'nexus', 'genesis', 'foundation', 'architect', 'echo', 'phoenix']) {
      expect(getFamilyAgentSystem(id, { owner: true })).toBe(FAMILY_AGENT_SYSTEMS[id]);
    }
  });

  test("the chat prompt starts from the owner's Censai only for the owner", () => {
    expect(buildFamilyBlueprintPrompt('censai').startsWith(neutral)).toBe(true);
    expect(buildFamilyBlueprintPrompt('censai', { owner: true }).startsWith(ownersOwn)).toBe(true);
  });

  test('only the admin account counts as the owner, and any doubt means neutral', async () => {
    const db = rolesDb({ 1: 'admin', 2: 'member', 3: 'operator', 4: null });
    expect(await isOwnerAccount(1, { db })).toBe(true);
    for (const id of [2, 3, 4, 99, null, undefined, '', 'abc', -1, 0]) {
      expect([id, await isOwnerAccount(id, { db })]).toEqual([id, false]);
    }
    expect(await isOwnerAccount(1, { db: rolesDb({ 1: 'admin' }, { fail: true }) })).toBe(false);
  });
});

describe("the owner's Censai stays on the server", () => {
  const read = (rel) => fs.readFileSync(path.resolve(rel), 'utf8');

  test('no browser file imports it or holds its words', () => {
    const ownerLine = ownerPrompt ? ownerPrompt.split('\n')[0] : null;
    const hits = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(jsx?|mjs|tsx?)$/.test(entry.name) && (() => { const t = fs.readFileSync(full, 'utf8'); return /ownerPersona\.js['"]/.test(t) || (ownerLine && t.includes(ownerLine)); })()) hits.push(full);
      }
    };
    walk(path.resolve('src'));
    expect(hits).toEqual([]);
  });

  test('a share-link guest @mentioning Censai gets the neutral family prompt first', () => {
    const text = read('server/shareLinks/agentReplies.js');
    expect(text).toMatch(/getFamilyAgentSystem\(agent\.id\) \|\| agent\.system_prompt/);
  });

  test('the server makes the shared Censai row neutral on every start', () => {
    expect(read('server/boot/database.js')).toMatch(/await ensureNeutralCensaiRow\(pool\);/);
  });
});

// docker/102-neutral-censai-row.sql on a real Postgres when one is reachable
// (E2E_DATABASE_URL, set up by the box-setup crew), in a schema of its own
// made for this run and dropped after, so nothing else is read or changed.
async function reachableDatabaseUrl() {
  const candidate = process.env.E2E_DATABASE_URL || '';
  if (!candidate) return '';
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: candidate, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return candidate;
  } catch {
    return ''; // quiet: no database on this runner, so these tests are skipped
  } finally {
    await client.end().catch(() => {}); // quiet: it never connected
  }
}

const realUrl = await reachableDatabaseUrl();
const onDatabase = realUrl ? describe : describe.skip;

onDatabase('the shared Censai row on a real database', () => {
  let client;
  const schema = `owner_censai_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    const { default: pg } = await import('pg');
    client = new pg.Client({ connectionString: realUrl });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    await client.query(`CREATE TABLE agents (id TEXT PRIMARY KEY, role TEXT, system_prompt TEXT, updated_at TIMESTAMPTZ)`);
  });

  afterAll(async () => {
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    await client.end();
  });

  const row = async () => (await client.query("SELECT role, system_prompt FROM agents WHERE id = 'censai'")).rows[0];

  withOwnerPrompt("the seeded owner prompt and role become the neutral ones, and running it again changes nothing", async () => {
    await client.query("INSERT INTO agents (id, role, system_prompt) VALUES ('censai', 'Partner · mentor', $1)", [ownerPrompt]);
    const { ensureNeutralCensaiRow: ensure } = await import('../server/agents/neutralCensaiRow.js');
    expect(await ensure(client)).toBe(true);
    expect(await row()).toEqual({ role: 'Lead · planner', system_prompt: neutral });
    expect(await ensure(client)).toBe(true);
    expect(await row()).toEqual({ role: 'Lead · planner', system_prompt: neutral });
  });

  test('a prompt and role someone changed by hand are kept', async () => {
    await client.query("INSERT INTO agents (id) VALUES ('censai') ON CONFLICT (id) DO NOTHING");
    await client.query("UPDATE agents SET role = 'Our planner', system_prompt = 'You are Censai, our shop helper.' WHERE id = 'censai'");
    const { ensureNeutralCensaiRow: ensure } = await import('../server/agents/neutralCensaiRow.js');
    await ensure(client);
    expect(await row()).toEqual({ role: 'Our planner', system_prompt: 'You are Censai, our shop helper.' });
  });

  test('a failure is logged and the start goes on', async () => {
    const { ensureNeutralCensaiRow: ensure } = await import('../server/agents/neutralCensaiRow.js');
    expect(await ensure({ query: async () => { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); } })).toBe(false);
  });
});
