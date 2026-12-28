// Where family mail sits in its exchange, and what was held at the cap.
// The rules are in ./threadGuards.js; the send that applies them is
// ../memory/core/messaging.js.
import pool from '../db.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { MAX_EXCHANGE_WAKES } from './threadGuards.js';

const log = createLogger('agent-mail');

/**
 * Where a wake sits in its exchange: the message that caused it, who sent
 * that message, whether it wanted an answer, and how many wakes came before.
 * Only answers for the agent the wake belongs to. Null when there is no such
 * wake (the sender is not running in a wake, so its message starts a new
 * exchange).
 */
export async function getWakeExchange(wakeId, agentId, { workspaceId } = {}) {
  if (!wakeId || !agentId || !workspaceId) return null;
  const { rows } = await pool.query(
    `SELECT aw.sender_id, am.id AS message_id, am.message_type, am.needs_reply,
            am.exchange_root, am.exchange_turn
     FROM agent_wakeups aw
     JOIN agent_messages am ON am.id = aw.message_id
     WHERE aw.id = $1 AND aw.agent_id = $2 AND am.workspace_id = $3`,
    [wakeId, agentId, workspaceId]
  );
  const row = rows[0];
  if (!row) return null;
  return {
    senderId: row.sender_id,
    messageId: row.message_id,
    messageType: row.message_type,
    // Rows from before the column existed woke their sender with the answer.
    wantsAnswer: row.needs_reply !== false,
    root: row.exchange_root || row.message_id,
    turn: (Number(row.exchange_turn) || 0) + 1,
  };
}

/**
 * Did this agent already send a message that woke this family member at this
 * point of the exchange? Then the answer its wake ends with is a second copy.
 */
export async function hasWokenAtTurn({ root, turn, fromAgent, toAgent, workspaceId, exceptMessageId }) {
  const { rows } = await pool.query(
    `SELECT 1 FROM agent_messages am
      JOIN agent_wakeups aw ON aw.message_id = am.id
      WHERE am.exchange_root = $1 AND am.exchange_turn = $2
        AND am.from_agent = $3 AND am.to_agent = $4 AND am.workspace_id = $5
        AND am.id <> $6
      LIMIT 1`,
    [root, turn, fromAgent, toAgent, workspaceId, exceptMessageId]
  );
  return rows.length > 0;
}

/**
 * Has an earlier message of this exchange already run into the cap? Then the
 * person has been told once and does not need a second note.
 */
export async function exchangeAlreadyStopped({ root, workspaceId, exceptMessageId }) {
  const { rows } = await pool.query(
    `SELECT 1 FROM agent_messages
      WHERE exchange_root = $1 AND workspace_id = $2 AND wake_held = 'exchange_cap'
        AND id <> $3
      LIMIT 1`,
    [root, workspaceId, exceptMessageId]
  );
  return rows.length > 0;
}

/**
 * Exchanges this agent was in that stopped at the cap in the last six hours:
 * the first message of each that was held (stored, nobody woken). The agent's
 * chat shows one line for each, so the person knows it ended by itself.
 */
export async function listStoppedExchanges(agentId, { workspaceId } = {}) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON (am.exchange_root)
            am.id, am.from_agent, am.to_agent, am.content, am.created_at,
            sender.name AS from_name, recipient.name AS to_name
       FROM agent_messages am
       JOIN agents sender ON sender.id = am.from_agent
       LEFT JOIN agents recipient ON recipient.id = am.to_agent
      WHERE am.from_agent = $1 AND am.workspace_id = $2
        AND am.exchange_root IS NOT NULL AND am.wake_held = 'exchange_cap'
        AND am.created_at > NOW() - INTERVAL '6 hours'
      ORDER BY am.exchange_root, am.created_at ASC
      LIMIT 5`,
    [agentId, workspaceId]
  );
  return rows.map((row) => ({ ...row, max_turns: MAX_EXCHANGE_WAKES }));
}

/**
 * Why a stored message did not wake its recipient (a reason from
 * threadGuards.js, WAKE_SUPPRESSED_DESCRIPTIONS). Never fails the send.
 */
export async function markWakeHeld(messageId, reason) {
  try {
    await pool.query('UPDATE agent_messages SET wake_held = $2 WHERE id = $1', [messageId, reason]);
  } catch (err) {
    // The message itself is stored; only the note of why it woke nobody is missing.
    log.warn('could not record why a message woke nobody', { messageId, reason, code: safeErrorCode(err) });
  }
}
