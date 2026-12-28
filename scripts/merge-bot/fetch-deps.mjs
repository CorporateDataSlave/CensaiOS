#!/usr/bin/env node
// Puts the few packages the merge-bot's file check needs into a folder, with
// no npm at all (so no npm settings file on the machine can point it at
// another registry or run anything). Each package comes from the address in
// package-lock.json, which must be the public npm registry, and is refused
// unless its sha512 matches the lockfile's "integrity" before it is unpacked.
//
//   node scripts/merge-bot/fetch-deps.mjs <node_modules folder> js-yaml picomatch
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const REGISTRY = 'https://registry.npmjs.org/';

function fail(words) {
  throw Object.assign(new Error(words), { code: 'deps' });
}

// Where npm would look for a package wanted by the one at `from` (a lockfile key).
function findInLock(packages, from, name) {
  let base = from;
  while (base) {
    const key = `${base}/node_modules/${name}`;
    if (packages[key]) return key;
    const cut = base.lastIndexOf('/node_modules/');
    base = cut > 0 ? base.slice(0, cut) : '';
  }
  return packages[`node_modules/${name}`] ? `node_modules/${name}` : null;
}

/** The lockfile entries for these packages and what they need: [{ key, version, resolved, integrity }]. */
export function depsFromLock(lock, names) {
  const packages = lock?.packages || {};
  const found = new Map();
  const queue = names.map((name) => ['', name]);
  while (queue.length) {
    const [from, name] = queue.shift();
    const key = findInLock(packages, from, name);
    if (!key) fail(`${name} is not in package-lock.json`);
    if (found.has(key)) continue;
    const entry = packages[key];
    if (!String(entry.resolved || '').startsWith(REGISTRY)) fail(`${name} does not come from the public npm registry`);
    if (!/^sha512-[A-Za-z0-9+/]+=*$/.test(String(entry.integrity || ''))) fail(`${name} has no sha512 in package-lock.json`);
    found.set(key, { key, version: entry.version, resolved: entry.resolved, integrity: entry.integrity });
    for (const dep of Object.keys(entry.dependencies || {})) queue.push([key, dep]);
  }
  return [...found.values()];
}

/** True when the downloaded bytes are the ones the lockfile names. */
export function integrityMatches(bytes, integrity) {
  const want = String(integrity || '');
  if (!want.startsWith('sha512-')) return false;
  return `sha512-${createHash('sha512').update(bytes).digest('base64')}` === want;
}

export async function fetchDeps(dest, names, { lock, fetchImpl = globalThis.fetch, tar = 'tar' } = {}) {
  const book = lock || JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-bot-deps-'));
  // GNU tar reads "C:" in a Windows path as a remote host unless told otherwise.
  const local = /GNU tar/.test(spawnSync(tar, ['--version'], { encoding: 'utf8' }).stdout || '') ? ['--force-local'] : [];
  try {
    for (const dep of depsFromLock(book, names)) {
      const res = await fetchImpl(dep.resolved);
      if (!res.ok) fail(`${dep.key} could not be downloaded (${res.status})`);
      const bytes = Buffer.from(await res.arrayBuffer());
      if (!integrityMatches(bytes, dep.integrity)) fail(`${dep.key} does not match package-lock.json: refused`);
      const file = path.join(temp, `${dep.key.replace(/[^A-Za-z0-9.-]/g, '_')}.tgz`);
      fs.writeFileSync(file, bytes);
      const into = path.join(dest, dep.key.replace(/^node_modules\//, ''));
      fs.mkdirSync(into, { recursive: true });
      const unpacked = spawnSync(tar, [...local, '-xzf', file, '--strip-components=1'], { cwd: into, stdio: 'inherit' });
      if (unpacked.status !== 0) fail(`${dep.key} could not be unpacked`);
      process.stdout.write(`${dep.key} ${dep.version}: checked against package-lock.json\n`);
    }
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

const invoked = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invoked) {
  const [dest, ...names] = process.argv.slice(2);
  if (!dest || !names.length) {
    process.stdout.write('Use: fetch-deps.mjs <node_modules folder> <package> ...\n');
    process.exitCode = 1;
  } else {
    fetchDeps(path.resolve(dest), names).catch((err) => {
      process.stdout.write(`The packages were not installed: ${err.code === 'deps' ? err.message : 'unexpected failure'}.\n`);
      process.exitCode = 1;
    });
  }
}
