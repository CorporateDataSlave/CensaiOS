// Process heartbeats (docker/103-process-heartbeats.sql). When the background
// workers run in their own process, that process writes what its workers
// report every BEAT_MS, and the web process reads it back for its health
// answer instead of asking workers it no longer runs.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL_PATH = path.resolve(here, '../../docker/103-process-heartbeats.sql');
export const BEAT_MS = 15_000;
export const STALE_MS = 60_000;

// The table is made the first time it is needed on each database, so an
// install from before this file gets it without a step at start.
const made = new WeakMap();
function tableReady(db) {
  if (!made.has(db)) {
    made.set(db, fs.promises.readFile(SQL_PATH, 'utf8').then((sql) => db.query(sql)).catch((error) => {
      made.delete(db);
      throw error;
    }));
  }
  return made.get(db);
}

export async function writeHeartbeat(db, { role, pid = process.pid, startedAt, report = {} }) {
  await tableReady(db);
  await db.query(
    `INSERT INTO censai_process_heartbeats (role, pid, started_at, beat_at, report)
     VALUES ($1, $2, $3, NOW(), $4::jsonb)
     ON CONFLICT (role) DO UPDATE SET pid = EXCLUDED.pid, started_at = EXCLUDED.started_at,
       beat_at = NOW(), report = EXCLUDED.report`,
    [role, pid, startedAt, JSON.stringify(report)],
  );
}

/** The last beat of `role`, with its age in ms (by the database's clock), or null. */
export async function readHeartbeat(db, role) {
  await tableReady(db);
  const { rows } = await db.query(
    `SELECT role, pid, started_at, beat_at, report,
            (EXTRACT(EPOCH FROM (NOW() - beat_at)) * 1000)::bigint AS age_ms
       FROM censai_process_heartbeats WHERE role = $1`,
    [role],
  );
  const row = rows[0];
  return row ? { ...row, age_ms: Number(row.age_ms) } : null;
}

/** Start beating every BEAT_MS. `report` is called each time for what to write. Returns stop(). */
export function startHeartbeat(db, { role, report = () => ({}), onError = () => {}, everyMs = BEAT_MS }) {
  const startedAt = new Date();
  const beat = async () => {
    try {
      await writeHeartbeat(db, { role, startedAt, report: await report() });
    } catch (error) {
      onError(error);
    }
  };
  beat();
  const timer = setInterval(beat, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

const WORKER_PARTS = ['taskWorker', 'schedulerWorker', 'agentWakeupWorker'];

function silentPart(reason, message) {
  return { ready: false, running: false, degraded: true, degradedReason: reason, message };
}

/**
 * The worker parts of the health answer, read from the worker process's last
 * beat. A beat older than STALE_MS (or none) marks each part not running.
 */
export function workerPartsFromHeartbeat(beat, { databaseConnected = true, staleMs = STALE_MS } = {}) {
  const out = {};
  if (!databaseConnected) {
    for (const part of WORKER_PARTS) out[part] = silentPart('database_unavailable', 'Background workers: the database is not answering');
    return out;
  }
  const fresh = beat && Number.isFinite(beat.age_ms) && beat.age_ms <= staleMs;
  for (const part of WORKER_PARTS) {
    if (!fresh) {
      out[part] = silentPart(
        'worker_process_not_running',
        beat
          ? `Background worker process: no heartbeat for ${Math.round(beat.age_ms / 1000)}s (start it with npm run start:worker)`
          : 'Background worker process: has not started (start it with npm run start:worker)',
      );
      continue;
    }
    const reported = beat.report?.[part];
    out[part] = reported && typeof reported === 'object'
      ? { ...reported, process: 'worker', lastBeatAt: beat.beat_at }
      : silentPart('worker_not_reported', 'Background worker process: did not report this worker');
  }
  return out;
}
