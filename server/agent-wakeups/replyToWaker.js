// Is this message a reply to the agent whose message woke the sender?
//
// An agent woken by a family message runs its tools with the wake's id in
// the tool context (agentWakeId). A message it sends during that wake back to
// the wake's sender is a reply: it is always delivered, but it only wakes the
// sender again when it asks for something (threadGuards.js, reply_no_ask).
// Without this, two agents that each answer with a full status wake each
// other until a person stops them.
import { getWakeExchange } from './exchangeStore.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';

const log = createLogger('agent-mail');

/**
 * Where the sender's wake sits in its exchange (store.js, getWakeExchange),
 * or null when the sender is not in a wake of its own. A failed lookup also
 * gives null, so the message is sent as the start of a new exchange and wakes
 * as it did before these rules.
 */
export async function readWakeExchange(wakeId, fromAgent, { workspaceId } = {}) {
  if (!wakeId || !fromAgent || !workspaceId) return null;
  try {
    return await getWakeExchange(wakeId, fromAgent, { workspaceId });
  } catch (err) {
    log.warn('wake exchange lookup failed; message starts a new exchange', { wakeId, code: safeErrorCode(err) });
    return null;
  }
}

/**
 * @param {string|null|undefined} wakeId  the wake the sender is running in
 * @param {string} fromAgent  who is sending now (the woken agent)
 * @param {string|null} toAgent  who the message is for
 * @param {{ workspaceId: string }} scope
 * @returns {Promise<boolean>} true only when the wake belongs to fromAgent and
 *   was caused by a message from toAgent.
 */
export async function isReplyToWaker(wakeId, fromAgent, toAgent, { workspaceId } = {}) {
  if (!toAgent) return false;
  const exchange = await readWakeExchange(wakeId, fromAgent, { workspaceId });
  return Boolean(exchange) && exchange.senderId === toAgent;
}
