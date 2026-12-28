// Revokes kept on GitHub, for a merge-bot with no folder that lasts (a
// workflow run, a machine without Homebase). A commit a reviewer turned down
// gets a red "merge-bot/revoked" status. GitHub has no way to delete a commit
// status, so deleting the review comment does not bring the commit back, the
// same promise the file store (revokes.js) makes inside Homebase.
// Same shape as that store, but every call is async.
export const REVOKE_CONTEXT = 'merge-bot/revoked';
const REVOKE_WORDS = 'A reviewer asked for changes on this commit. The merge-bot will not merge it.';
const FULL_SHA = /^[0-9a-f]{40}$/;

function clean(sha) {
  return String(sha || '').trim().toLowerCase();
}

/**
 * Inside Homebase: the file store stays the one that must work (it fails the
 * same way as before), and GitHub's statuses are read and written beside it,
 * so a merge-bot running without Homebase knows the same turned-down commits.
 * A token without the commit-status right only loses the GitHub half, and
 * that is logged by code.
 */
// Commits already copied to GitHub by this Homebase run, so each is looked up once.
const copied = new Set();

export function bothRevokeStores({ file, github, token, onGitHubError = () => {}, seen = copied }) {
  const remote = createGitHubRevokeStore({ github, token });
  return {
    // Revokes only the file knows (kept while no merge-bot wrote statuses, or
    // for a pull request no pass looks at) are copied to GitHub, so the
    // merge-bot running without Homebase knows them too.
    async copyFileToGitHub(repo) {
      let shas;
      try {
        shas = file.forRepo(repo).filter((sha) => !seen.has(`${repo.toLowerCase()}|${sha}`));
      } catch (err) {
        onGitHubError(err, null);
        return;
      }
      for (const sha of shas) {
        try {
          await remote.remember(repo, null, [sha]);
          seen.add(`${repo.toLowerCase()}|${sha}`);
        } catch (err) {
          onGitHubError(err, null);
          return;
        }
      }
    },
    async forPull(repo, number, options = {}) {
      const local = file.forPull(repo, number);
      let marked = [];
      try {
        marked = await remote.forPull(repo, number, options);
      } catch (err) {
        onGitHubError(err, number);
      }
      return [...new Set([...local, ...marked])];
    },
    // "known" is the joined list, so it says nothing about what GitHub has: each commit is looked up.
    async remember(repo, number, shas) {
      file.remember(repo, number, shas);
      try {
        await remote.remember(repo, number, shas);
      } catch (err) {
        onGitHubError(err, number);
      }
    },
  };
}

export function createGitHubRevokeStore({ github, token }) {
  async function marked(repo, sha) {
    const rows = await github.commitStatuses({ token, repo, sha });
    return rows.some((row) => row.context === REVOKE_CONTEXT);
  }

  return {
    // Only the newest commit can be cleared, so only it is looked up.
    async forPull(repo, number, { headSha } = {}) {
      const sha = clean(headSha);
      if (!FULL_SHA.test(sha)) return [];
      return (await marked(repo, sha)) ? [sha] : [];
    },

    async remember(repo, number, shas, { known = [] } = {}) {
      const already = new Set(known.map(clean));
      for (const raw of shas || []) {
        const sha = clean(raw);
        if (!FULL_SHA.test(sha) || already.has(sha)) continue;
        already.add(sha);
        try {
          if (await marked(repo, sha)) continue;
          await github.postStatus({ token, repo, sha, state: 'failure', context: REVOKE_CONTEXT, description: REVOKE_WORDS });
        } catch (err) {
          // A signed revoke can name a commit this repo does not have: nothing to mark.
          if (err.status !== 422 && err.status !== 404) throw err;
        }
      }
    },
  };
}
