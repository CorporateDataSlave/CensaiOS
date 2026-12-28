import { jest } from '@jest/globals';

// A family agent that wrote files to a work branch with github_write_file can
// now open the pull request from that branch itself. Before, it could make the
// branch and the commits but had no way to hand the work in. GitHub is made up
// here: the made-up repo acme/shop, whose main branch is "master".
const REPO = 'acme/shop';

const fetchGithub = jest.fn();
const openPR = jest.fn();
const getDefaultBranch = jest.fn(async () => 'master');

jest.unstable_mockModule('../server/tools/helpers.js', () => ({ fetchGithub }));
jest.unstable_mockModule('../server/github.js', () => ({
  isRepoName: (repo) => /^[\w.-]+\/[\w.-]+$/.test(String(repo || '')),
  openPR,
  getDefaultBranch,
  branchExists: jest.fn(async () => true),
  createBranch: jest.fn(),
}));
jest.unstable_mockModule('../server/operational-intelligence/provenance.js', () => ({ recordProvenance: jest.fn() }));
jest.unstable_mockModule('../server/tools/rbac/ownerOnlyReads.js', () => ({ ownerOnlyProjectRead: jest.fn(async () => null) }));

const { githubOpenPullRequest } = await import('../server/tools/handlers/git/github.js');
const { gitTools } = await import('../server/tools/definitions/git.js');

const ask = (over = {}) => githubOpenPullRequest({
  repo: REPO, branch: 'fix/made-up-typo', title: 'Fix a made-up typo', body: 'The made-up readme said "teh".', ...over,
});

beforeEach(() => {
  fetchGithub.mockReset();
  openPR.mockReset();
  getDefaultBranch.mockClear();
  fetchGithub.mockResolvedValue([]);
});

test('opens the pull request from the work branch to the main branch', async () => {
  openPR.mockResolvedValue({ number: 41, html_url: 'https://github.com/acme/shop/pull/41' });
  const result = await ask();
  expect(result).toBe('Opened pull request #41: https://github.com/acme/shop/pull/41');
  expect(openPR).toHaveBeenCalledWith(REPO, 'fix/made-up-typo', 'Fix a made-up typo', 'The made-up readme said "teh".');
  // It looked for one already open for this branch first.
  expect(fetchGithub).toHaveBeenCalledWith(expect.stringContaining('/repos/acme/shop/pulls?state=open&head=acme%3Afix%2Fmade-up-typo'));
});

test('asking twice gives back the pull request already open, not a second one', async () => {
  fetchGithub.mockResolvedValue([{ number: 41, html_url: 'https://github.com/acme/shop/pull/41' }]);
  const result = await ask();
  expect(result).toBe('Pull request #41 is already open for `fix/made-up-typo`: https://github.com/acme/shop/pull/41');
  expect(openPR).not.toHaveBeenCalled();
});

test.each(['master', 'main', 'MASTER'])('refuses the main branch "%s" and never asks GitHub to open one', async (branch) => {
  const result = await ask({ branch });
  expect(result).toMatch(/^Error: No pull request was opened\. .*main branch/);
  expect(openPR).not.toHaveBeenCalled();
});

test('refuses with words when there is no branch, a bad repo or no title', async () => {
  for (const over of [{ branch: '' }, { repo: 'not a repo' }, { title: '   ' }]) {
    const result = await ask(over);
    expect(result).toMatch(/^Error: No pull request was opened\./);
  }
  expect(openPR).not.toHaveBeenCalled();
});

test('GitHub refusing (nothing new on the branch) is said in plain words', async () => {
  openPR.mockRejectedValue(new Error('GitHub 422: Validation Failed'));
  const result = await ask();
  expect(result).toMatch(/^Error: No pull request was opened\. GitHub would not take a pull request from "fix\/made-up-typo" \(it answered 422\)/);
});

test('a pull request another call opened a moment earlier is given back on a 422', async () => {
  fetchGithub.mockResolvedValueOnce([]).mockResolvedValueOnce([{ number: 42, html_url: 'https://github.com/acme/shop/pull/42' }]);
  openPR.mockRejectedValue(new Error('GitHub 422: A pull request already exists'));
  expect(await ask()).toBe('Pull request #42 is already open for `fix/made-up-typo`: https://github.com/acme/shop/pull/42');
});

test('a key GitHub turns away is said in plain words', async () => {
  openPR.mockRejectedValue(new Error('GitHub 403: Resource not accessible'));
  expect(await ask()).toMatch(/would not let this computer's key open a pull request in acme\/shop \(it answered 403\)/);
});

test('GitHub failing to list open pull requests is said in plain words, not its raw answer', async () => {
  fetchGithub.mockRejectedValue(new Error('GitHub API error 403: {"message":"made-up raw body"}'));
  const result = await ask();
  expect(result).toBe('Error: No pull request was opened. GitHub answered 403 when asked which pull requests are open in acme/shop.');
  expect(openPR).not.toHaveBeenCalled();
});

test('on a 422, a failed second look still gives the plain 422 words', async () => {
  fetchGithub.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('GitHub API error 502: made-up'));
  openPR.mockRejectedValue(new Error('GitHub 422: Validation Failed'));
  expect(await ask()).toMatch(/GitHub would not take a pull request from "fix\/made-up-typo" \(it answered 422\)/);
});

test('the agents are told the tool exists and what it needs', () => {
  const def = gitTools.find((tool) => tool.function.name === 'github_open_pull_request');
  expect(def).toBeTruthy();
  expect(def.function.parameters.required).toEqual(['repo', 'branch', 'title', 'body']);
  expect(def.function.description).toMatch(/never merges/);
});
