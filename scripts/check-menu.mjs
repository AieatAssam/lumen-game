// Menu flow check in headless Chromium: New Game starts the sim, Esc pauses it (time stops),
// Quit to menu reloads to the main menu. Run after `npm run build`. Fails on console errors.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4174;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
  server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); resolve(); } });
});

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
try {
  const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  const load = async () => {
    await page.goto(`http://localhost:${PORT}/?still=1`, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  };
  await load();
  check('boots to main menu', (await page.evaluate(() => window.__lumen.screen())) === 'main');
  await page.mouse.click(4, 4); // trusted gesture, not a menu button
  await page.keyboard.press('Enter'); // New Game
  await page.waitForTimeout(400);
  check('New Game starts the game', (await page.evaluate(() => window.__lumen.screen())) === null);
  const t0 = await page.evaluate(() => window.__lumen.time);
  await page.waitForTimeout(600);
  const t1 = await page.evaluate(() => window.__lumen.time);
  check('simulation advances while playing', t1 > t0, `(${t0.toFixed(2)} -> ${t1.toFixed(2)})`);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Esc opens pause', (await page.evaluate(() => window.__lumen.screen())) === 'pause');
  const p0 = await page.evaluate(() => window.__lumen.time);
  await page.waitForTimeout(800);
  const p1 = await page.evaluate(() => window.__lumen.time);
  check('simulation stops while paused', Math.abs(p1 - p0) < 1e-6, `(${p0.toFixed(3)} -> ${p1.toFixed(3)})`);
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter'); // Quit to menu: reloads
  await page.waitForLoadState('load');
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  check('Quit to menu returns to main menu', (await page.evaluate(() => window.__lumen.screen())) === 'main');
  const uniq = [...new Set(errors)];
  check('no console errors', uniq.length === 0, uniq.slice(0, 3).join(' | '));
  await browser.close();
} catch (e) {
  console.error(e);
  failed++;
} finally {
  server.kill();
}
process.exit(failed ? 1 : 0);
