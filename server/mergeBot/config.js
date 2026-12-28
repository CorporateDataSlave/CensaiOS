// Switches for the merge bot. The token is read from the environment only.
// Dry-run stays on until MERGE_BOT_DRY_RUN is set to 0, false, or off.

export function mergeBotConfig(env = process.env) {
  const dry = String(env.MERGE_BOT_DRY_RUN ?? '').trim().toLowerCase();
  const interval = Number(env.MERGE_BOT_INTERVAL_MS);
  const checkName = String(env.MERGE_BOT_CI_CHECK || 'ci (22.x)').trim();
  const base = String(env.MERGE_BOT_BASE || 'master').trim();
  const settle = Number(env.MERGE_BOT_CLAIM_SETTLE_MS);
  return {
    enabled: String(env.MERGE_BOT_ENABLED || '').trim() === '1',
    dryRun: !(dry === '0' || dry === 'false' || dry === 'off'),
    token: String(env.MERGE_BOT_GITHUB_TOKEN || '').trim(),
    repo: String(env.MERGE_BOT_REPO || env.GITHUB_REPOSITORY || '').trim(),
    publicKey: String(env.MERGE_BOT_GATEKEEPER_PUBKEY || '').trim(),
    checkName: checkName || 'ci (22.x)',
    intervalMs: Number.isFinite(interval) && interval >= 60_000 ? interval : 15 * 60_000,
    // The branch pull requests merge into. A second repo may call it main.
    base: /^[A-Za-z0-9._/-]{1,100}$/.test(base) ? base : 'master',
    // How long a claim waits before it reads the comments again (claim.js).
    claimSettleMs: Number.isFinite(settle) && settle >= 0 && settle <= 60_000 ? settle : 3_000,
  };
}

export function repoParts(repo) {
  const match = String(repo || '').match(/^([^/\s]+)\/([^/\s]+)$/);
  if (!match) return null;
  return { owner: match[1], name: match[2] };
}
