// Menu flow check in headless Chromium: New Game starts the sim, Esc pauses it (time stops),
// Quit to menu reloads to the main menu. Run after `npm run build`. Fails on console errors.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4174;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
  server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); resolve(); } });
});

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
try {
  const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  // A stub gamepad the test presses (navigator.getGamepads returns it once __padOn is set).
  await page.addInitScript(() => {
    window.__padBtns = Array.from({ length: 17 }, () => ({ pressed: false, value: 0 }));
    navigator.getGamepads = () => (window.__padOn ? [{ buttons: window.__padBtns, axes: [0, 0, 0, 0], connected: true, mapping: 'standard', id: 'stub', index: 0 }] : []);
  });
  const pad = async (b) => { await page.evaluate((b) => { window.__padOn = true; window.__padBtns[b].pressed = true; }, b); await page.waitForTimeout(150); await page.evaluate((b) => { window.__padBtns[b].pressed = false; }, b); await page.waitForTimeout(150); };
  const screen = () => page.evaluate(() => window.__lumen.screen());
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
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  check('Esc closes pause and does not reopen it (one press, one owner)', (await screen()) === null);
  await pad(1);
  check('pad B in play does not pause (it casts Arc)', (await screen()) === null);
  await pad(9);
  check('pad Start pauses', (await screen()) === 'pause');
  await pad(1);
  check('pad B is back in a menu', (await screen()) === null);
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForTimeout(150);
  check('hiding the tab pauses', (await screen()) === 'pause');
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: false, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowDown');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.keyboard.press('Enter')]); // Quit to menu: reloads
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  const sq = await page.evaluate(() => window.__lumen.screen()); check('Quit to menu returns to main menu', sq === 'main', String(sq) + ' ' + page.url());
  // Context loss: play pauses; restored, the page rebuilds itself (no black screen).
  await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); // close and reopen nothing: back to the menu state
  await load(); await page.keyboard.press('Enter'); await page.waitForTimeout(400); // New Game
  await page.evaluate(() => { window.__ext = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); window.__ext.loseContext(); });
  await page.waitForTimeout(300);
  check('context lost: play pauses', (await screen()) === 'pause');
  await Promise.all([page.waitForNavigation({ waitUntil: 'load' }), page.evaluate(() => window.__ext.restoreContext())]);
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  check('context restored: the game rebuilds', true);
  errors.length = 0; // the lost context's own warnings are expected
  // Continue after a boss kill: the saved seed is used and the boss stays dead. (From the main menu: a run in play saves
  // itself when the page is left, which would overwrite the planted save.)
  await load();
  await page.evaluate(() => localStorage.setItem('lumen.progress', JSON.stringify({ v: 2, seed: 7, bossDown: true, biome: 'city', motes: 3, total: 3, upgrades: {}, powers: ['dash', 'arc'], relit: [], taken: [], checkpoint: undefined })));
  await load();
  await page.keyboard.press('Enter'); // Continue: the default with a save
  await page.waitForTimeout(500);
  check('Continue (the default) is in play, no menu open', await page.evaluate(() => window.__lumen.screen()) === null);
  const st = await page.evaluate(() => window.__lumen.state());
  check('Continue keeps a dead boss dead', st.boss === 'dead' && !st.bossVis, JSON.stringify({ boss: st.boss, vis: st.bossVis }));
  check('Continue uses the saved seed', await page.evaluate(() => window.__lumen.seed) === 7);
  await page.evaluate(() => localStorage.removeItem('lumen.progress'));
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
