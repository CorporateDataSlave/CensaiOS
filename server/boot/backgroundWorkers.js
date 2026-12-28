// Which background workers run where.
//
// By default (CENSAI_WORKERS unset or "inline") the web process runs them all,
// as it always has. With CENSAI_WORKERS=separate the web process leaves the
// queue workers below to their own process (`npm run start:worker`,
// server/worker.js), so a runaway agent job or a slow scheduled task cannot
// slow down the board for everyone, and the two can be restarted, sized and
// watched apart.
//
// Only workers that talk to the rest of the app through the database move.
// These stay with the web process because they share its memory: agent card
// runs (they push live updates to open boards over its websockets), Censai's
// plans, the Kraken feeder that starts them, and Legions (their Stop buttons
// reach the run in memory), dev server previews, the Open anywhere and agent
// endpoint ports, and the relay link.
//
// Known limit: a background agent job that hands work to Censai's plan tool
// starts that plan in the worker process. Stop still works (it is written to
// the database and the plan's next save is refused), but the job in hand
// finishes its current step first.

import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';
import { startTaskWorker } from '../taskWorker.js';
import { startSchedulerWorker } from '../schedulerWorker.js';
import { startIdeaFoundryWorker } from '../skillSets/worker.js';
import { startAgentWakeupWorker } from '../agent-wakeups/worker.js';
import { startOsvMirrorWorker } from '../osvMirror/worker.js';
import { startWorkflowTriggerWorker } from '../workflows/triggers.js';
import { startAuctionWatcherWorker } from '../auctionWatcher/worker.js';
import { startMergeBotWorker } from '../mergeBot/worker.js';

const log = createLogger('background-workers');

export const WORKER_MODES = Object.freeze({ INLINE: 'inline', SEPARATE: 'separate' });

/** "separate" when CENSAI_WORKERS says so; anything else keeps them in the web process. */
export function workerMode(env = process.env) {
  const value = String(env.CENSAI_WORKERS || '').trim().toLowerCase();
  return value === WORKER_MODES.SEPARATE ? WORKER_MODES.SEPARATE : WORKER_MODES.INLINE;
}

export function workersRunElsewhere(env = process.env) {
  return workerMode(env) === WORKER_MODES.SEPARATE;
}

/** The queue workers, by name, in the order they start. */
export const QUEUE_WORKERS = Object.freeze([
  ['task worker', () => startTaskWorker()],
  ['scheduler', () => startSchedulerWorker()],
  ['agent wake-ups', () => startAgentWakeupWorker()],
  ['vulnerability mirror', () => startOsvMirrorWorker()],
  ['workflow triggers', () => startWorkflowTriggerWorker()],
  ['Idea Foundry', () => startIdeaFoundryWorker()],
  ['auction watcher', () => startAuctionWatcherWorker()],
  ['merge-bot', () => startMergeBotWorker()],
  ['coding job catch-up', () => import('../github/agentTaskReconcile.js').then((jobs) => jobs.startAgentTaskReconciler())],
]);

/**
 * Start every queue worker. One that fails to start is logged and the rest
 * still start. Returns the names that started.
 */
export function startQueueWorkers(workers = QUEUE_WORKERS) {
  const started = [];
  for (const [name, start] of workers) {
    try {
      const result = start();
      if (result && typeof result.catch === 'function') {
        result.catch((err) => log.warn('a background worker did not start', { worker: name, code: safeErrorCode(err) }));
      }
      started.push(name);
    } catch (err) {
      log.warn('a background worker did not start', { worker: name, code: safeErrorCode(err) });
    }
  }
  return started;
}
