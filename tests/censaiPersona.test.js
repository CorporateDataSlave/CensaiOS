import fs from 'node:fs';
import { FAMILY_AGENT_SYSTEMS, FAMILY_AGENT_BY_ID } from '../src/data/family-agents.js';
import { agentPersona } from '../src/lib/chat/persona.js';
import { CENSAI_SYSTEM as ownerPrompt } from '../server/agents/ownerPersona.js';

const prompt = FAMILY_AGENT_SYSTEMS.censai;
const sqlLiteral = (text) => `E'${text.replace(/'/g, "''").replace(/\n/g, '\\n')}'`;
const readDocker = (file) => fs.readFileSync(new URL(`../docker/${file}`, import.meta.url), 'utf8');

describe("Censai's persona", () => {
  test('is Censai, not a newsletter writer', () => {
    expect(prompt).toMatch(/^You are Censai, /);
    expect(prompt).not.toMatch(/newsletter/i);
    expect(FAMILY_AGENT_BY_ID.censai.role).toBe('Lead · planner');
    expect(agentPersona({ id: 'censai', name: 'Censai' }).starters.join(' ')).not.toMatch(/newsletter/i);
  });

  test("every account's Censai is the neutral one, not the owner's own", () => {
    expect(prompt).not.toBe(ownerPrompt);
    for (const line of String(ownerPrompt || '').split('\n').filter((l) => l.length > 40)) {
      expect(prompt).not.toContain(line);
    }
  });

  test('names every other family agent', () => {
    for (const name of ['Atlas', 'Nexus', 'Foundation', 'Genesis', 'Echo', 'The Architect', 'Phoenix']) {
      expect(prompt).toContain(name);
    }
  });

  // The public copy has no owner's Censai (ownerPrompt is null there) and its
  // seeds already hold the neutral prompt.
  test("the old database seeds hold the owner's prompt, and 102 swaps it for the neutral one", () => {
    for (const file of ['init.sql', '052-family-agent-rows.sql']) {
      expect(readDocker(file)).toContain(sqlLiteral(ownerPrompt || prompt));
    }
    const fix = readDocker('102-neutral-censai-row.sql');
    expect(fix).toContain(sqlLiteral(prompt));
    if (ownerPrompt) expect(fix).not.toContain(sqlLiteral(ownerPrompt));
  });

  test('existing installs only lose the old newsletter prompt, never a custom one', () => {
    const sql = readDocker('052-family-agent-rows.sql');
    expect(sql).toMatch(/UPDATE agents SET[\s\S]*WHERE id = 'censai' AND system_prompt LIKE 'You are Censai, the editorial lead for a weekly AI newsletter\.%';/);
  });
});
