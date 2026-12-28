import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { httpMiddleware } from './server/httpTelemetry.js';
import { installCrashGuard } from './server/boot/crashGuard.js';
import { startObservability } from './server/observability/index.js';
import { getSystemStatus } from './server/health.js';
import { installConsoleCapture } from './server/appLog/consoleCapture.js';
import { 
  setupMiddleware, 
  mountRouters, 
  setupProductionServing, 
  startServer as bootStartServer 
} from './server/boot/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

// Crash evidence (server/boot/crashGuard.js) and, when configured, error
// tracking, off-box logs and uptime pings (server/observability/). Skipped
// under NODE_ENV=test so suites that intentionally trigger rejections keep working.
if (process.env.NODE_ENV !== 'test') {
  // Plain console output goes to the same file (server/appLog/).
  installConsoleCapture();
  startObservability({ role: 'web', isHealthy: async () => (await getSystemStatus()).ok });
  installCrashGuard({ role: 'web' });
}

// Observe-only request telemetry (powers the `http` section of
// /api/system/status). First so it sees every response, including 404s.
app.use(httpMiddleware);

// ─── AI-First Boot Sequence ──────────────────────────────────────────
setupMiddleware(app);
mountRouters(app);
setupProductionServing(app, __dirname);

// ─── Start Server ────────────────────────────────────────────────────
async function startServer(options = {}) {
  return bootStartServer(app, options);
}

if (process.env.NODE_ENV !== 'test') {
  startServer();
}

export { app, startServer };
