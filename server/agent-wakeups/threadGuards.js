// Thread loop-guards for family agent mail.
//
// The wakeup worker wakes an agent for every `agent-to-agent` / `work_request`
// / `agent_report` message. Without brakes, two polite agents reply
// "done" / "ok" at each other forever, burning model calls. These guards are
// the brakes — pure functions (easy to test) plus the tuned constants in one
// place. DB-backed stats live in ./store.js (getThreadStats).

// Balanced preset: threads stay useful for real back-and-forth but die on
// their own instead of looping forever.
export const MAX_THREAD_WAKES = 8;
// One exchange is everything that follows from one message a person (or a
// plan, or a schedule) started: each message sent during a wake belongs to
// the exchange of the message that caused the wake, whatever thread it is
// filed under and whoever it goes to. This is the hard stop: after this many
// wakes the exchange ends, the next message is stored without waking anyone,
// and the person is told. A new thread does not get around it.
export const MAX_EXCHANGE_WAKES = 6;
export const THREAD_COOLDOWN_WINDOW_MINUTES = 5;
export const THREAD_COOLDOWN_SENDER_LIMIT = 3;
export const PAIRWISE_VELOCITY_WINDOW_MINUTES = 10;
export const PAIRWISE_VELOCITY_LIMIT = 4;

const ACK_PHRASES = [
  'ok', 'okay', 'k', 'done', 'noted', 'ack', 'acknowledged',
  'thanks', 'thank you', 'thx', 'got it', 'got it, thanks',
  'copy', 'copy that', 'roger', 'wilco', 'sure', 'yes', 'yeah',
  'yep', 'nope', 'no', 'will do', 'on it', 'looking into it',
  'fixed', 'shipped', 'all set', 'great', 'perfect', 'nice', 'cool',
  'sounds good', '+1', '👍', '🙏', '👌',
];

function normalize(content = '') {
  return String(content)
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s+]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when a message is a bare acknowledgement ("done", "ok thanks") that
 * carries no actionable content. Acks are still stored and inbox-visible —
 * they just never wake the recipient.
 */
export function isAckMessage(content = '') {
  const text = normalize(content);
  if (!text) return true;
  const words = text.split(' ');
  if (words.length > 6) return false;
  if (ACK_PHRASES.includes(text)) return true;
  // Trailing acknowledgement after a short stem: "ok thanks!", "done, thanks".
  return words.length <= 3 && ACK_PHRASES.some((ack) => text.startsWith(ack));
}

/**
 * True when a message asks the recipient for something: the sender set
 * needs_reply, or the message is a work request. Used for replies sent back
 * to the agent whose message woke the sender — only these wake that agent.
 * No guessing from the text: a status reply that ends "anything else?" is
 * exactly the kind of message that kept two agents waking each other.
 */
export function asksForReply(msg = {}) {
  return msg.needsReply === true || msg.messageType === 'work_request';
}

/**
 * Does a message want an answer? This is what gets stored on the message
 * (agent_messages.needs_reply) and what decides whether the answer to it
 * wakes its sender.
 * - The sender said so either way (needs_reply true or false): that.
 * - A work request always wants one.
 * - Otherwise: a message to a family member wants one (somebody is asking or
 *   handing something over), unless it is a reply to the agent whose message
 *   woke the sender. A reply only wants an answer when it says so.
 * - The answer a wake ends with (agent_report) and notes never want one.
 *
 * @param {{ needsReply?: boolean, messageType?: string, replyToWaker?: boolean }} msg
 */
export function wantsAnswer(msg = {}) {
  if (msg.messageType === 'work_request') return true;
  if (msg.needsReply === true) return true;
  if (msg.needsReply === false) return false;
  return msg.messageType === 'agent-to-agent' && msg.replyToWaker !== true;
}

/**
 * Decide whether a freshly stored message should wake its recipient.
 * Pure decision over pre-fetched stats — the DB reads happen in
 * getThreadStats() so this stays unit-testable.
 *
 * `replyToWaker` marks a message sent during a wake back to the agent whose
 * message caused that wake. Such a reply is stored and inbox-visible but only
 * wakes that agent when it asks for something (asksForReply).
 *
 * `answerNotWanted` marks the answer a woken agent's wake ends with
 * (agent_report) when the message that woke it did not want an answer;
 * `alreadyAnswered` marks that same automatic answer when the agent already
 * sent a message that woke the same family member during the wake.
 * `stats.exchangeTurn` is how many wakes the exchange has already had.
 *
 * @param {{ messageType?: string, wake?: boolean, content?: string, replyToWaker?: boolean, needsReply?: boolean, answerNotWanted?: boolean, alreadyAnswered?: boolean }} msg
 * @param {{ wakeCount?: number, recentSenderCount?: number, pairwiseRecentCount?: number, hasThread?: boolean, exchangeTurn?: number }} stats
 * @returns {{ wake: boolean, reason: string|null }}
 */
export function decideThreadWake(msg = {}, stats = {}) {
  if (msg.wake === false) return { wake: false, reason: 'wake_opt_out' };
  if (isAckMessage(msg.content)) return { wake: false, reason: 'ack' };
  if (msg.answerNotWanted === true) return { wake: false, reason: 'answer_not_wanted' };
  if (msg.alreadyAnswered === true) return { wake: false, reason: 'already_answered' };
  if (msg.replyToWaker === true && !asksForReply(msg)) return { wake: false, reason: 'reply_no_ask' };
  if ((stats.exchangeTurn ?? 0) >= MAX_EXCHANGE_WAKES) return { wake: false, reason: 'exchange_cap' };
  if ((stats.wakeCount ?? 0) >= MAX_THREAD_WAKES) return { wake: false, reason: 'thread_cap' };
  if ((stats.recentSenderCount ?? 0) >= THREAD_COOLDOWN_SENDER_LIMIT) {
    return { wake: false, reason: 'cooldown' };
  }
  if (!stats.hasThread && (stats.pairwiseRecentCount ?? 0) >= PAIRWISE_VELOCITY_LIMIT) {
    return { wake: false, reason: 'velocity' };
  }
  return { wake: true, reason: null };
}

export const WAKE_SUPPRESSED_DESCRIPTIONS = Object.freeze({
  wake_opt_out: 'wake explicitly disabled',
  ack: 'message is a bare acknowledgement',
  reply_no_ask: 'it is a reply to the agent whose message woke you and does not ask for anything; send it with needs_reply: true when you need an answer',
  answer_not_wanted: 'the message you were woken by did not ask for an answer, so your answer is filed for them without waking them',
  already_answered: 'you already sent them a message during this wake, so this one is filed without waking them a second time',
  exchange_cap: `this exchange has had its ${MAX_EXCHANGE_WAKES} turns and has stopped. Do not send more messages about it and do not start a new thread for it; say in your final answer what is done and what is still open, for the person`,
  thread_cap: `thread reached the ${MAX_THREAD_WAKES}-wake cap; a new thread does not get around the limit on the whole exchange`,
  cooldown: 'sender is replying too fast in this thread',
  velocity: 'too many recent wakeable messages to this recipient',
  not_wakeable: 'message type never wakes',
});
