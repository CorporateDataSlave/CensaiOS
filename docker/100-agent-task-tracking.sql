-- Following a coding job (docker/095-agent-github-tasks.sql) all the way: its
-- pull request, the latest commit, whether checks passed on that commit,
-- whether a review covers that commit, the merge commit, and one plain
-- sentence about what it is waiting for. A job is 'done' only when all of
-- that is proven (server/github/agentTaskProgress.js); 'merged' alone is not
-- done. Applied at start-up by server/github/agentTaskSchema.js, after 095.
-- Safe to run at every start and safe on an install that already has jobs.

BEGIN;

ALTER TABLE agent_github_tasks
  -- the job's own random key, the one its marker line carries (taskMarker.js)
  ADD COLUMN IF NOT EXISTS task_key            TEXT NULL,
  ADD COLUMN IF NOT EXISTS pr_head_sha         TEXT NULL,
  ADD COLUMN IF NOT EXISTS pr_head_at          TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS pr_changed_files    INTEGER NULL,
  -- single results seen so far (detail), and GitHub's whole view once read (confirmed)
  ADD COLUMN IF NOT EXISTS checks_state        TEXT NULL,
  ADD COLUMN IF NOT EXISTS checks_sha          TEXT NULL,
  ADD COLUMN IF NOT EXISTS checks_detail       JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS checks_confirmed    TEXT NULL,
  ADD COLUMN IF NOT EXISTS review_state        TEXT NULL,
  ADD COLUMN IF NOT EXISTS review_sha          TEXT NULL,
  ADD COLUMN IF NOT EXISTS review_at           TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS review_kind         TEXT NULL,
  ADD COLUMN IF NOT EXISTS merge_bot_note      TEXT NULL,
  ADD COLUMN IF NOT EXISTS merge_commit_sha    TEXT NULL,
  ADD COLUMN IF NOT EXISTS already_fixed_sha   TEXT NULL,
  ADD COLUMN IF NOT EXISTS already_fixed_state TEXT NULL,
  ADD COLUMN IF NOT EXISTS blocker             TEXT NULL,
  ADD COLUMN IF NOT EXISTS done_at             TIMESTAMPTZ NULL,
  -- the notice: owed (being tried, since when, how often) apart from sent (notice_key, below)
  ADD COLUMN IF NOT EXISTS notice_owed         TEXT NULL,
  ADD COLUMN IF NOT EXISTS notice_claimed_at   TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS notice_tries        INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS notice_error        TEXT NULL,
  -- after a failed try, the next try waits until this time
  ADD COLUMN IF NOT EXISTS notice_next_at      TIMESTAMPTZ NULL,
  -- releasing the next job: being tried since, and heard
  ADD COLUMN IF NOT EXISTS release_claimed_at  TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS released_at         TIMESTAMPTZ NULL,
  -- when the catch-up last asked GitHub about this job
  ADD COLUMN IF NOT EXISTS checked_at          TIMESTAMPTZ NULL,
  -- settled without telling anyone (see below)
  ADD COLUMN IF NOT EXISTS quiet               BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS rev                 INTEGER NOT NULL DEFAULT 0;

-- notice_key is the last notice the agent was sent ('merged:77'). The first
-- time this runs, and only then:
--   * jobs that were already told about keep that, so nobody is told twice;
--   * jobs that were already merged before this tracking existed become
--     quiet. They can still be worked out to 'done' later, but no mail goes
--     out and no next job is released for them, so a first start does not
--     send a pile of "Done" mails for old work. A job whose pull request was
--     only closed is not quiet: a new pull request for it is new work, told
--     about and released like any other.
-- It must not run again: a later start-up would mark a notice that failed as
-- sent, and would silence jobs that merged since. The guard is the column.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = current_schema() AND table_name = 'agent_github_tasks' AND column_name = 'notice_key'
  ) THEN
    ALTER TABLE agent_github_tasks ADD COLUMN notice_key TEXT NULL;
    UPDATE agent_github_tasks
       SET notice_key = status || ':' || COALESCE(pr_number, 0)
     WHERE status IN ('pr_open', 'merged');
    UPDATE agent_github_tasks SET quiet = TRUE WHERE status = 'merged';
  END IF;
END
$$;

ALTER TABLE agent_github_tasks DROP CONSTRAINT IF EXISTS agent_github_tasks_status_check;
ALTER TABLE agent_github_tasks
  ADD CONSTRAINT agent_github_tasks_status_check
  CHECK (status IN ('open', 'pr_open', 'merged', 'closed', 'done'));

CREATE UNIQUE INDEX IF NOT EXISTS idx_agent_github_tasks_key
  ON agent_github_tasks (task_key) WHERE task_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_agent_github_tasks_pr
  ON agent_github_tasks (lower(repo), pr_number);

COMMIT;
