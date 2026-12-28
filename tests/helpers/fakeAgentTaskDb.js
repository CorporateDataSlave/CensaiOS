import { jest } from '@jest/globals';

// agent_github_tasks kept in memory, answering the statements the coding job
// tracker sends (server/github/agentTaskStore.js, agentTasks.js), with the
// same conditions as the SQL: the revision guard, a claim per try, "sent"
// apart from "owed". db.clock is the database's NOW(); move it to make a
// claim old. db.also(fn) lets another test file answer statements of its own
// first. It also answers the board's project list and the owner check: fill
// db.projects, db.grants and db.users for those.

const BLANK = {
  task_key: null, status: 'open', pr_number: null, pr_url: null, pr_head_sha: null, pr_head_at: null, pr_changed_files: null,
  checks_state: null, checks_sha: null, checks_detail: {}, checks_confirmed: null,
  review_state: null, review_sha: null, review_at: null, review_kind: null,
  merge_bot_note: null, merge_commit_sha: null, already_fixed_sha: null, already_fixed_state: null,
  blocker: null, done_at: null, notice_key: null, notice_owed: null, notice_claimed_at: null, notice_tries: 0, notice_error: null, notice_next_at: null,
  release_claimed_at: null, released_at: null, checked_at: null, quiet: false, rev: 0,
};
const CLAIM_MS = 3 * 60_000;

export function fakeTaskDb() {
  const rows = [];
  const db = { rows, messages: [], projects: [], grants: [], users: {}, failNext: null, clock: new Date('2026-11-20T12:00:00Z') };
  const extra = [];
  let sequence = 0;
  const copy = (row) => ({ ...row, checks_detail: { ...row.checks_detail } });
  const byId = (id) => rows.find((row) => String(row.id) === String(id));
  const lower = (value) => String(value ?? '').toLowerCase();
  const now = () => new Date(db.clock);
  const old = (at) => !at || now() - new Date(at) > CLAIM_MS;

  db.copy = copy;
  db.byId = byId;
  db.also = (fn) => extra.push(fn);
  /** Put a job straight in the table. */
  db.add = (task) => {
    sequence += 1;
    const row = { ...BLANK, id: String(sequence), checks_detail: {}, updated_at: now(), created_at: new Date('2026-11-01T00:00:00Z'), ...task };
    sequence = Math.max(sequence, Number(row.id) || 0);
    rows.push(row);
    return row;
  };

  db.query = jest.fn(async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, ' ').trim();
    if (db.failNext && db.failNext.test(text)) {
      db.failNext = null;
      throw Object.assign(new Error('made-up database failure'), { code: '57P01' });
    }
    for (const answer of extra) {
      const result = await answer(text, params);
      if (result) return result;
    }
    if (/^INSERT INTO agent_github_tasks/i.test(text)) {
      const [repo, issue_number, issue_url, workspace_id, agent_id, conversation_id, created_by, worker, task_key, blocker] = params;
      if (rows.some((r) => r.repo === repo && r.issue_number === issue_number)) return { rows: [] };
      return { rows: [copy(db.add({ repo, issue_number, issue_url, workspace_id, agent_id, conversation_id, created_by, worker, task_key, blocker, created_at: now() }))] };
    }
    if (/^SELECT \* FROM agent_github_tasks WHERE id = \$1$/i.test(text)) {
      const row = byId(params[0]);
      return { rows: row ? [copy(row)] : [] };
    }
    if (/^SELECT status, notice_key, notice_owed FROM agent_github_tasks WHERE id = \$1$/i.test(text)) {
      const row = byId(params[0]);
      return { rows: row ? [{ status: row.status, notice_key: row.notice_key, notice_owed: row.notice_owed }] : [] };
    }
    if (/^SELECT \* FROM agent_github_tasks WHERE lower\(repo\) = lower\(\$1\) AND \(task_key = ANY/i.test(text)) {
      const [repo, keys, issues, prs, sha] = params;
      for (const n of [...issues, ...prs]) if (!Number.isInteger(n) || n > 2147483647) throw new Error('integer out of range');
      return {
        rows: rows.filter((r) => lower(r.repo) === lower(repo) && (
          (r.task_key && keys.includes(r.task_key)) || issues.includes(r.issue_number) || prs.includes(r.pr_number)
          || (sha !== null && (lower(r.pr_head_sha) === sha || lower(r.already_fixed_sha) === sha))
        )).map(copy),
      };
    }
    if (/^SELECT \* FROM agent_github_tasks WHERE agent_id = \$1/i.test(text)) {
      const [agentId, workspaceId] = params;
      return { rows: rows.filter((r) => r.agent_id === agentId && (r.workspace_id ?? null) === workspaceId).map(copy).reverse() };
    }
    if (/^UPDATE agent_github_tasks SET .* rev = rev \+ 1, updated_at = NOW\(\) WHERE id = \$1 AND rev = \$2 RETURNING \*$/i.test(text)) {
      const row = byId(params[0]);
      if (!row || row.rev !== params[1]) return { rows: [] };
      for (const [, column, index] of text.matchAll(/(\w+) = \$(\d+)(?:::jsonb)?[, ]/g)) {
        if (column === 'id' || column === 'rev') continue;
        const value = params[Number(index) - 1];
        row[column] = column === 'checks_detail' ? JSON.parse(value) : value;
      }
      row.rev += 1;
      row.updated_at = now();
      return { rows: [copy(row)] };
    }
    // the notice: claim a try, mark it sent, or free the claim
    if (/^UPDATE agent_github_tasks SET notice_tries = CASE .* notice_owed = \$2, notice_claimed_at = NOW\(\), notice_next_at = NULL WHERE id = \$1 AND status = \$3 AND notice_key IS DISTINCT FROM \$2 AND \(notice_owed IS DISTINCT FROM \$2 OR \(\(notice_claimed_at IS NULL OR notice_claimed_at < NOW\(\) - make_interval\(mins => 3\)\) AND \(notice_next_at IS NULL OR notice_next_at <= NOW\(\)\)\)\) RETURNING notice_tries$/i.test(text)) {
      const [id, key, status] = params;
      const row = byId(id);
      if (!row || row.status !== status || row.notice_key === key) return { rows: [] };
      const waiting = row.notice_next_at && new Date(row.notice_next_at) > now();
      if (row.notice_owed === key && (!old(row.notice_claimed_at) || waiting)) return { rows: [] };
      row.notice_tries = row.notice_owed === key ? row.notice_tries + 1 : 1;
      Object.assign(row, { notice_owed: key, notice_claimed_at: now(), notice_next_at: null });
      return { rows: [{ notice_tries: row.notice_tries }] };
    }
    if (/^UPDATE agent_github_tasks SET notice_key = \$2, notice_owed = NULL, notice_claimed_at = NULL, notice_next_at = NULL, notice_error = \$3 WHERE id = \$1 AND notice_owed = \$2$/i.test(text)) {
      const row = byId(params[0]);
      if (row && row.notice_owed === params[1]) Object.assign(row, { notice_key: params[1], notice_owed: null, notice_claimed_at: null, notice_next_at: null, notice_error: params[2] });
      return { rows: [] };
    }
    if (/^UPDATE agent_github_tasks SET notice_claimed_at = NULL, notice_error = \$3, notice_next_at = NOW\(\) \+ make_interval\(mins => \$4\) WHERE id = \$1 AND notice_owed = \$2$/i.test(text)) {
      const row = byId(params[0]);
      if (row && row.notice_owed === params[1]) {
        Object.assign(row, { notice_claimed_at: null, notice_error: params[2], notice_next_at: new Date(now().getTime() + params[3] * 60_000) });
      }
      return { rows: [] };
    }
    // the mail table: a notice an earlier try already stored (fill db.messages with { idempotency_key, to_agent, workspace_id })
    if (/^SELECT 1 FROM agent_messages WHERE idempotency_key = \$1 AND to_agent = \$2 AND workspace_id IS NOT DISTINCT FROM \$3 LIMIT 1$/i.test(text)) {
      const [key, to, workspaceId] = params;
      const found = db.messages.some((m) => m.idempotency_key === key && m.to_agent === to && (m.workspace_id ?? null) === workspaceId);
      return { rows: found ? [{ found: 1 }] : [] };
    }
    // the release: claim a try, mark it heard, or free the claim
    if (/^UPDATE agent_github_tasks SET release_claimed_at = NOW\(\) WHERE id = \$1 AND status = 'done' AND released_at IS NULL AND \(release_claimed_at IS NULL OR release_claimed_at < NOW\(\) - make_interval\(mins => 3\)\) RETURNING \*$/i.test(text)) {
      const row = byId(params[0]);
      if (!row || row.status !== 'done' || row.released_at || !old(row.release_claimed_at)) return { rows: [] };
      row.release_claimed_at = now();
      return { rows: [copy(row)] };
    }
    if (/^UPDATE agent_github_tasks SET released_at = NOW\(\), release_claimed_at = NULL WHERE id = \$1$/i.test(text)) {
      Object.assign(byId(params[0]) || {}, { released_at: now(), release_claimed_at: null });
      return { rows: [] };
    }
    if (/^UPDATE agent_github_tasks SET release_claimed_at = NULL WHERE id = \$1$/i.test(text)) {
      Object.assign(byId(params[0]) || {}, { release_claimed_at: null });
      return { rows: [] };
    }
    // the acting board's projects, whoever they were given to
    if (/^SELECT p\.repo, wap\.agent_id, wap\.permission FROM workspace_agent_projects wap JOIN projects p ON p\.id = wap\.project_id WHERE wap\.workspace_id = \$1 AND lower\(p\.repo\) = lower\(\$2\)/i.test(text)) {
      const [workspaceId, repo] = params;
      return {
        rows: db.grants.filter((g) => g.workspace_id === workspaceId).flatMap((g) => db.projects
          .filter((p) => p.id === g.project_id && lower(p.repo) === lower(repo))
          .map((p) => ({ repo: p.repo, agent_id: g.agent_id, permission: g.permission }))),
      };
    }
    if (/^SELECT role FROM users WHERE id = \$1$/i.test(text)) {
      return { rows: db.users[params[0]] ? [{ role: db.users[params[0]] }] : [] };
    }
    throw new Error(`unexpected query: ${text}`);
  });
  return db;
}
