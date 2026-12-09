// Review 5 (A15, new C1): biomes change in place. One document across biome changes keeps the AudioContext a key
// started (running, the same object); a biome swapped in holds the GPU memory a fresh load of it holds; a page
// restored from the back/forward cache comes back playable. Run after a build (DIST= for another outDir).
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4177), base = `http://localhost:${PORT}/`;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--autoplay-policy=user-gesture-required'] });
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const ready = (page) => page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 });
const mem = (page) => page.evaluate(() => { const r = window.__lumen.dbg.renderer; return { geo: r.info.memory.geometries, tex: r.info.memory.textures }; });
const errorsOf = (page) => { const e = []; page.on('pageerror', (x) => e.push(x.message)); page.on('console', (m) => { if (m.type() === 'error') e.push(m.text()); }); return e; };
const swap = async (page, b) => {
  const n = await page.evaluate((b) => { window.__shell.go(`${location.pathname}?menu=0&tier=low&biome=${b}`); return window.__shell.builds; }, b);
  await page.waitForFunction(([b, n]) => window.__shell.builds > n && window.__lumen?.ready && window.__lumen.pt?.progression.biome === b, [b, n], { timeout: 120000 });
  await page.waitForTimeout(1500);
};
try {
  // 1. Audio: a key starts sound in the forest; the player goes pad-only; the city comes in place: same context, running.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage(), errors = errorsOf(page);
    const run = JSON.stringify({ v: 2, seed: 1, bossDown: true, rev: 2, biome: 'forest', motes: 0, total: 0, upgrades: {}, powers: [], relit: [], taken: [] });
    await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(run)}`); await ready(page);
    await page.keyboard.press('KeyZ'); await page.waitForTimeout(500);
    await page.evaluate(() => { window.__ctx0 = window.__shell.audioCtx(); });
    const s0 = await page.evaluate(() => window.__ctx0?.state);
    // Pad only from here: the biome change is triggered by play (the exit), no key or pointer.
    await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); });
    await page.waitForFunction(() => window.__shell.builds === 2 && window.__lumen?.ready, null, { timeout: 120000 });
    await page.waitForTimeout(1000);
    const r = await page.evaluate(() => ({ same: window.__shell.audioCtx() === window.__ctx0, state: window.__shell.audioCtx()?.state, builds: window.__shell.builds, rms: window.__lumen.audio().rms }));
    check('A15: the AudioContext a key started in the forest is the same object, running, in the city', s0 === 'running' && r.same && r.state === 'running' && r.builds === 2, JSON.stringify({ s0, ...r }));
    check('A15: no console errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await ctx.close();
  }
  // 2. Memory: forest -> city -> forest in one document holds what a fresh forest load holds.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage(), errors = errorsOf(page);
    await page.goto(`${base}?menu=0&tier=low&biome=forest`); await ready(page); await page.waitForTimeout(1500);
    const fresh = await mem(page);
    await swap(page, 'city'); const city = await mem(page);
    await swap(page, 'forest'); const back1 = await mem(page);
    const trips = [];
    for (let i = 0; i < 4; i++) { await swap(page, 'city'); await swap(page, 'forest'); trips.push(await mem(page)); }
    const back = trips.at(-1);
    // Streaming makes the count vary by a few chunks: within 10% of the fresh load, and never growing per round trip.
    const near = (a, b) => Math.abs(a - b) <= Math.max(4, b * 0.1);
    check('swap: forest after five city round trips holds (and stops growing) the GPU memory of a fresh forest load', near(back.geo, fresh.geo) && near(back.tex, fresh.tex) && back.tex - trips[0].tex <= 1, JSON.stringify({ fresh, city, back1, trips }));
    check('swap: no console errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await ctx.close();
  }
  // 3. Back/forward cache: leave the game for another page and come Back; a restore reloads the biome cleanly.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage(), errors = errorsOf(page);
    await page.goto(`${base}?menu=0&tier=low`); await ready(page);
    await swap(page, 'city');
    await page.goto(`${base}?menu=0&tier=low&biome=caverns&other=1`); await ready(page);
    await page.goBack(); await ready(page); await page.waitForTimeout(1500);
    const r = await page.evaluate(() => ({ biome: window.__lumen.pt.progression.biome, bf: window.__shell.bfcache, veil: [...document.body.children].some((e) => e.style?.opacity === '1' && getComputedStyle(e).position === 'fixed' && e.offsetWidth >= innerWidth), started: window.__lumen.ready }));
    const ok = r.biome === 'city' && !r.veil && r.started;
    check(`C1 (r5): Back returns to the city playable, veil down${r.bf ? ' (restored from bfcache, persisted seen)' : ' (headless Chromium did not use bfcache: the persisted path is not exercised)'}`, ok, JSON.stringify(r));
    check('bfcache: no console errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    await ctx.close();
  }
} finally { await browser.close(); process.kill(-server.pid); }
process.exit(failed ? 1 : 0);
