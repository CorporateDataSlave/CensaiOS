// Which project analyze_deps and vulnerability_audit look at, under the same rules as
// every project tool (server/tools/helpers.js): a project named by the agent is that
// project or a refusal; a folder or a file given by its path belongs to the project
// that holds it and is checked like that project named; no name means the project
// the call works in (the board's, the job's, the one open on this computer). Nothing
// is read before that answer, and nothing falls back to this app's own folder.
import fs from 'fs';
import path from 'path';
import pool from '../../../db.js';
import { resolveLocalProjectRoot, resolveProjectForCall } from '../../helpers.js';
import { resolveProjectPathForRuntime } from '../../../workspaces/shared.js';
import { inside, projectHoldingFolder } from '../runnerUtils.js';

// "d:\x" and "D:\x" are one folder; the projects list keeps the upper-case letter.
const full = (p) => path.resolve(p).replace(/^[a-z]:/, (drive) => drive.toUpperCase());
// "./web", "../x", "." and ".." are paths; "Garden" or "acme/shop" may be a project's name.
const dotRelative = (text) => /^\.\.?([\\/]|$)/.test(text);

function notInAProject(target) {
  return Object.assign(
    new Error(`"${target}" is not inside a project open on this computer. Name the project (project: "<name>"), or open that folder as a project first with open_project.`),
    { statusCode: 403 },
  );
}

async function realFolder(folder) {
  try {
    return await fs.promises.realpath(folder);
  } catch {
    return null; /* quiet: a project whose folder is not on this computer holds nothing here */
  }
}

// The project whose folder, links followed, holds `real` (itself links followed).
async function projectHoldingReal(real) {
  const { rows } = await pool.query("SELECT id, path FROM projects WHERE path IS NOT NULL AND path <> ''");
  const roots = await Promise.all(rows.map(async (row) => {
    const root = await realFolder(resolveProjectPathForRuntime(row.path));
    return root && { id: row.id, root };
  }));
  return roots.filter((row) => row && inside(real, row.root)).sort((a, b) => b.root.length - a.root.length)[0];
}

/**
 * A folder or file the agent named by its path, checked: the project holding it must be
 * one the agent may use, before anything there is touched. Then links are followed, and
 * the project holding where it really is (a nested one, or another one a link points
 * into) must be one the agent may use too. Returns { real, root } with links followed.
 */
async function checkedTarget(agentId, target, context) {
  const named = await projectHoldingFolder(target);
  if (!named) throw notInAProject(target);
  await resolveProjectForCall(agentId, named.id, context);
  let real;
  try {
    real = await fs.promises.realpath(target);
  } catch {
    throw new Error(`There is nothing at "${target}" in that project. Check the path, relative to the project's folder.`);
  }
  const holding = await projectHoldingReal(real);
  if (!holding) throw notInAProject(target);
  if (holding.id !== named.id) await resolveProjectForCall(agentId, holding.id, context);
  return { real, root: holding.root };
}

/** The local folder of the project this call means; throws the established refusal or choice when there is none. */
async function namedOrDefaultRoot(agentId, name, context) {
  if (name) return resolveLocalProjectRoot(agentId, name, context);
  const { project } = await resolveProjectForCall(agentId, null, context);
  return resolveLocalProjectRoot(agentId, project.id, context);
}

// `given` taken inside the project the call names or works in, never above it.
async function underProject(agentId, given, name, context) {
  const base = full(await namedOrDefaultRoot(agentId, name, context));
  const target = full(path.resolve(base, given));
  if (!inside(target, base)) throw notInAProject(given);
  return checkedTarget(agentId, target, context);
}

/**
 * The folder whose package.json the tools read. `project_path` may be a full path inside a
 * project the agent may use, a path relative to `project` (or to the project the call
 * works in, when it starts with "./"), or, as agents often pass, a project's name.
 */
export async function resolveDepsProjectPath(agentId, args = {}, context = {}) {
  const given = String(args.project_path || args.projectPath || '').trim();
  const name = String(args.project || args.project_name || args.projectName || '').trim();
  if (!given) return namedOrDefaultRoot(agentId, name, context);
  if (path.isAbsolute(given)) return (await checkedTarget(agentId, full(given), context)).real;
  if (name || dotRelative(given)) return (await underProject(agentId, given, name, context)).real;
  return namedOrDefaultRoot(agentId, given, context);
}

/**
 * The file `file_path` means, checked before anything reads it: a full path counts only
 * inside a project the agent may use; a relative one is taken from the folder the call
 * names (`repo_root`, `project`) or the project it works in. Links are followed, so a
 * link inside a project cannot point the read somewhere else.
 */
export async function resolveDepsFile(agentId, args = {}, context = {}) {
  const asked = String(args.file_path || '').trim();
  if (path.isAbsolute(asked)) {
    const { real, root } = await checkedTarget(agentId, full(asked), context);
    return { file: real, root };
  }
  const base = full(await resolveDepsProjectPath(agentId, { project_path: args.repo_root, project: args.project }, context));
  const target = full(path.resolve(base, asked));
  if (!inside(target, base)) throw notInAProject(asked);
  const { real, root } = await checkedTarget(agentId, target, context);
  return { file: real, root };
}
