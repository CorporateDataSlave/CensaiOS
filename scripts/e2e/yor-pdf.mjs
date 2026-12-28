#!/usr/bin/env node
// A real browser check that Yor PDF draws a page, not only its frame.
//
// Starts this checkout's browser app (Vite) on a free port, opens the PDF window
// alone in the window lab, opens a made-up one-page menu through "Open a PDF",
// and waits for dark ink where the menu's heading is on the main page's canvas.
// A canvas and "1 / 1" both show up while the page is still blank (the pdf.js
// worker never started), so this looks at the drawn pixels.
//
// Usage:
//   npm run e2e:yor-pdf
//
// Settings (optional):
//   CHROMIUM_PATH     the browser to drive (else PLAYWRIGHT_BROWSERS_PATH)
//   E2E_WEB_BASE      an app already running (http://localhost:5173) instead of starting one
//   E2E_SHOTS_DIR     save the window as yor-pdf.png there
//
// With no browser it prints a "skipped" line and exits 0. Needs no server or
// database: the window opens and draws a PDF without either.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, findChromium, freePort, startProcess, step, waitForUrl } from './runner.mjs';
import { menuPdf, waitForMenuHeadingInk } from './menu-pdf.mjs';

async function startApp(logDir, children) {
  if (process.env.E2E_WEB_BASE) return process.env.E2E_WEB_BASE.replace(/\/$/, '');
  const port = await freePort();
  const vite = path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js');
  const web = startProcess(process.execPath, [vite, '--port', String(port), '--strictPort'], { env: process.env, logFile: path.join(logDir, 'web.log') });
  children.push(web);
  const base = `http://localhost:${port}`;
  await waitForUrl(`${base}/window-lab.html`, 120_000, { child: web });
  return base;
}

async function main() {
  const chromiumPath = findChromium();
  if (!chromiumPath) {
    console.log('e2e yor-pdf: skipped: no browser on this runner');
    return;
  }
  const { chromium } = await import('playwright-core');
  const started = Date.now();
  const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'censai-e2e-pdf-'));
  const children = [];
  let browser;
  try {
    const base = await step('start the browser app', () => startApp(logDir, children));
    browser = await chromium.launch({ executablePath: chromiumPath, headless: true });
    const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
    const frame = page.locator('[data-win-frame="true"]').first();
    await step('open the PDF window', async () => {
      await page.goto(`${base}/window-lab.html?kind=yorPdf`, { waitUntil: 'load' });
      await frame.waitFor({ state: 'visible', timeout: 60_000 });
    });
    await step('open the menu through "Open a PDF"', async () => {
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 30_000 }),
        frame.getByRole('button', { name: 'Open a PDF' }).click(),
      ]);
      await chooser.setFiles({ name: 'spring-menu.pdf', mimeType: 'application/pdf', buffer: await menuPdf() });
      await frame.getByText('1 / 1').waitFor({ timeout: 30_000 });
    });
    const dark = await step('the heading is drawn on the page', () => waitForMenuHeadingInk(page, 30_000));
    if (process.env.E2E_SHOTS_DIR) {
      fs.mkdirSync(process.env.E2E_SHOTS_DIR, { recursive: true });
      await frame.screenshot({ path: path.join(process.env.E2E_SHOTS_DIR, 'yor-pdf.png') });
    }
    console.log(`e2e yor-pdf: passed, ${dark} dark pixels in the heading (${Date.now() - started} ms)`);
  } catch (error) {
    console.log(`e2e yor-pdf: failed (${Date.now() - started} ms): ${String(error.message).split('\n')[0]}`);
    console.log(`e2e yor-pdf: app output kept in ${logDir}`);
    process.exitCode = 1;
  } finally {
    await browser?.close().catch(() => {});
    for (const child of children) child.kill('SIGTERM');
  }
}

main();
