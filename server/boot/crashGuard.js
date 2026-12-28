// Crash evidence for a censaiOS process (the web server and the worker).
//
// `node --watch` clears the terminal on restart, wiping the fatal error with
// it, so fatal process errors are written synchronously to the daily JSONL
// log first. Then, when error tracking or log shipping is on, the crash is
// sent off the box (waiting at most two seconds) before the process exits.

import fs from 'node:fs';
import path from 'node:path';
import { recordCrashSync } from '../selfFix/index.js';
import { getLogFilePath } from '../logRetention.js';
import { scrubText } from '../selfFix/scrubText.js';
import { getObservability } from '../observability/index.js';

function crashLogPath() {
  try {
    return getLogFilePath(new Date());
  } catch { /* quiet: no log folder means the console line below is all there is */
    return null;
  }
}

export function persistFatal(kind, err, { role = 'web' } = {}) {
  try {
    const file = crashLogPath();
    if (!file) return;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const record = {
      time: new Date().toISOString(),
      level: 'fatal',
      namespace: 'process',
      message: kind,
      meta: { role, message: scrubText(err?.message || String(err)), stack: err?.stack ? scrubText(err.stack, 6000) : null },
    };
    fs.appendFileSync(file, `${JSON.stringify(record)}\n`);
    // Self-fix turns this crash into an error report at the next start.
    recordCrashSync(kind, err);
  } catch { /* quiet: crash logging must never throw while the process is going down */ }
}

let exiting = false;

async function die(kind, err, role, exit) {
  persistFatal(kind, err, { role });
  process.stderr.write(`${err?.stack || err}\n`);
  if (exiting) return;
  exiting = true;
  try {
    await getObservability()?.captureFatal(kind, err);
  } finally {
    exit(1);
  }
}

/** Install the uncaughtException / unhandledRejection handlers for this process. */
export function installCrashGuard({ role = 'web', exit = (code) => process.exit(code) } = {}) {
  process.on('uncaughtException', (err) => { die('uncaughtException', err, role, exit); });
  process.on('unhandledRejection', (reason) => {
    die('unhandledRejection', reason instanceof Error ? reason : new Error(String(reason)), role, exit);
  });
}
