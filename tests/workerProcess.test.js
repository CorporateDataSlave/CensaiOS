// Background workers in their own process: CENSAI_WORKERS=separate leaves the
// queue workers to server/worker.js, which writes a heartbeat the web process
// reads for /api/health and /api/ready (docker/103-process-heartbeats.sql).
import { jest } from '@jest/globals';
import { workerMode, workersRunElsewhere, startQueueWorkers, QUEUE_WORKERS } from '../server/boot/backgroundWorkers.js';
import { writeHeartbeat, readHeartbeat, workerPartsFromHeartbeat, STALE_MS } from '../server/observability/processHeartbeat.js';

async function reachableDatabaseUrl() {
  const candidate = process.env.E2E_DATABASE_URL || '';
  if (!candidate) return '';
  const { default: pg } = await import('pg');
  const client = new pg.Client({ connectionString: candidate, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query('SELECT 1');
    return candidate;
  } catch {
    return ''; // quiet: no database on this runner, so the made-up one answers
  } finally {
    await client.end().catch(() => {}); // quiet: it never connected
  }
}

// Answers the three statements processHeartbeat.js sends, the way Postgres does.
function madeUpDb() {
  const rows = new Map();
  return {
    async query(sql, params = []) {
      if (/CREATE TABLE/.test(sql)) return { rows: [] };
      if (/INSERT INTO censai_process_heartbeats/.test(sql)) {
        const [role, pid, startedAt, report] = params;
        rows.set(role, { role, pid, started_at: startedAt, beat_at: new Date(), report: JSON.parse(report) });
        return { rows: [] };
      }
      const row = rows.get(params[0]);
      return { rows: row ? [{ ...row, age_ms: String(Date.now() - row.beat_at.getTime()) }] : [] };
    },
  };
}

const realUrl = await reachableDatabaseUrl();

describe('where the background workers run', () => {
  it('stays in the web process unless CENSAI_WORKERS says separate', () => {
    expect(workerMode({})).toBe('inline');
    expect(workerMode({ CENSAI_WORKERS: 'inline' })).toBe('inline');
    expect(workerMode({ CENSAI_WORKERS: 'nonsense' })).toBe('inline');
    expect(workerMode({ CENSAI_WORKERS: ' Separate ' })).toBe('separate');
    expect(workersRunElsewhere({ CENSAI_WORKERS: 'separate' })).toBe(true);
  });

  it('moves only workers that talk through the database', () => {
    const names = QUEUE_WORKERS.map(([name]) => name);
    expect(names).toEqual(expect.arrayContaining(['task worker', 'scheduler', 'agent wake-ups']));
    // These share the web process's memory (live board updates, Stop buttons).
    for (const stays of ['agent card runs', 'Kraken feeder', 'plans', 'Legions']) expect(names).not.toContain(stays);
  });

  it('starts the rest when one worker fails to start', () => {
    const later = jest.fn();
    const started = startQueueWorkers([
      ['broken', () => { throw new Error('no'); }],
      ['rejects', () => Promise.reject(new Error('no'))],
      ['fine', later],
    ]);
    expect(later).toHaveBeenCalled();
    expect(started).toEqual(['rejects', 'fine']);
  });
});

describe('the web process reads the worker heartbeat', () => {
  const report = {
    taskWorker: { ready: true, running: true, activeCount: 1, degraded: false, degradedReason: null },
    schedulerWorker: { ready: true, running: true },
    agentWakeupWorker: { ready: true, running: true },
  };

  it('a fresh beat shows what the worker reported', () => {
    const parts = workerPartsFromHeartbeat({ age_ms: 2000, beat_at: 'then', report });
    expect(parts.taskWorker).toMatchObject({ ready: true, running: true, activeCount: 1, process: 'worker' });
    expect(parts.schedulerWorker.ready).toBe(true);
  });

  it('a stale or missing beat shows each worker as not running, with the reason in words', () => {
    for (const beat of [null, { age_ms: STALE_MS + 1, report }]) {
      const parts = workerPartsFromHeartbeat(beat);
      expect(parts.taskWorker).toMatchObject({ ready: false, running: false, degraded: true, degradedReason: 'worker_process_not_running' });
      expect(parts.taskWorker.message).toMatch(/npm run start:worker/);
    }
  });

  it('no database: says so instead of blaming the worker', () => {
    expect(workerPartsFromHeartbeat({ age_ms: 1, report }, { databaseConnected: false }).taskWorker.degradedReason).toBe('database_unavailable');
  });
});

describe(`heartbeat rows (${realUrl ? 'real Postgres' : 'made-up database'})`, () => {
  let db;
  let client;
  const schema = `heartbeat_test_${process.pid}_${Date.now()}`;

  beforeAll(async () => {
    if (!realUrl) { db = madeUpDb(); return; }
    const { default: pg } = await import('pg');
    client = new pg.Client({ connectionString: realUrl });
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query(`SET search_path TO ${schema}`);
    db = client;
  });

  afterAll(async () => {
    if (!client) return;
    await client.query(`DROP SCHEMA ${schema} CASCADE`);
    await client.end();
  });

  it('writes the beat and reads it back with its age; the next beat replaces it', async () => {
    const startedAt = new Date();
    await writeHeartbeat(db, { role: 'worker', pid: 101, startedAt, report: { taskWorker: { running: true } } });
    await writeHeartbeat(db, { role: 'worker', pid: 102, startedAt, report: { taskWorker: { running: false } } });
    const beat = await readHeartbeat(db, 'worker');
    expect(beat).toMatchObject({ role: 'worker', pid: 102, report: { taskWorker: { running: false } } });
    expect(beat.age_ms).toBeGreaterThanOrEqual(0);
    expect(beat.age_ms).toBeLessThan(5000);
    expect(await readHeartbeat(db, 'nobody')).toBeNull();
  });
});
