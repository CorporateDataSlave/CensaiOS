// A small GitHub stand-in for the merge-bot tests: one repo, its pull
// requests, comments, check runs, commit statuses and the merge button.
// It answers over real HTTP so separate processes can share it.
// Unlike GitHub, it lets a second merge of the same pull request through and
// counts it, so a test sees every merge call that reached it.
//   commentShowsAfterMs  a new comment shows in lists only after this long
//   onComment(pull, comment, add)  runs when a comment is posted; add(body) posts one as the owner
//   refuseStatuses       commit statuses cannot be written (403), as with a token without that right
import http from 'node:http';

const TREE_MODE = '100644';

export function startFakeGitHub({
  repo, pulls, delayMs = 5, commentShowsAfterMs = 0, onComment = null, refuseStatuses = false,
}) {
  const state = {
    pulls: new Map(pulls.map((pull) => [pull.number, {
      title: 'Fix the empty list',
      draft: false,
      mergeable: true,
      base: 'master',
      files: ['src/components/Ok.jsx'],
      checks: [],
      reviews: [],
      ...pull,
      comments: (pull.comments || []).map((comment) => ({ ...comment })),
      merged: false,
    }])),
    statuses: new Map(),
    nextId: 1000,
    merges: [],
    writes: [],
  };
  for (const pull of state.pulls.values()) {
    for (const comment of pull.comments) if (!comment.id) comment.id = (state.nextId += 1);
  }

  const prefix = `/repos/${repo}`;
  const pullRow = (pull) => ({
    number: pull.number,
    title: pull.title,
    draft: pull.draft,
    body: '',
    state: pull.merged ? 'closed' : 'open',
    merged: pull.merged,
    mergeable: pull.mergeable,
    user: { login: 'builder' },
    head: { sha: pull.headSha, repo: { full_name: repo } },
    base: { ref: pull.base, sha: 'b'.repeat(40), repo: { full_name: repo } },
    html_url: `https://github.com/${repo}/pull/${pull.number}`,
  });
  const commentRow = (comment) => ({
    id: comment.id,
    body: comment.body,
    user: { login: comment.login || 'alma' },
    author_association: comment.association || 'OWNER',
    created_at: comment.createdAt,
    updated_at: comment.createdAt,
  });

  function answer(method, url, body) {
    const parsed = new URL(url, 'http://fake');
    const page = Number(parsed.searchParams.get('page') || 1);
    const list = (rows) => (page > 1 ? [] : rows);
    if (!parsed.pathname.startsWith(prefix)) return [404, { message: 'Not Found' }];
    const path = parsed.pathname.slice(prefix.length);
    let m;
    if (method === 'GET' && path === '/pulls') {
      const want = parsed.searchParams.get('base');
      return [200, list([...state.pulls.values()]
        .filter((pull) => !pull.merged && (!want || pull.base === want)).map(pullRow))];
    }
    if ((m = path.match(/^\/pulls\/(\d+)$/)) && method === 'GET') {
      const pull = state.pulls.get(Number(m[1]));
      return pull ? [200, pullRow(pull)] : [404, {}];
    }
    if ((m = path.match(/^\/pulls\/(\d+)\/(files|commits|reviews|comments)$/)) && method === 'GET') {
      const pull = state.pulls.get(Number(m[1]));
      if (!pull) return [404, {}];
      if (m[2] === 'files') return [200, list(pull.files.map((filename) => ({ filename, status: 'modified' })))];
      if (m[2] === 'commits') return [200, list([{ sha: pull.headSha }])];
      if (m[2] === 'reviews') return [200, list(pull.reviews)];
      return [200, list([])];
    }
    if ((m = path.match(/^\/git\/commits\/(\w+)$/))) return [200, { tree: { sha: `tree${m[1]}` } }];
    if ((m = path.match(/^\/git\/trees\/(\w+)$/))) {
      const files = [...state.pulls.values()].flatMap((pull) => pull.files);
      return [200, { truncated: false, tree: files.map((file) => ({ path: file, mode: TREE_MODE })) }];
    }
    if ((m = path.match(/^\/issues\/(\d+)\/comments$/))) {
      const pull = state.pulls.get(Number(m[1]));
      if (!pull) return [404, {}];
      if (method === 'GET') {
        const shown = pull.comments.filter((comment) => !comment.visibleAt || comment.visibleAt <= Date.now());
        return [200, list(shown.map(commentRow))];
      }
      if (method === 'POST') {
        const comment = {
          id: (state.nextId += 1), body: body.body, login: 'merge-bot-account', association: 'OWNER',
          createdAt: new Date().toISOString(), visibleAt: Date.now() + commentShowsAfterMs,
        };
        pull.comments.push(comment);
        state.writes.push(['comment', pull.number, comment.body]);
        const add = (text) => pull.comments.push({
          id: (state.nextId += 1), body: text, login: 'alma', association: 'OWNER', createdAt: new Date().toISOString(),
        });
        if (onComment) onComment(pull, comment, add);
        return [201, commentRow(comment)];
      }
    }
    if ((m = path.match(/^\/issues\/comments\/(\d+)$/)) && method === 'DELETE') {
      for (const pull of state.pulls.values()) {
        const at = pull.comments.findIndex((comment) => comment.id === Number(m[1]));
        if (at >= 0) {
          pull.comments.splice(at, 1);
          state.writes.push(['delete', pull.number, Number(m[1])]);
          return [204, null];
        }
      }
      return [404, {}];
    }
    if ((m = path.match(/^\/commits\/(\w+)\/check-runs$/))) {
      const pull = [...state.pulls.values()].find((one) => one.headSha === m[1]);
      return [200, { check_runs: page > 1 ? [] : (pull?.checks || []) }];
    }
    if ((m = path.match(/^\/commits\/(\w+)\/statuses$/))) return [200, list(state.statuses.get(m[1]) || [])];
    if ((m = path.match(/^\/statuses\/(\w+)$/)) && method === 'POST') {
      if (refuseStatuses) return [403, { message: 'Resource not accessible by personal access token' }];
      const rows = state.statuses.get(m[1]) || [];
      rows.unshift({ context: body.context, state: body.state, description: body.description });
      state.statuses.set(m[1], rows);
      state.writes.push(['status', m[1], body.context]);
      return [201, rows[0]];
    }
    if ((m = path.match(/^\/pulls\/(\d+)\/merge$/)) && method === 'PUT') {
      const pull = state.pulls.get(Number(m[1]));
      if (!pull || !pull.mergeable) return [405, { message: 'Pull Request is not mergeable' }];
      if (body.sha !== pull.headSha) return [409, { message: 'Head branch was modified' }];
      pull.merged = true;
      state.merges.push({ number: pull.number, sha: body.sha, method: body.merge_method });
      state.writes.push(['merge', pull.number]);
      return [200, { merged: true }];
    }
    return [404, { message: 'Not Found' }];
  }

  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      setTimeout(() => {
        const [status, payload] = answer(req.method, req.url, raw ? JSON.parse(raw) : null);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(payload === null ? '' : JSON.stringify(payload));
      }, delayMs);
    });
  });

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const url = `http://127.0.0.1:${server.address().port}`;
      resolve({
        url,
        state,
        // A fetch that sends what would go to api.github.com here instead.
        fetch: (target, opts) => globalThis.fetch(String(target).replace('https://api.github.com', url), opts),
        close: () => new Promise((done) => { server.close(() => done()); }),
      });
    });
  });
}
