// The merge desk says whether each open pull request was reviewed: a signed
// clean review of its latest commit, an older commit, problems found, nothing
// yet, or GitHub would not say. Made-up repo (acme/shop) and people.
import { buildDesk, loadOnePr } from '../server/github/mergeDesk.js';
import { describeReview, readReview, resetReviewCache, reviewUnknown } from '../server/github/mergeDeskReview.js';

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const OLD = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432';

const signed = (sha, at, more = '') => ({
  body: `Independent bug review on head ${sha.slice(0, 8)}: clean. Read the whole diff.${more} Safe to merge.\n\n— CTO`,
  author_association: 'OWNER',
  created_at: at,
});
const needsChanges = (sha, at) => ({
  body: `Needs changes on ${sha.slice(0, 8)}:\n1. The total is counted twice.\n\n— CTO`,
  author_association: 'OWNER',
  created_at: at,
});
const bot = (note, at) => ({ body: `merge-bot: ${note}`, author_association: 'OWNER', created_at: at });

describe('merge desk: where the review stands', () => {
  test('a signed clean review of the latest commit is reviewed', () => {
    const { review } = describeReview([signed(HEAD, '2026-11-20T10:00:00Z')], HEAD);
    expect(review).toMatchObject({ state: 'reviewed', text: 'Reviewed: clean', sha: HEAD.slice(0, 12), at: '2026-11-20T10:00:00Z' });
  });

  test('a clean review of an older commit says new changes came since', () => {
    const { review } = describeReview([signed(OLD, '2026-11-20T10:00:00Z')], HEAD);
    expect(review).toMatchObject({ state: 'stale', text: 'Reviewed an older commit: new changes since' });
  });

  test('a "Needs changes" verdict on the latest commit is review found problems', () => {
    const rows = [signed(HEAD, '2026-11-20T10:00:00Z'), needsChanges(HEAD, '2026-11-20T11:00:00Z')];
    expect(describeReview(rows, HEAD).review).toMatchObject({ state: 'changes', text: 'Review found problems' });
  });

  test('the latest verdict wins: a clean review after problems were fixed', () => {
    const rows = [needsChanges(HEAD, '2026-11-20T10:00:00Z'), signed(HEAD, '2026-11-20T12:00:00Z')];
    expect(describeReview(rows, HEAD).review.state).toBe('reviewed');
  });

  test('GitHub\'s own Approve on the latest commit counts, on an older one it is stale', () => {
    const approve = (sha) => ({ state: 'APPROVED', commit_id: sha, author_association: 'MEMBER', submitted_at: '2026-11-20T10:00:00Z', body: '' });
    expect(describeReview([approve(HEAD)], HEAD).review.state).toBe('reviewed');
    expect(describeReview([approve(OLD)], HEAD).review.state).toBe('stale');
  });

  test('no comments, or only chatter and outsiders, is waiting for review', () => {
    expect(describeReview([], HEAD).review).toEqual({ state: 'waiting', text: 'Waiting for review' });
    const rows = [
      { body: 'Looks fine to me', author_association: 'OWNER', created_at: '2026-11-20T10:00:00Z' },
      { ...signed(HEAD, '2026-11-20T10:00:00Z'), author_association: 'NONE' },
    ];
    expect(describeReview(rows, HEAD).review.state).toBe('waiting');
  });

  test('problems found in an older commit, then a new commit: waiting for a new review', () => {
    expect(describeReview([needsChanges(OLD, '2026-11-20T10:00:00Z')], HEAD).review.state).toBe('waiting');
  });

  test('the merge-bot\'s latest line comes along', () => {
    const rows = [bot('not merging yet, checks are running.', '2026-11-20T10:00:00Z'), bot('merged.', '2026-11-20T11:00:00Z')];
    expect(describeReview(rows, HEAD).mergeBot).toEqual({ note: 'merged.', at: '2026-11-20T11:00:00Z' });
    expect(describeReview([], HEAD).mergeBot).toBeNull();
  });

  test('a merge-bot line from before the latest commit, or one with no words, is not shown', () => {
    const rows = [
      bot('not merging yet, no review.', '2026-11-20T09:00:00Z'),
      bot('<!-- merge-bot:claim made-up -->', '2026-11-20T11:30:00Z'),
    ];
    expect(describeReview(rows, HEAD, { headAt: '2026-11-20T10:00:00Z' }).mergeBot).toBeNull();
    expect(describeReview(rows, HEAD).mergeBot).toEqual({ note: 'not merging yet, no review.', at: '2026-11-20T09:00:00Z' });
  });

  test('when GitHub will not give the comments the answer says so in words', () => {
    expect(reviewUnknown(403)).toEqual({ state: 'unknown', text: 'Could not check the review (GitHub answered 403)' });
    expect(reviewUnknown(undefined).text).toBe('Could not check the review (GitHub did not answer)');
  });
});

function fakeOctokit({ comments = [], reviews = [], commentsFail = null, runs = [], calls = { comments: 0 } } = {}) {
  const pr = (number) => ({
    number, title: `Shop fix ${number}`, html_url: `https://github.com/acme/shop/pull/${number}`, user: { login: 'alma' },
    draft: false, body: '', mergeable: true, mergeable_state: 'clean', head: { ref: `alma/fix-${number}`, sha: HEAD }, base: { ref: 'master' },
    changed_files: 1, additions: 1, deletions: 0, updated_at: '2026-11-20T12:00:00Z',
  });
  return {
    calls,
    rest: {
      pulls: {
        list: async ({ state }) => ({ data: state === 'open' ? [{ number: 41 }] : [] }),
        get: async ({ pull_number }) => ({ data: pr(pull_number) }),
        listReviews: async () => ({ data: reviews }),
      },
      issues: {
        listComments: async () => {
          calls.comments++;
          if (commentsFail) throw Object.assign(new Error('nope'), { status: commentsFail });
          return { data: comments };
        },
      },
      checks: { listForRef: async () => ({ data: { check_runs: runs } }) },
      repos: { getCombinedStatusForRef: async () => ({ data: { statuses: [] } }) },
    },
  };
}

describe('merge desk: each open PR carries its review', () => {
  beforeEach(() => resetReviewCache());

  test('a reviewed PR is reviewed, and green still means checks and conflicts only', async () => {
    const desk = await buildDesk(fakeOctokit({ comments: [signed(HEAD, '2026-11-20T10:00:00Z')] }), { owner: 'acme', repo: 'shop' });
    expect(desk.prs[0]).toMatchObject({ number: 41, green: true, reviewed: true, review: { state: 'reviewed' }, mergeBot: null });
  });

  test('an unreviewed PR is still green but not reviewed', async () => {
    const pr = await loadOnePr(fakeOctokit(), { owner: 'acme', repo: 'shop', number: 41 });
    expect(pr).toMatchObject({ green: true, reviewed: false, review: { state: 'waiting', text: 'Waiting for review' } });
  });

  test('when the comments cannot be read the PR still shows, with the reason', async () => {
    const desk = await buildDesk(fakeOctokit({ commentsFail: 502 }), { owner: 'acme', repo: 'shop' });
    expect(desk.prs).toHaveLength(1);
    expect(desk.prs[0]).toMatchObject({ reviewed: false, review: { state: 'unknown', text: 'Could not check the review (GitHub answered 502)' } });
  });

  test('more comments than the window reads is "could not check", never a guess', async () => {
    const chatter = Array.from({ length: 100 }, (_, i) => ({ body: `note ${i}`, author_association: 'OWNER', created_at: '2026-11-20T10:00:00Z' }));
    const octokit = fakeOctokit({ comments: [signed(HEAD, '2026-11-20T09:00:00Z'), ...chatter.slice(1)] });
    const pr = await loadOnePr(octokit, { owner: 'acme', repo: 'shop', number: 41 });
    expect(pr).toMatchObject({ reviewed: false, review: { state: 'unknown', text: 'Could not check the review (more than 500 comments; read them on GitHub)' } });
  });

  test('the skipped "Claude review" check is not a pass', async () => {
    const runs = [
      { name: 'ci', status: 'completed', conclusion: 'success', started_at: '2026-11-20T09:00:00Z' },
      { name: 'Claude review', status: 'completed', conclusion: 'skipped', started_at: '2026-11-20T09:00:00Z' },
    ];
    const pr = await loadOnePr(fakeOctokit({ runs }), { owner: 'acme', repo: 'shop', number: 41 });
    expect(pr.checks).toMatchObject({ state: 'passed', text: 'Checks passed' });
    expect(pr.reviewed).toBe(false);
  });

  test('an unchanged PR is not asked about twice in a row', async () => {
    const calls = { comments: 0 };
    const octokit = fakeOctokit({ calls });
    const pr = (await octokit.rest.pulls.get({ pull_number: 41 })).data;
    await readReview(octokit, { owner: 'acme', repo: 'shop', pr });
    await readReview(octokit, { owner: 'acme', repo: 'shop', pr });
    expect(calls.comments).toBe(1);
    await readReview(octokit, { owner: 'acme', repo: 'shop', pr: { ...pr, updated_at: '2026-11-20T13:00:00Z' } });
    expect(calls.comments).toBe(2);
  });
});
