// Gives the shared Censai row the neutral prompt every account gets
// (docker/102-neutral-censai-row.sql). Runs on every start: the file only
// replaces the exact seeded owner prompt and the old role label, so a row that
// was already fixed, or changed by hand, is left as it is.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';

const log = createLogger('agents');

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL_PATH = path.resolve(here, '../../docker/102-neutral-censai-row.sql');

/**
 * A failure here must not keep the database offline for everything else, so
 * it is logged and the start goes on. Chat and share links never read this
 * row's prompt for Censai, so only the agent list could still show it.
 */
export async function ensureNeutralCensaiRow(db) {
  try {
    await db.query(await fs.promises.readFile(SQL_PATH, 'utf8'));
    return true;
  } catch (err) {
    log.warn('shared Censai row not made neutral this start', { code: safeErrorCode(err) });
    return false;
  }
}
