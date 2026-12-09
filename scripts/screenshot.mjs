// Serves dist/ with `vite preview`, opens it in headless Chromium with WebGL2,
// saves a 1920x1080 PNG to screenshots/ and prints console errors.
// Run after `npm run build`.
// Env: DIST=<dir> (serve another build: before/after), FXSTATS=1 (print live/resting particle counts per type), VIEWPORT=390x844 (default 1920x1080), AUDIO=1 (click, then report AudioContext state and output RMS).
// Usage: [AT=<sim seconds>] node scripts/screenshot.mjs [query] [out.png], e.g. "demo=run-jump&still=1" screenshots/run.png
// AT waits until the simulation clock (window.__lumen.time) reaches that time before capturing: demo frames are deterministic.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4173);
const QUERY = process.argv[2] ?? 'still=1';
const URL = `http://localhost:${PORT}/?${QUERY}`;
const OUT = process.argv[3] ?? 'screenshots/lumen.png';

const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], {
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
const errors = [];
try {
  await ready;
  const browser = await chromium.launch({
    args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'],
  });
  const [vw, vh] = (process.env.VIEWPORT ?? '1920x1080').split('x').map(Number);
  const page = await browser.newPage({ viewport: { width: vw, height: vh }, deviceScaleFactor: 1 });
  page.on('console', (m) => { if (m.text().startsWith('Lumen bench')) console.log(m.text()); if (m.type() === 'error' || m.type() === 'warning') errors.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  await page.goto(URL, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
  if (process.env.AT) await page.waitForFunction((at) => window.__lumen.time >= at, Number(process.env.AT), { timeout: 120000, polling: 16 });
  if (process.env.AUDIO) {
    // Trusted click in a corner (no menu button there) is the user gesture that starts the music.
    await page.mouse.click(4, 4);
    await page.waitForTimeout(2500);
    console.log(`Audio: ${JSON.stringify(await page.evaluate(() => window.__lumen.audio()))}`);
  }
  if (process.env.FXSTATS) console.log(`Particles (by type id 0-7): ${JSON.stringify(await page.evaluate(() => window.__lumen.fx()))}`);
  console.log(`Particle passes: ${JSON.stringify(await page.evaluate(() => window.__lumen.fxMs), (k, v) => typeof v === 'number' ? +v.toFixed(2) : v)} ms`);
  console.log(`Frame time: ${(await page.evaluate(() => window.__lumen.frameMs)).toFixed(1)} ms; draw calls ${await page.evaluate(() => window.__lumen.draws)}`);
  const webgl2 = await page.evaluate(() => !!document.createElement('canvas').getContext('webgl2'));
  console.log(`WebGL2 available: ${webgl2}`);
  mkdirSync('screenshots', { recursive: true });
  await page.screenshot({ path: OUT });
  console.log(`Saved ${OUT}`);
  const uniq = [...new Set(errors)];
  console.log(uniq.length ? `Console errors (${errors.length}, ${uniq.length} unique):\n${uniq.slice(0, 8).join('\n').slice(0, 6000)}` : 'No console errors.');
  if (errors.length) exitCode = 1;
  await browser.close();
} catch (err) {
  console.error(err);
  if (errors.length) console.error([...new Set(errors)].slice(0, 8).join('\n').slice(0, 6000));
  exitCode = 1;
} finally {
  server.kill();
}
process.exit(exitCode);
