// The background worker process: `npm run start:worker` (or `node server/worker.js`).
//
// Runs the queue workers (agent tasks, schedules, wake-ups and the rest of
// QUEUE_WORKERS in server/boot/backgroundWorkers.js) without a web port, so a
// long or stuck agent job cannot slow the board down. Start the web process
// with CENSAI_WORKERS=separate so it leaves these workers to this one; the web
// process then reads this one's heartbeat for /api/health and /api/ready.
//
// Same .env as the web process. Run exactly one of these per database: the
// workers claim jobs safely, but some of them (the scheduler's catch-up, the
// merge-bot) expect to be alone.

import 'dotenv/config';
import pool from './db.js';
import { createLogger } from './logger.js';
import { safeErrorCode } from './security/errorCode.js';
import { installConsoleCapture } from './appLog/consoleCapture.js';
import { installCrashGuard } from './boot/crashGuard.js';
import { checkDb } from './boot/database.js';
import { startLogCleanup } from './logRetention.js';
import { initializeDynamicTools, initializeMcpTools, shutdownMcpTools } from './tools.js';
import { startQueueWorkers, workersRunElsewhere } from './boot/backgroundWorkers.js';
import { startHeartbeat } from './observability/processHeartbeat.js';
import { startObservability } from './observability/index.js';
import { dbReady } from './dbState.js';
import { getTaskWorkerStatus } from './taskWorker.js';
import { getSchedulerWorkerStatus } from './schedulerWorker.js';
import { getAgentWakeupWorkerStatus } from './agent-wakeups/worker.js';

const log = createLogger('worker-process');

/** What this process's workers say, written into each heartbeat. */
export function workerReport() {
  return {
    taskWorker: getTaskWorkerStatus(),
    schedulerWorker: getSchedulerWorkerStatus(),
    agentWakeupWorker: getAgentWakeupWorkerStatus(),
  };
}

export async function startWorkerProcess() {
  installConsoleCapture();
  // Healthy while the database answers now, not only while no pool error was seen.
  const isHealthy = async () => dbReady() && Boolean(await pool.query('SELECT 1'));
  const observability = startObservability({ role: 'worker', isHealthy });
  installCrashGuard({ role: 'worker' });

  // Refuse to start unless the web process was told the same thing: two
  // processes running the scheduler or the merge-bot would double their runs.
  if (!workersRunElsewhere()) {
    log.error('worker process not started: set CENSAI_WORKERS=separate for both the web process and this one (docs/OBSERVABILITY.md)');
    await observability.flush();
    process.exitCode = 1;
    return false;
  }

  await checkDb();
  // Agent jobs call tools, so this process loads them like the web process does.
  await initializeDynamicTools();
  await initializeMcpTools();

  startLogCleanup();
  const started = startQueueWorkers();
  const stopBeat = startHeartbeat(pool, {
    role: 'worker',
    report: workerReport,
    onError: (err) => log.warn('heartbeat not written', { code: safeErrorCode(err) }),
  });
  log.info('background worker process started', { workers: started.length });

  const shutdown = async (signal) => {
    log.info('worker process stopping', { signal });
    stopBeat();
    shutdownMcpTools();
    await observability.flush();
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  return true;
}

if (process.env.NODE_ENV !== 'test') {
  startWorkerProcess().catch((err) => {
    log.error('worker process could not start', { code: safeErrorCode(err) });
    process.exitCode = 1;
  });
}
