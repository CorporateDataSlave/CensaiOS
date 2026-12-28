// tests/dockerNpm.test.js
//
// The Docker image replaces the npm that node:22-alpine ships (npm 10, whose
// own bundled packages have unfixed security holes) with a pinned npm 11.
// This reads the recipe: one version, one checksum, checked before install,
// in the image that runs, and after the app's own packages are installed.
import fs from 'node:fs';

const recipe = fs.readFileSync('Dockerfile', 'utf8');
const step = recipe.slice(recipe.indexOf('ARG NPM_VERSION'), recipe.indexOf('COPY server.js'));

describe('npm in the Docker image', () => {
  test('is one pinned version from the npm registry, 11.21.3 or newer', () => {
    const version = /ARG NPM_VERSION=(\d+)\.(\d+)\.(\d+)\n/.exec(step);
    expect(version).toBeTruthy();
    const [major, minor, patch] = version.slice(1).map(Number);
    expect(major > 11 || (major === 11 && (minor > 21 || (minor === 21 && patch >= 3)))).toBe(true);
    expect(step).toContain('https://registry.npmjs.org/npm/-/npm-${NPM_VERSION}.tgz');
  });

  test('is checked against a sha256 before it is installed', () => {
    expect(step).toMatch(/ARG NPM_SHA256=[0-9a-f]{64}\n/);
    expect(step).toContain('set -e');
    expect(step.indexOf('sha256sum -c -')).toBeGreaterThan(step.indexOf('curl -fsSL'));
    expect(step.indexOf('npm install -g /tmp/npm.tgz')).toBeGreaterThan(step.indexOf('sha256sum -c -'));
    expect(step).toContain('--ignore-scripts');
  });

  test('the build stops unless the npm that ends up in the image is that version', () => {
    expect(step).toContain('test "$(npm --version)" = "${NPM_VERSION}"');
  });

  test('is in the image that runs, after the app\'s own packages are installed', () => {
    const runs = recipe.lastIndexOf('FROM node:22-alpine');
    expect(recipe.indexOf('ARG NPM_VERSION')).toBeGreaterThan(runs);
    expect(recipe.indexOf('ARG NPM_VERSION')).toBeGreaterThan(recipe.lastIndexOf('npm ci --omit=dev'));
  });
});
