// Whether an open pull request was reviewed, for the GitHub window's merge
// desk. Every PR here needs an independent review first (AGENTS.md, "One way
// into master"): a signed comment naming the PR's latest commit and saying it
// is clean, then the merge-bot. The comments and reviews are read with the
// one review parser the coding-job tracker uses (agentTaskReview.js).
import { mergeBotFact, reviewFact } from './agentTaskReview.js';
import { sameCommit } from './agentTaskFacts.js';

const PER_PAGE = 100;
const MAX_PAGES = 5;
// A PR's `updated_at` moves when someone comments or reviews, so an unchanged
// PR keeps its last answer for a short while instead of asking GitHub twice more
// on every refresh of every open window.
const KEEP_MS = 120_000;
const MAX_KEPT = 200;
const kept = new Map();

export function resetReviewCache() {
  kept.clear();
}

const TEXT = {
  reviewed: 'Reviewed: clean',
  stale: 'Reviewed an older commit: new changes since',
  changes: 'Review found problems',
  waiting: 'Waiting for review',
};

/**
 * When the latest commit arrived, as near as the window can tell without
 * asking GitHub again: the first check that started on it. Null when none says.
 */
export function headSeenAt(checkRuns = []) {
  const times = checkRuns.map((r) => Date.parse(r.started_at || '')).filter(Number.isFinite);
  return times.length ? new Date(Math.min(...times)).toISOString() : null;
}

/** The review answer when GitHub would not give the comments (or there were too many to read). */
export function reviewUnknown(status, { tooMany = false } = {}) {
  const why = tooMany ? `more than ${PER_PAGE * MAX_PAGES} comments; read them on GitHub`
    : Number.isInteger(status) && status > 0 ? `GitHub answered ${status}` : 'GitHub did not answer';
  return { state: 'unknown', text: `Could not check the review (${why})` };
}

const time = (at) => {
  const t = Date.parse(at || '');
  return Number.isFinite(t) ? t : 0;
};

/** The latest of a list of { at } facts; on a tie the one read last. */
function latestOf(facts) {
  let best = null;
  for (const fact of facts) if (!best || time(fact.at) >= time(best.at)) best = fact;
  return best;
}

/**
 * The review state of a PR from its issue comments and pull reviews (GitHub's
 * rows, in any order). Pure.
 *   reviewed  the latest verdict on the latest commit is a clean review
 *   changes   the latest verdict on the latest commit found problems
 *   stale     no verdict on the latest commit; the latest one approved an older commit
 *   waiting   no verdict at all, or the latest one found problems in an older commit
 * A later word about an older commit does not replace one about the latest.
 * `mergeBot` is the merge-bot's latest line, or null.
 */
export function describeReview(rows, headSha, { headAt = null } = {}) {
  const facts = [];
  const bots = [];
  for (const row of rows || []) {
    const fact = reviewFact(row, headSha, { headAt });
    if (fact) facts.push(fact);
    const bot = mergeBotFact(row);
    // A line with no words (only the merge-bot's hidden claim) shows nothing; one
    // written before the latest commit arrived was about an older commit.
    if (bot?.note && !(headAt && bot.at && time(bot.at) < time(headAt))) bots.push(bot);
  }
  const mergeBot = latestOf(bots);
  const onHead = latestOf(facts.filter((f) => headSha && sameCommit(f.sha, headSha)));
  const verdict = onHead || latestOf(facts);
  const pick = (state) => ({
    state,
    text: TEXT[state],
    ...(verdict?.sha ? { sha: verdict.sha.slice(0, 12) } : {}),
    ...(verdict?.at ? { at: verdict.at } : {}),
  });
  let review;
  if (!verdict) review = { state: 'waiting', text: TEXT.waiting };
  else if (onHead) review = pick(onHead.state === 'approved' ? 'reviewed' : 'changes');
  else review = pick(verdict.state === 'approved' ? 'stale' : 'waiting');
  return { review, mergeBot: mergeBot ? { note: mergeBot.note, at: mergeBot.at } : null };
}

// GitHub lists comments and reviews oldest first, so stopping early would drop
// the newest verdict. Past MAX_PAGES the answer is "could not check", never a guess.
async function readAll(call, args) {
  const rows = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data } = await call({ ...args, per_page: PER_PAGE, page });
    const list = Array.isArray(data) ? data : [];
    rows.push(...list);
    if (list.length < PER_PAGE) return rows;
  }
  throw Object.assign(new Error('too many comments to read'), { tooMany: true });
}

/**
 * Read one PR's comments and reviews from GitHub and say where its review
 * stands. Never throws: when GitHub will not give them the answer is
 * `unknown`, in words, and the PR still shows.
 */
export async function readReview(octokit, { owner, repo, pr, headAt = null }) {
  const head = pr?.head?.sha || '';
  const key = `${owner}/${repo}#${pr?.number}`.toLowerCase();
  const hit = kept.get(key);
  if (hit && hit.head === head && hit.updatedAt === pr?.updated_at && Date.now() - hit.savedAt < KEEP_MS) return hit.value;
  const [comments, reviews] = await Promise.allSettled([
    readAll(octokit.rest.issues.listComments, { owner, repo, issue_number: pr.number }),
    readAll(octokit.rest.pulls.listReviews, { owner, repo, pull_number: pr.number }),
  ]);
  const failed = [comments, reviews].find((r) => r.status === 'rejected');
  if (failed) {
    const bots = comments.status === 'fulfilled' ? describeReview(comments.value, head, { headAt }).mergeBot : null;
    return { review: reviewUnknown(failed.reason?.status, { tooMany: Boolean(failed.reason?.tooMany) }), mergeBot: bots };
  }
  const value = describeReview([...comments.value, ...reviews.value], head, { headAt });
  if (kept.size >= MAX_KEPT) kept.delete(kept.keys().next().value);
  kept.set(key, { head, updatedAt: pr?.updated_at, savedAt: Date.now(), value });
  return value;
}
