import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL_PATH = path.resolve(here, '../../docker/095-agent-github-tasks.sql');
// Following a job through checks, review and merge. Runs after 095, which makes the table.
const TRACKING_SQL_PATH = path.resolve(here, '../../docker/100-agent-task-tracking.sql');

export async function ensureAgentGithubTaskSchema(db) {
  await db.query(await fs.promises.readFile(SQL_PATH, 'utf8'));
  await db.query(await fs.promises.readFile(TRACKING_SQL_PATH, 'utf8'));
}

export const __test__ = { SQL_PATH, TRACKING_SQL_PATH };
