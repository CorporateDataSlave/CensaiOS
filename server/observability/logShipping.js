// Off-box logs: every log line (createLogger lines, captured console output,
// the board's own errors) is also sent, in batches, to a log service over
// HTTPS as one JSON object per line (NDJSON). Works with any service that
// takes JSON lines on an HTTP endpoint (Better Stack, Axiom, Grafana Loki via
// a JSON gateway, Vector, Fluent Bit's http input, your own collector).
//
// Off unless LOG_SHIP_URL is set. LOG_SHIP_TOKEN, when set, goes as a Bearer
// token. LOG_SHIP_LEVEL (default info) picks the lowest level sent. Lines are
// scrubbed the same way the local log file is, and the queue is bounded so a
// service that is down never fills the server's memory.

import { scrubText } from '../selfFix/scrubText.js';
import { redact } from '../logger.js';

const LEVELS = { fatal: -1, error: 0, warn: 1, info: 2, debug: 3, trace: 4 };
const MAX_QUEUE = 5000;
const BATCH = 500;

/** One record as the line sent off the box: scrubbed, with the process role and host label. */
export function shippedLine(record, { role, host } = {}) {
  const out = {
    time: record.time || new Date().toISOString(),
    level: record.level || 'info',
    namespace: scrubText(record.namespace || 'app', 100),
    message: scrubText(record.message, 4000),
    role,
    ...(host ? { host } : {}),
  };
  if (record.meta !== undefined) {
    try {
      out.meta = JSON.parse(scrubText(JSON.stringify(redact(record.meta)), 8000));
    } catch { /* quiet: a meta that will not turn into JSON is replaced, not dropped */
      out.meta = '[unreadable]';
    }
  }
  return JSON.stringify(out);
}

export function createLogShipper({
  url,
  token,
  level = 'info',
  role = 'web',
  host,
  intervalMs = 5000,
  fetchImpl = globalThis.fetch,
} = {}) {
  let target;
  try { target = new URL(String(url || '')); } catch { return null; } // quiet: no address, no shipping
  if (!/^https?:$/.test(target.protocol)) return null;
  const minLevel = LEVELS[String(level).toLowerCase()] ?? LEVELS.info;
  const queue = [];
  const stats = { shipped: 0, dropped: 0, failedBatches: 0, lastFailureAt: null };
  let sending = null;
  let timer = null;

  function add(record) {
    const lvl = LEVELS[record?.level] ?? LEVELS.info;
    if (lvl > minLevel) return;
    let line;
    try { line = shippedLine(record, { role, host }); } catch { stats.dropped += 1; return; } // counted in stats
    queue.push(line);
    if (queue.length > MAX_QUEUE) { queue.shift(); stats.dropped += 1; }
    if (queue.length >= BATCH) flush();
  }

  async function sendBatch(lines) {
    const headers = { 'Content-Type': 'application/x-ndjson' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetchImpl(target.href, {
      method: 'POST',
      headers,
      body: `${lines.join('\n')}\n`,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res?.ok) throw Object.assign(new Error('log service refused the batch'), { code: `http_${res?.status}` });
  }

  /** Send what is queued now. A batch that fails goes back on the queue for the next try. */
  function flush() {
    if (sending) return sending;
    if (!queue.length) return Promise.resolve();
    const lines = queue.splice(0, BATCH);
    sending = sendBatch(lines)
      .then(() => { stats.shipped += lines.length; })
      .catch(() => {
        stats.failedBatches += 1;
        stats.lastFailureAt = new Date().toISOString();
        const room = MAX_QUEUE - queue.length;
        if (room > 0) queue.unshift(...lines.slice(-room));
        stats.dropped += Math.max(0, lines.length - Math.max(room, 0));
      })
      .finally(() => { sending = null; });
    return sending;
  }

  return {
    targetHost: target.host,
    add,
    flush,
    start() {
      if (!timer) { timer = setInterval(flush, intervalMs); timer.unref?.(); }
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      return flush();
    },
    stats: () => ({ ...stats, queued: queue.length }),
  };
}
