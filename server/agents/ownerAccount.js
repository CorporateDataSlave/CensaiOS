// Whether the person talking to a family agent is this computer's owner
// (the admin account), which decides whose Censai answers: the owner's own,
// or the neutral one every other account gets (familyOverrides.js).
import pool from '../db.js';
import { userRole } from '../security/systemAdmin.js';
import { createLogger } from '../logger.js';
import { safeErrorCode } from '../security/errorCode.js';

const log = createLogger('agents');

/**
 * True only for the owner account. No account, an unknown account or a
 * database error all give false, so a doubt always means the neutral Censai.
 */
export async function isOwnerAccount(userId, { db = pool } = {}) {
  const id = Number(userId);
  if (!Number.isInteger(id) || id <= 0) return false;
  try {
    return (await userRole(id, { db })) === 'admin';
  } catch (err) {
    log.warn('owner check failed; using the neutral family prompts', { code: safeErrorCode(err) });
    return false;
  }
}
