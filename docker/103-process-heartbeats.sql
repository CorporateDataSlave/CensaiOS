-- Which censaiOS processes are alive. A process that runs the background
-- workers on its own (`npm run start:worker`, CENSAI_WORKERS=separate on the
-- web process) writes its row here every few seconds, with what its workers
-- report. The web process reads it for /api/health and /api/ready, since it
-- can no longer ask those workers in memory.
--
-- One row per role ('worker' today). beat_at older than a minute means the
-- process stopped or hangs.

CREATE TABLE IF NOT EXISTS censai_process_heartbeats (
  role        TEXT PRIMARY KEY,
  pid         INTEGER NOT NULL,
  started_at  TIMESTAMPTZ NOT NULL,
  beat_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  report      JSONB NOT NULL DEFAULT '{}'::jsonb
);
