// Serves dist/ with `vite preview`, opens it in headless Chromium with WebGL2,
// saves a 1920x1080 PNG to screenshots/ and prints console errors.
// Run after `npm run build`.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const PORT = 4173;
const URL = `http://localhost:${PORT}/`;
const OUT = 'screenshots/lumen.png';

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], {
  stdio: ['ignore', 'pipe', 'pipe'],
});
const ready = new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
  server.stdout.on('data', (d) => {
    if (String(d).includes(String(PORT))) { clearTimeout(t); resolve(); }
  });
  server.on('exit', (c) => reject(new Error(`vite preview exited ${c}`)));
});

let exitCode = 0;
try {
  await ready;
  const browser = await chromium.launch({
    args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForTimeout(4000);
  const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  console.log(`WebGL2 available: ${webgl2}`);
  mkdirSync('screenshots', { recursive: true });
  await page.screenshot({ path: OUT });
  console.log(`Saved ${OUT}`);
  console.log(errors.length ? `Console errors:\n${errors.join('\n')}` : 'No console errors.');
  if (errors.length) exitCode = 1;
  await browser.close();
} catch (err) {
  console.error(err);
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
