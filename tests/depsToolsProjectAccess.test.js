import { jest } from '@jest/globals';
import fs from 'fs';
import os from 'os';
import path from 'path';

// analyze_deps and vulnerability_audit (issue 997) used to read any folder or
// package.json given by its path, and with no project named they read this
// app's own checkout. Now they find the project the way every project tool does:
// a project named that the agent may use works, a file inside it works, and a
// folder or file in a project the agent may not use (or in none) is refused
// before anything is read. Everything here is made up: Pat Example owns this
// computer, Sam Example is a teammate; the folders are throwaway.
const ROLES = { 1: 'admin', 2: 'user' };
const [PAT, SAM] = [1, 2];
const BOARD = 'made-up-board';

const tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'censai-deps-access-')));
const stateDir = path.join(tempRoot, 'state');
fs.mkdirSync(stateDir, { recursive: true });
process.env.CENSAI_STATE_DIR = stateDir;
const priorMode = process.env.CENSAI_MODE;

const folderOf = (name) => {
  const dir = path.join(tempRoot, name);
  fs.mkdirSync(path.join(dir, 'packages', 'inner'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name, dependencies: { [`${name}-lib`]: '1.0.0' } }));
  fs.writeFileSync(path.join(dir, 'packages', 'inner', 'package.json'), JSON.stringify({ name: `${name}-inner`, dependencies: { [`${name}-inner-lib`]: '2.0.0' } }));
  fs.writeFileSync(path.join(dir, 'app.js'), 'export const x = 1;\n');
  return dir;
};
const row = (id, name, dir, updated) => ({ id, name, path: dir, repo: null, owner_agent_id: 'shared', updated_at: updated });
const GARDEN = row('made-up-garden', 'Garden', folderOf('garden'), '2026-10-01T00:00:00Z');
const BAKERY = row('made-up-bakery', 'Bakery', folderOf('bakery'), '2026-10-30T00:00:00Z');
// A project inside the garden's folder that the board never gave.
const VAULT = row('made-up-vault', 'Vault', folderOf(path.join('garden', 'vault')), '2026-09-01T00:00:00Z');
const PROJECTS = [GARDEN, BAKERY, VAULT];
const stray = folderOf('not-a-project');
// Links inside the garden that point at the bakery, at the vault and at a folder in no project.
// A junction needs no special rights on Windows; elsewhere it is an ordinary folder link.
const link = (name, target) => { const at = path.join(GARDEN.path, name); fs.symlinkSync(target, at, 'junction'); return at; };
const toBakery = link('to-bakery', BAKERY.path);
link('to-stray', stray);
link('to-vault', VAULT.path);

// The made-up board gave atlas the garden only.
const GIVEN = { atlas: { [GARDEN.id]: 'work' } };

const pool = { query: jest.fn(), connect: jest.fn(), on: jest.fn(), end: jest.fn() };
const quiet = { error() {}, warn() {}, info() {}, debug() {}, trace() {}, startTimer: () => () => 0 };
const auditDependencies = jest.fn(async () => []);
const executeTool = jest.fn(async () => 'hotspot scan done');
jest.unstable_mockModule('../server/db.js', () => ({ default: pool, createDbPool: () => pool }));
jest.unstable_mockModule('../server/dbState.js', () => ({ dbReady: () => true }));
jest.unstable_mockModule('../server/logger.js', () => ({
  createLogger: () => quiet, redactUrl: (url) => url, writeLogRecord: () => {}, onLogRecord: () => () => {},
}));
jest.unstable_mockModule('../server/vulnerabilityScanner.js', () => ({ auditDependencies }));
jest.unstable_mockModule('../server/tools.js', () => ({ executeTool }));

const matches = (project, text) => {
  const wanted = String(text).toLowerCase();
  return project.id === text || project.name.toLowerCase() === wanted || project.path === text
    || path.basename(project.path).toLowerCase() === wanted;
};

// Every file the tools open, so a refusal can be shown to come before any read.
const reads = [];
const realReadFile = fs.promises.readFile;
const realReadFileSync = fs.readFileSync;
const realReaddir = fs.promises.readdir;

beforeEach(() => {
  jest.clearAllMocks();
  reads.length = 0;
  process.env.CENSAI_MODE = 'self_hosted';
  for (const file of fs.readdirSync(stateDir)) fs.rmSync(path.join(stateDir, file));
  jest.spyOn(fs.promises, 'readFile').mockImplementation((file, ...rest) => { reads.push(String(file)); return realReadFile(file, ...rest); });
  jest.spyOn(fs, 'readFileSync').mockImplementation((file, ...rest) => { reads.push(String(file)); return realReadFileSync(file, ...rest); });
  jest.spyOn(fs.promises, 'readdir').mockImplementation((dir, ...rest) => { reads.push(String(dir)); return realReaddir(dir, ...rest); });
  pool.query.mockImplementation(async (sql, params = []) => {
    const text = String(sql);
    if (text.includes('FROM users')) return { rows: ROLES[params[0]] ? [{ role: ROLES[params[0]] }] : [] };
    if (text.includes('FROM workspace_agent_trust')) return { rows: [{ agent_id: '*', trusted: false }] };
    if (text.includes('JOIN projects')) {
      const [board, agent, identifier] = params;
      const given = board === BOARD ? GIVEN[agent] || {} : {};
      const rows = PROJECTS.filter((p) => given[p.id] && (identifier == null || matches(p, identifier)))
        .map((p) => ({ ...p, workspace_permission: given[p.id] }));
      return { rows: rows.slice(0, 1) };
    }
    if (text.includes('FROM workspace_agent_projects')) {
      const permission = (GIVEN[params[2]] || GIVEN[params[1]] || {})[params.find((value) => PROJECTS.some((p) => p.id === value))];
      return { rows: permission ? [{ permission }] : [] };
    }
    if (text.includes('FROM sub_agents')) return { rows: [] };
    if (text.includes('FROM projects')) {
      if (text.includes('WHERE id = $1')) return { rows: PROJECTS.filter((p) => p.id === params[0]) };
      if (text.includes('lower(name) = lower($2)')) return { rows: PROJECTS.filter((p) => p.name.toLowerCase() === String(params[1]).toLowerCase()) };
      if (text.includes('repo = $2')) return { rows: PROJECTS.filter((p) => p.path === params[1]) };
      if (text.includes('p.id = $1')) return { rows: PROJECTS.filter((p) => matches(p, params[0])).slice(0, 1) };
      return { rows: [...PROJECTS].sort((a, b) => new Date(b.updated_at) - new Date(a.updated_at)) };
    }
    throw new Error(`Unexpected query: ${text}`);
  });
});

afterEach(() => jest.restoreAllMocks());

afterAll(() => {
  fs.rmSync(tempRoot, { recursive: true, force: true });
  delete process.env.CENSAI_STATE_DIR;
  if (priorMode === undefined) delete process.env.CENSAI_MODE;
  else process.env.CENSAI_MODE = priorMode;
});

const { handleAnalyzeDeps } = await import('../server/tools/handlers/deps/index.js');
const { handleVulnerabilityAudit } = await import('../server/tools/handlers/deps/vulnerability.js');
const { resolveDepsProjectPath } = await import('../server/tools/handlers/deps/shared.js');

const onBoard = (userId) => ({ workspaceId: BOARD, userId, requiredProjectPermission: 'read' });
const offBoard = (userId) => ({ userId, requiredProjectPermission: 'read' });
const analyze = (args, context) => handleAnalyzeDeps('atlas', { mode: 'imports', ...args }, context);
const audit = (args, context) => handleVulnerabilityAudit('atlas', 'vulnerability_audit', args, context);
const readUnder = (dir) => reads.filter((file) => file.startsWith(dir));
const audited = () => Object.keys(auditDependencies.mock.calls[0][0]);

describe('a project the agent may use, named', () => {
  test('analyze_deps reads that project, by its name or its folder', async () => {
    expect(await analyze({ project: 'Garden' }, onBoard(SAM))).toContain('garden-lib');
    expect(await analyze({ project_path: 'Garden' }, onBoard(SAM))).toContain('garden-lib');
    expect(await analyze({ project_path: GARDEN.path }, onBoard(SAM))).toContain('garden-lib');
    expect(await analyze({ project_path: path.join(GARDEN.path, 'packages', 'inner') }, onBoard(SAM))).toContain('garden-inner-lib');
  });

  test('vulnerability_audit audits that project\'s package.json', async () => {
    await audit({ project: 'Garden' }, onBoard(SAM));
    expect(audited()).toEqual(['garden-lib']);
  });

  test('the computer\'s owner can name any project on it, off a board as before', async () => {
    expect(await analyze({ project: 'Bakery' }, offBoard(PAT))).toContain('bakery-lib');
  });
});

describe('a manifest inside the project', () => {
  test('a full path to a package.json in the project is audited', async () => {
    await audit({ file_path: path.join(GARDEN.path, 'packages', 'inner', 'package.json') }, onBoard(SAM));
    expect(audited()).toEqual(['garden-inner-lib']);
  });

  test('a relative path is taken from the project named, not from this app\'s folder', async () => {
    await audit({ project: 'Garden', file_path: 'packages/inner/package.json' }, onBoard(SAM));
    expect(audited()).toEqual(['garden-inner-lib']);
  });

  test('another file in the project goes to the hotspot scan with the project as its root', async () => {
    expect(await audit({ file_path: path.join(GARDEN.path, 'app.js') }, onBoard(SAM))).toBe('hotspot scan done');
    expect(executeTool.mock.calls[0][2].payload).toEqual({ file_path: path.join(GARDEN.path, 'app.js'), repo_root: GARDEN.path });
  });
});

describe('a target the agent may not use is refused before any file is read', () => {
  test('a project the board never gave, by name, by folder or by a file in it', async () => {
    await expect(analyze({ project: 'Bakery' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(analyze({ project_path: BAKERY.path }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ project_path: BAKERY.path }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ file_path: path.join(BAKERY.path, 'package.json') }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ file_path: path.join(BAKERY.path, 'app.js') }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    expect(readUnder(BAKERY.path)).toEqual([]);
    expect(auditDependencies).not.toHaveBeenCalled();
    expect(executeTool).not.toHaveBeenCalled();
  });

  test('a folder or file in no project, even one with a package.json, and even for the owner', async () => {
    for (const context of [onBoard(SAM), offBoard(PAT)]) {
      await expect(analyze({ project_path: stray }, context)).rejects.toThrow('is not inside a project open on this computer');
      await expect(audit({ file_path: path.join(stray, 'package.json') }, context)).rejects.toThrow('is not inside a project open on this computer');
    }
    expect(readUnder(stray)).toEqual([]);
    expect(executeTool).not.toHaveBeenCalled();
  });

  test('a relative path cannot climb out of the project', async () => {
    await expect(audit({ project: 'Garden', file_path: '../bakery/package.json' }, onBoard(SAM))).rejects.toThrow('is not inside a project');
    expect(readUnder(BAKERY.path)).toEqual([]);
  });
});

describe('links, relative paths and nested projects', () => {
  test('a link inside the project that points elsewhere is refused, however it is named', async () => {
    await expect(analyze({ project_path: toBakery }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(analyze({ mode: 'all', project: 'Garden', project_path: 'to-bakery' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ repo_root: toBakery, file_path: 'package.json' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ project: 'Garden', file_path: 'to-bakery/app.js' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ project: 'Garden', file_path: 'to-stray/package.json' }, onBoard(SAM))).rejects.toThrow('is not inside a project open on this computer');
    await expect(analyze({ project: 'Garden', project_path: 'to-stray' }, offBoard(PAT))).rejects.toThrow('is not inside a project open on this computer');
    expect(readUnder(BAKERY.path)).toEqual([]);
    expect(readUnder(stray)).toEqual([]);
    expect(readUnder(toBakery)).toEqual([]);
    expect(executeTool).not.toHaveBeenCalled();
  });

  test('a project inside the given one is checked on its own, by path, by a relative path or through a link', async () => {
    await expect(audit({ file_path: path.join(VAULT.path, 'package.json') }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ project: 'Garden', file_path: 'vault/package.json' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    await expect(audit({ project: 'Garden', file_path: 'to-vault/package.json' }, onBoard(SAM))).rejects.toMatchObject({ code: 'PROJECT_ACCESS_DENIED' });
    expect(readUnder(VAULT.path)).toEqual([]);
  });

  test("a relative folder is taken inside the project named, not this app's folder", async () => {
    expect(await analyze({ project: 'Garden', project_path: 'packages/inner' }, onBoard(SAM))).toContain('garden-inner-lib');
    await audit({ project: 'Garden', repo_root: 'packages/inner', file_path: 'package.json' }, onBoard(SAM));
    expect(audited()).toEqual(['garden-inner-lib']);
    // "./" with no project named starts from the project the call works in.
    expect(await resolveDepsProjectPath('atlas', { project_path: './packages/inner' }, onBoard(SAM))).toBe(path.join(GARDEN.path, 'packages', 'inner'));
    await expect(analyze({ project: 'Garden', project_path: '../bakery' }, onBoard(SAM))).rejects.toThrow('is not inside a project');
  });

  test('a path that is not there says so, once the project is known to be allowed', async () => {
    await expect(audit({ project: 'Garden', file_path: 'missing/package.json' }, onBoard(SAM))).rejects.toThrow('There is nothing at');
  });
});

describe('no project named', () => {
  test('means the project the call works in, never this app\'s own checkout', async () => {
    // Off a board: the project worked in last (Bakery is the newest row).
    expect(await resolveDepsProjectPath('atlas', {}, offBoard(PAT))).toBe(BAKERY.path);
    // On a board: the project the board gave.
    expect(await resolveDepsProjectPath('atlas', {}, onBoard(SAM))).toBe(GARDEN.path);
    await audit({}, onBoard(SAM));
    expect(audited()).toEqual(['garden-lib']);
    expect(reads.some((file) => file.startsWith(process.cwd()))).toBe(false);
  });

  test('a name that matches nothing says which projects there are', async () => {
    await expect(analyze({ project: 'Orchard' }, offBoard(PAT))).rejects.toThrow(/No shared project matching "Orchard"\. Available projects: .*"Garden"/);
  });
});
