import fs from 'fs';

export async function readJsonFile(filePath) {
  const raw = await fs.promises.readFile(filePath, 'utf8');
  return JSON.parse(raw);
}

// Which project the dependency tools read is decided in projectScope.js, by the
// same rules as every project tool, and never falls back to this app's folder.
export { resolveDepsProjectPath, resolveDepsFile } from './projectScope.js';
