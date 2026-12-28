// Running censaiOS as a service: error tracking, off-box logs and uptime
// pings, each off until its address is set (docs/OBSERVABILITY.md).
//
//   ERROR_TRACKING_DSN (or SENTRY_DSN)   crashes and error lines -> Sentry-compatible service
//   LOG_SHIP_URL [+ LOG_SHIP_TOKEN]      every log line, as JSON lines -> a log service
//   UPTIME_PING_URL / WORKER_UPTIME_PING_URL   "still alive" pings -> a heartbeat monitor
//
// startObservability() is called once per process, by server.js (role "web")
// and server/worker.js (role "worker").

import { createLogger, onLogRecord } from '../logger.js';
import { createErrorTracker } from './errorTracking.js';
import { createLogShipper } from './logShipping.js';
import { createUptimePinger } from './uptimePing.js';

const log = createLogger('observability');

let current = null;

function pingUrlFor(role, env) {
  return role === 'worker' ? env.WORKER_UPTIME_PING_URL : env.UPTIME_PING_URL;
}

export function startObservability({ role = 'web', env = process.env, isHealthy, fetchImpl } = {}) {
  if (current) return current;
  const tracker = createErrorTracker({
    dsn: env.ERROR_TRACKING_DSN || env.SENTRY_DSN,
    role,
    environment: env.ERROR_TRACKING_ENVIRONMENT || env.NODE_ENV || 'development',
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const shipper = createLogShipper({
    url: env.LOG_SHIP_URL,
    token: env.LOG_SHIP_TOKEN,
    level: env.LOG_SHIP_LEVEL || 'info',
    role,
    host: env.LOG_SHIP_HOST_LABEL || undefined,
    ...(fetchImpl ? { fetchImpl } : {}),
  });
  const pinger = createUptimePinger({
    url: pingUrlFor(role, env),
    intervalSeconds: env.UPTIME_PING_SECONDS,
    ...(isHealthy ? { isHealthy } : {}),
    ...(fetchImpl ? { fetchImpl } : {}),
  });

  const unsubscribe = [];
  if (tracker) {
    unsubscribe.push(onLogRecord((record) => {
      if (record.level === 'error' || record.level === 'fatal') tracker.captureLogRecord(record);
    }));
  }
  if (shipper) {
    unsubscribe.push(onLogRecord((record) => shipper.add(record)));
    shipper.start();
  }
  pinger?.start();

  log.info('service watch', {
    role,
    errorTracking: tracker ? tracker.endpointHost : 'off',
    logShipping: shipper ? shipper.targetHost : 'off',
    uptimePing: pinger ? pinger.targetHost : 'off',
  });
  if ((env.ERROR_TRACKING_DSN || env.SENTRY_DSN) && !tracker) log.warn('error tracking is off: ERROR_TRACKING_DSN is not a DSN like https://key@host/project');
  if (env.LOG_SHIP_URL && !shipper) log.warn('log shipping is off: LOG_SHIP_URL is not an http(s) address');

  current = {
    role,
    /** A crash: send it and the last log lines, waiting at most `ms` before the process exits. */
    async captureFatal(kind, err, ms = 2000) {
      const waits = [];
      if (tracker) waits.push(tracker.captureError(err, { kind, level: 'fatal' }));
      if (shipper) {
        shipper.add({ level: 'fatal', namespace: 'process', message: kind, meta: { code: err?.code ? String(err.code) : null } });
        waits.push(shipper.flush());
      }
      if (tracker) waits.push(tracker.flush(ms));
      await Promise.race([Promise.allSettled(waits), new Promise((r) => setTimeout(r, ms).unref?.())]);
    },
    /** Send what is still queued (at shutdown). */
    async flush(ms = 2000) {
      await Promise.race([
        Promise.allSettled([shipper?.flush(), tracker?.flush(ms)]),
        new Promise((r) => setTimeout(r, ms).unref?.()),
      ]);
    },
    stop() {
      for (const off of unsubscribe) off();
      pinger?.stop();
      return shipper?.stop();
    },
    status() {
      return {
        errorTracking: tracker ? { on: true, host: tracker.endpointHost, ...tracker.stats() } : { on: false },
        logShipping: shipper ? { on: true, host: shipper.targetHost, ...shipper.stats() } : { on: false },
        uptimePing: pinger ? { on: true, host: pinger.targetHost, ...pinger.stats() } : { on: false },
      };
    },
  };
  return current;
}

/** What is on and how it is going, for the owner's health detail. Null before start. */
export function getObservabilityStatus() {
  return current ? { role: current.role, ...current.status() } : null;
}

/** The running instance, or null (crash handlers use it if it is there). */
export function getObservability() {
  return current;
}

/** For tests: forget the running instance. */
export function resetObservabilityForTests() {
  current?.stop();
  current = null;
}
