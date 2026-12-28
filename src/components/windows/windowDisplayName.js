import { WINDOW_MANIFEST_BY_KIND, WINDOW_MANIFEST_BY_CANVAS_TYPE } from '../../lib/windowManifest.js';
import { resolveHeaderMeta } from '../../lib/windowHeader.js';

/**
 * The name a person knows a window by, for the "opening" and "stopped"
 * screens: the window's own title, then its manifest title, then a plain
 * "this window". Never the internal kind name ("agentDesigner").
 */
export function windowDisplayName(win, type) {
  const own = typeof win?.title === 'string' ? win.title.trim() : '';
  if (own) return own;
  const manifest = WINDOW_MANIFEST_BY_KIND[win?.kind] || WINDOW_MANIFEST_BY_CANVAS_TYPE[type] || WINDOW_MANIFEST_BY_KIND[type];
  return resolveHeaderMeta(manifest).title || 'this window';
}

// The browser could not download the window's code: usually the app was just
// updated (the old file is gone) or the connection dropped. Trying again in
// place cannot help, because React keeps the failed download; a reload can.
const DOWNLOAD_FAILED = /dynamically imported module|importing a module script failed|loading (css )?chunk|error loading dynamically|unable to preload/i;

export function isDownloadFailure(error) {
  return DOWNLOAD_FAILED.test(String(error?.message || error || ''));
}
