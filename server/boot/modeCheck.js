// Refuses to start censaiOS in a mode that would open this computer to
// strangers by mistake. Called first thing in startServer (lifecycle.js).
//
// 1. An unknown mode name (CENSAI_MODE=cloud, a typo) stops the start. The
//    app would run locked down (runtimeMode.js), but the owner would not know
//    why their terminal or files were gone.
// 2. Desktop mode on a public https address stops the start. Desktop mode
//    lets anyone sign up, makes the first account the owner and turns the
//    terminal and files on. A public server's .env copied from .env.example
//    carries CENSAI_MODE=local_desktop, which beats the public compose file's
//    own HOMEBASE_MODE. A shared box that switched its files off
//    (CENSAI_LOCAL_FILES=off, scripts/home-server.sh) is left alone, and
//    CENSAI_DESKTOP_ON_PUBLIC_ADDRESS=1 says "I meant it".
import { getRuntimeMode, localFilesSwitchedOff, RUNTIME_MODES, unknownRuntimeMode } from '../middleware/runtimeMode.js';
import { hostIsReachableByAnyone } from '../shareLinks/boardDoorRules.js';

// An https address anyone on the internet can open. A home network or
// name (192.168.x.x, nas.home.arpa, a bare machine name) is not one.
function publicHttpsOrigin(value) {
  let url;
  try { url = new URL(String(value || '').trim()); } catch { return null; }
  if (url.protocol !== 'https:') return null;
  return hostIsReachableByAnyone(url.host) ? url.origin : null;
}

export class UnsafeRuntimeModeError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'UnsafeRuntimeModeError';
    this.code = code;
  }
}

/** Throws UnsafeRuntimeModeError when this start should not go ahead. */
export function assertSafeRuntimeMode(env = process.env) {
  const unknown = unknownRuntimeMode(env);
  if (unknown) {
    throw new UnsafeRuntimeModeError(
      `CENSAI_MODE (or HOMEBASE_MODE) is "${unknown}", which is not a mode censaiOS knows. `
      + 'Use local_desktop, private_server or cloud_saas.',
      'RUNTIME_MODE_UNKNOWN',
    );
  }
  if (getRuntimeMode(env) !== RUNTIME_MODES.LOCAL_DESKTOP) return;
  const origin = publicHttpsOrigin(env.APP_ORIGIN);
  if (!origin || localFilesSwitchedOff(env)) return;
  if (['1', 'true', 'yes', 'on'].includes(String(env.CENSAI_DESKTOP_ON_PUBLIC_ADDRESS || '').trim().toLowerCase())) return;
  throw new UnsafeRuntimeModeError(
    `censaiOS is set to desktop mode (local_desktop) but its address is ${origin}. `
    + 'Desktop mode lets anyone sign up and opens this computer\'s terminal and files to its first account. '
    + 'On a public server set CENSAI_MODE=cloud_saas (or remove CENSAI_MODE from .env). '
    + 'If this really is your own computer, set CENSAI_DESKTOP_ON_PUBLIC_ADDRESS=1.',
    'RUNTIME_MODE_DESKTOP_ON_PUBLIC_ADDRESS',
  );
}
