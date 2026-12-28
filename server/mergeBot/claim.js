// Two merge-bots on one repo (the one inside Homebase and the one that runs on
// its own, scripts/merge-bot/run.mjs) share nothing but GitHub. Before a merge
// each writes a claim comment on the pull request, waits a moment and reads the
// comments again. Of the claims on the same commit from the last ten minutes,
// the oldest goes on; every other one takes its own claim back and merges
// nothing. The winner keeps its comment: it is the record of who merged.
import { randomUUID } from 'node:crypto';

export const CLAIM_OPEN = '<!-- merge-bot:claim';
export const CLAIM_TTL_MS = 10 * 60_000;
// Who may hold a claim: the repo's own people, and the Actions bot that the
// workflow posts as. A claim from anyone else is not read, so a stranger's
// comment cannot hold a merge back.
const TRUSTED = new Set(['OWNER', 'MEMBER', 'COLLABORATOR']);
const ACTIONS_LOGIN = 'github-actions[bot]';
const CLAIM_LINE = /<!-- merge-bot:claim (\{[^\n]*?\}) -->/;
const LOOKS = 3;

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** The claim comment: a line for people, and a hidden line for the other bot. */
export function claimBody(sha, nonce) {
  const commit = String(sha).toLowerCase();
  const data = JSON.stringify({ sha: commit, nonce: String(nonce) });
  return `merge-bot: merging commit ${commit.slice(0, 10)} now.\n\n${CLAIM_OPEN} ${data} -->`;
}

/** { sha, nonce } from a claim comment, or null. */
export function parseClaim(body) {
  const match = CLAIM_LINE.exec(String(body || ''));
  if (!match) return null;
  let data;
  try {
    data = JSON.parse(match[1]);
  } catch {
    return null;
  }
  const sha = String(data?.sha || '').toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(sha)) return null;
  return { sha, nonce: String(data.nonce || '') };
}

function trusted(comment, mineLogin) {
  if (TRUSTED.has(String(comment.association || '').toUpperCase())) return true;
  if (comment.login === ACTIONS_LOGIN) return true;
  return Boolean(mineLogin) && comment.login === mineLogin;
}

/**
 * Whether my claim is the one that goes on: the oldest trusted claim on the
 * same commit written in the ten minutes before mine. Times are GitHub's own,
 * so the two machines' clocks do not matter.
 */
export function claimWins(comments, mine, sha) {
  const want = String(sha).toLowerCase();
  const own = (comments || []).find((comment) => comment.id === mine.id);
  if (!own) return null;
  const at = Date.parse(own.createdAt || mine.createdAt || '');
  const rivals = (comments || []).filter((comment) => {
    if (comment.id === mine.id) return true;
    const claim = parseClaim(comment.body);
    if (!claim || claim.sha !== want || !trusted(comment, own.login)) return false;
    const when = Date.parse(comment.createdAt || '');
    if (Number.isFinite(at) && Number.isFinite(when) && when < at - CLAIM_TTL_MS) return false;
    return true;
  });
  rivals.sort((a, b) => a.id - b.id);
  return rivals[0].id === mine.id;
}

/**
 * Claims the merge of one commit. { ok: true, release } when this bot goes on
 * (release takes the claim back if the merge then fails), { ok: false } when
 * another bot was first or the claim could not be written or read.
 */
export async function claimMerge({
  github, token, repo, number, sha, settleMs = 3_000, pause = sleep, nonce = randomUUID(),
}) {
  const mine = await github.postComment({ token, repo, number, body: claimBody(sha, nonce) });
  if (!mine?.id) return { ok: false, reason: 'claim-unwritten' };
  const release = () => github.deleteComment({ token, repo, id: mine.id });
  try {
    for (let look = 0; look < LOOKS; look += 1) {
      await pause(settleMs);
      const comments = await github.issueComments({ token, repo, number });
      const won = claimWins(comments, mine, sha);
      if (won === null) continue;
      if (won) return { ok: true, release };
      break;
    }
  } catch (err) {
    // A claim left behind would hold this commit back for ten minutes.
    await release().catch(() => { /* quiet: the first failure is the one passed on */ });
    throw err;
  }
  await release();
  return { ok: false, reason: 'claimed-elsewhere' };
}
