// Uptime: a "still alive" ping to a heartbeat monitor (Healthchecks.io,
// Better Stack heartbeats, Uptime Kuma push monitors, Cronitor...). The
// monitor alerts when the pings stop, which catches what an outside check of
// /api/ready cannot: the background worker process, which has no web port.
//
// Off unless UPTIME_PING_URL (web process) or WORKER_UPTIME_PING_URL (worker
// process) is set. A ping goes only while the process's own check says it is
// healthy, so a process that is up but cannot reach its database goes quiet
// and the monitor alerts. UPTIME_PING_SECONDS sets the gap (default 60).

export function createUptimePinger({
  url,
  intervalSeconds = 60,
  isHealthy = async () => true,
  fetchImpl = globalThis.fetch,
} = {}) {
  let target;
  try { target = new URL(String(url || '')); } catch { return null; } // quiet: no address, no pings
  if (!/^https?:$/.test(target.protocol)) return null;
  const gapMs = Math.max(10, Number(intervalSeconds) || 60) * 1000;
  const stats = { pings: 0, skipped: 0, failed: 0, lastPingAt: null };
  let timer = null;

  async function tick() {
    let healthy;
    try { healthy = Boolean(await isHealthy()); } catch { healthy = false; } // quiet: an unhealthy process simply does not ping
    if (!healthy) { stats.skipped += 1; return false; }
    try {
      const res = await fetchImpl(target.href, { method: 'GET', signal: AbortSignal.timeout(10_000) });
      if (!res?.ok) { stats.failed += 1; return false; }
      stats.pings += 1;
      stats.lastPingAt = new Date().toISOString();
      return true;
    } catch { /* quiet: counted below; the monitor itself alerts when pings stop */
      stats.failed += 1;
      return false;
    }
  }

  return {
    targetHost: target.host,
    tick,
    start() {
      if (timer) return;
      tick();
      timer = setInterval(tick, gapMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
    stats: () => ({ ...stats }),
  };
}
