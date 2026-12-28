// Board knowledge in chat: before a message goes out, pull the board's
// best-matching saved passages and slip them in as a system note just ahead
// of the person's turn, numbered so the reply can cite [1], [2]. The agent
// chat does this by itself, with no switch (clearOnly: only passages that
// share words with the question, so an unrelated board adds nothing).

import { researchApi } from './researchApi.js';

/**
 * @returns {Promise<{ msgs: Array, sources: Array }>} msgs unchanged and no
 *   sources when the toggle is off, nothing matches or the lookup fails.
 */
export async function withBoardKnowledge(payloadMsgs, question, { enabled, workspaceId, clearOnly = false, signal, timeoutMs = 0 } = {}) {
  const text = String(question || '').trim();
  if (!enabled || !text || !payloadMsgs.length) return { msgs: payloadMsgs, sources: [] };
  // The lookup must never hold a message up: Stop cancels it, and with a
  // timeout a slow lookup gives up and the message goes without it.
  const { signal: lookupSignal, done } = lookupSignalFor(signal, timeoutMs);
  try {
    const data = await researchApi.query({ query: text, k: 6, asPrompt: true, clearOnly, workspaceId, signal: lookupSignal });
    if (!data?.prompt) return { msgs: payloadMsgs, sources: [] };
    const head = payloadMsgs.slice(0, -1);
    const last = payloadMsgs[payloadMsgs.length - 1];
    return { msgs: [...head, { from: 'system', text: data.prompt }, last], sources: data.sources || [] };
  } catch {
    return { msgs: payloadMsgs, sources: [] };
  } finally {
    done();
  }
}

/** One signal that fires on the caller's Stop or after timeoutMs, whichever comes first. */
function lookupSignalFor(signal, timeoutMs) {
  if (!timeoutMs) return { signal, done: () => {} };
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener?.('abort', stop, { once: true });
  const timer = setTimeout(stop, timeoutMs);
  return {
    signal: controller.signal,
    done: () => { clearTimeout(timer); signal?.removeEventListener?.('abort', stop); },
  };
}

/**
 * Only the sources a reply actually cites. The board's passages ride along on
 * every message, and the agent is told to leave out the ones that do not help,
 * so a source the reply never cites as [n] is not one of its sources.
 */
export function citedSources(replyText, sources) {
  if (!Array.isArray(sources) || !sources.length) return [];
  const cited = new Set();
  for (const group of String(replyText || '').matchAll(/\[(\d+(?:\s*[,\u2013-]\s*\d+)*)\]/g)) {
    for (const n of group[1].split(/[^\d]+/)) if (n) cited.add(Number(n));
  }
  return sources.filter((s) => cited.has(Number(s.n)));
}
