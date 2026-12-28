import express from 'express';
import pool from '../../db.js';
import { requireDb } from './shared.js';
import { agentRouteError, resolveAgentRouteScope } from './scope.js';
import { MAX_EXCHANGE_WAKES } from '../../agent-wakeups/threadGuards.js';
import { createLogger } from '../../logger.js';
import { safeErrorCode } from '../../security/errorCode.js';

const log = createLogger('agent-wakeups');

export const wakeupsBatchRouter = express.Router();

export const MAX_BATCH_AGENTS = 100;
const PER_AGENT = 5;

// "?agentIds=atlas,nexus" or a repeated "?agentIds=", as a clean list.
export function askedAgentIds(raw) {
  const parts = (Array.isArray(raw) ? raw : [raw])
    .flatMap((part) => (typeof part === 'string' ? part.split(',') : []))
    .map((part) => part.trim())
    .filter((part) => part && part.length <= 200);
  return [...new Set(parts)];
}

// What GET /agent-wakeups/:agentId answers, for many agents in one request.
// The page asks this once per round instead of once per agent. Same access as
// the single route: the caller must be on the board, and every row is read
// through that board's id, so an agent's work on another board never shows.
wakeupsBatchRouter.get('/agent-wakeups', requireDb, async (req, res) => {
  let scope;
  try {
    scope = await resolveAgentRouteScope(req);
  } catch (err) {
    return agentRouteError(res, err);
  }
  const ids = askedAgentIds(req.query.agentIds);
  if (ids.length > MAX_BATCH_AGENTS) {
    return res.status(400).json({ error: `Ask for at most ${MAX_BATCH_AGENTS} agents at a time` });
  }
  const agents = Object.fromEntries(ids.map((id) => [id, { wakeups: [], unread: 0, stopped: [] }]));
  if (!ids.length) return res.json({ agents });
  try {
    const [wakeups, unread, stopped] = await Promise.all([
      pool.query(
        `SELECT recent.*
         FROM unnest($1::text[]) AS asked(agent_id)
         CROSS JOIN LATERAL (
           SELECT aw.id, aw.agent_id, aw.status, aw.phase, aw.updated_at, aw.error, aw.response,
                  am.subject, am.content, am.message_type, am.thread_id, sender.name AS sender_name
           FROM agent_wakeups aw
           JOIN agent_messages am ON am.id=aw.message_id
           JOIN agents sender ON sender.id=aw.sender_id
           WHERE aw.agent_id=asked.agent_id AND am.workspace_id=$2
           ORDER BY aw.updated_at DESC LIMIT ${PER_AGENT}
         ) recent
         ORDER BY recent.agent_id, recent.updated_at DESC`,
        [ids, scope.workspaceId]
      ),
      pool.query(
        `SELECT to_agent, COUNT(*)::int AS count FROM agent_messages
         WHERE to_agent = ANY($1::text[]) AND workspace_id=$2 AND read_at IS NULL
         GROUP BY to_agent`,
        [ids, scope.workspaceId]
      ),
      // Family mail that ended at its turn cap; the chat says so in one line.
      pool.query(
        `SELECT DISTINCT ON (am.from_agent, am.exchange_root)
                am.id, am.from_agent, am.to_agent, am.content, am.created_at,
                sender.name AS from_name, recipient.name AS to_name
           FROM agent_messages am
           JOIN agents sender ON sender.id = am.from_agent
           LEFT JOIN agents recipient ON recipient.id = am.to_agent
          WHERE am.from_agent = ANY($1::text[]) AND am.workspace_id = $2
            AND am.exchange_root IS NOT NULL AND am.wake_held = 'exchange_cap'
            AND am.created_at > NOW() - INTERVAL '6 hours'
          ORDER BY am.from_agent, am.exchange_root, am.created_at ASC`,
        [ids, scope.workspaceId]
      ),
    ]);
    for (const row of wakeups.rows) {
      const entry = agents[row.agent_id];
      if (entry && entry.wakeups.length < PER_AGENT) entry.wakeups.push(row);
    }
    for (const row of unread.rows) {
      if (agents[row.to_agent]) agents[row.to_agent].unread = row.count || 0;
    }
    for (const row of stopped.rows) {
      const entry = agents[row.from_agent];
      if (entry && entry.stopped.length < PER_AGENT) entry.stopped.push({ ...row, max_turns: MAX_EXCHANGE_WAKES });
    }
    res.json({ agents });
  } catch (err) {
    log.warn('could not read agent wake-ups for the board', { agents: ids.length, code: safeErrorCode(err) });
    res.status(500).json({ error: 'Could not load agent activity. Try again in a moment.' });
  }
});
