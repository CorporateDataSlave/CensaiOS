import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FAMILY_AGENT_BY_ID, FAMILY_AGENT_SYSTEMS } from '../../src/data/family-agents.js';
import { CENSAI_SYSTEM as OWNER_CENSAI_SYSTEM } from './ownerPersona.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PATH = path.resolve(here, '../../config/family-agents.json');

let cache = null;

// Note: failures are silent by design (missing or invalid file = canonical
// defaults). Server code must never log per-request, and the jest setup
// fails suites on console noise.

// Operator override file for the canonical family agent system prompts.
// Point CENSAI_FAMILY_AGENTS_FILE at a JSON object of { "<agentId>": "<prompt>" }
// (see config/family-agents.example.json), or drop it at the default path.
// Missing file = canonical defaults stand. Unknown ids and empty prompts are
// ignored so typos fail safe instead of silently registering junk.
export function overrideFilePath() {
  return process.env.CENSAI_FAMILY_AGENTS_FILE || DEFAULT_PATH;
}

export function loadFamilyAgentOverrides() {
  if (cache) return cache;
  cache = {};
  let raw;
  try {
    raw = fs.readFileSync(overrideFilePath(), 'utf8');
  } catch {
    return cache;
  }
  try {
    const parsed = JSON.parse(raw);
    for (const [id, prompt] of Object.entries(parsed || {})) {
      if (id.startsWith('_')) continue;
      if (typeof prompt !== 'string' || !prompt.trim()) continue;
      if (!FAMILY_AGENT_BY_ID[id]) continue;
      cache[id] = prompt;
    }
  } catch {
    cache = {};
  }
  return cache;
}

// The computer owner's own family prompts. Only Censai has one, and only on
// the owner's own install: the public copy ships none.
const OWNER_SYSTEMS = Object.freeze(OWNER_CENSAI_SYSTEM ? { censai: OWNER_CENSAI_SYSTEM } : {});

/**
 * The prompt a family agent starts from. Every account gets the same neutral
 * family; `owner: true` (the person talking is this computer's owner) adds the
 * owner's own Censai. An operator override file beats both.
 */
export function getFamilyAgentSystem(agentId, { owner = false } = {}) {
  return loadFamilyAgentOverrides()[agentId]
    ?? (owner ? OWNER_SYSTEMS[agentId] : undefined)
    ?? FAMILY_AGENT_SYSTEMS[agentId]
    ?? null;
}

// Test-only: drop the cached overrides so suites can point at temp files.
export function __resetFamilyAgentOverrides() {
  cache = null;
}
