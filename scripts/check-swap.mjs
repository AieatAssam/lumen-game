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

  const runOf = (o) => JSON.stringify({ v: 2, seed: 1, bossDown: true, rev: 2, biome: 'forest', motes: 0, total: 0, upgrades: {}, powers: [], relit: [], taken: [], ...o });
  const crossExit = (page) => page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); });
  // 4. Review 6, major 2: the context is lost just after the exit and stays lost for 4 s, across the swap's timer.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage(), errors = errorsOf(page);
    await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(runOf({}))}`); await ready(page);
    await crossExit(page); await page.waitForTimeout(200);
    await page.evaluate(() => { window.__ext = document.querySelector('canvas').getContext('webgl2').getExtension('WEBGL_lose_context'); window.__ext.loseContext(); });
    await page.waitForTimeout(4000);
    const during = await page.evaluate(() => ({ builds: window.__shell.builds, failed: window.__shell.failed() }));
    await page.evaluate(() => window.__ext.restoreContext());
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt?.progression.biome === 'city', null, { timeout: 120000 });
    await page.waitForTimeout(1500);
    const t0 = await page.evaluate(() => window.__lumen.time); await page.waitForTimeout(800);
    const r = await page.evaluate(() => ({ biome: window.__lumen.pt.progression.biome, failed: window.__shell.failed(), lum: window.__lumen.pt.lum, time: window.__lumen.time, note: [...document.body.children].some((e) => e.textContent?.startsWith('The graphics device was reset') && getComputedStyle(e).display !== 'none') }));
    const png = (await page.screenshot()).toString('base64');
    r.mean = await page.evaluate(async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(64, 36); const g = c.getContext('2d'); g.drawImage(i, 0, 0, 64, 36); const d = g.getImageData(0, 0, 64, 36).data; let m = 0; for (let k = 0; k < d.length; k += 4) m += d[k] + d[k + 1] + d[k + 2]; return m / (d.length / 4) / 3; }, png);
    check('r6 major 2: a context lost across the exit swap waits, then the city is built and runs (not black, no notice)', during.builds === 1 && r.biome === 'city' && !r.failed && r.time > t0 && r.mean > 4 && !r.note, JSON.stringify({ during, ...r, t0 }));
    check('context loss across swap: no page errors', errors.filter((e) => !/WebGL|context/i.test(e)).length === 0, errors.slice(0, 2).join(' | '));
    await ctx.close();
  }
  // 5. Review 6, minor 3: the tab is hidden during the exit fade: the city opens paused.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage();
    await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(runOf({}))}`); await ready(page);
    await crossExit(page); await page.waitForTimeout(300);
    await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
    await page.waitForFunction(() => window.__shell.builds >= 2 && window.__lumen?.ready, null, { timeout: 120000 });
    await page.waitForTimeout(800);
    check('r6 minor 3: hidden during the fade, the next biome starts paused', await page.evaluate(() => window.__lumen.screen()) === 'pause');
    await ctx.close();
  }
  // Review 7: hidden during the fade and shown again before the city is built: still paused.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage();
    await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(runOf({}))}`); await ready(page);
    await crossExit(page); await page.waitForTimeout(300);
    const vis = (h) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { value: h, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); }, h);
    await vis(true); await page.waitForTimeout(100); await vis(false);
    await page.waitForFunction(() => window.__shell.builds >= 2 && window.__lumen?.ready, null, { timeout: 120000 });
    await page.waitForTimeout(800);
    check('r7 minor: hidden and shown again during the fade, the next biome still starts paused', await page.evaluate(() => window.__lumen.screen()) === 'pause');
    await ctx.close();
  }
  // 6. Review 6, minors 4 and 5: forest -> core and New Game Plus back to forest, twice. The shared safe-area probe stays
  // in the page; listeners, live THREE.Timers and module registries come back to a fresh forest's numbers.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    await ctx.addInitScript(() => {
      const net = new Map(); window.__net = net; const A = EventTarget.prototype.addEventListener, R = EventTarget.prototype.removeEventListener;
      const key = (t, ev, f) => { let k = net.get(f); if (!k) { k = new Set(); net.set(f, k); } return k; };
      window.__listeners = 0; const live = new WeakMap();
      EventTarget.prototype.addEventListener = function (ev, f, o) { if (f) { let m = live.get(this); if (!m) live.set(this, m = new Set()); const id = ev + '|' + (typeof o === 'object' ? !!o?.capture : !!o); const k = key(this, ev, f); if (!k.has(this.toString() + id + (m.has(f) ? '' : ''))) {} if (!m.has(f + id)) {} } return A.call(this, ev, f, o); };
      // Count by (target, type, listener): only DOM-level targets the game shares across biomes.
      const reg = new Set(); window.__reg = reg; const ids = new WeakMap(); let n = 0; const id = (o) => { if (!ids.has(o)) ids.set(o, ++n); return ids.get(o); };
      EventTarget.prototype.addEventListener = function (ev, f, o) { if (f && (this === window || this === document || this instanceof HTMLCanvasElement || this === window.visualViewport)) reg.add(`${id(this)}|${ev}|${id(f)}|${typeof o === 'object' ? !!o?.capture : !!o}`); return A.call(this, ev, f, o); };
      EventTarget.prototype.removeEventListener = function (ev, f, o) { if (f) reg.delete(`${id(this)}|${ev}|${id(f)}|${typeof o === 'object' ? !!o?.capture : !!o}`); return R.call(this, ev, f, o); };
    });
    const page = await ctx.newPage(), errors = errorsOf(page);
    const counts = () => page.evaluate(() => ({ listeners: window.__reg.size, regs: window.__shell.regs(), probe: [...document.querySelectorAll('div')].some((d) => d.isConnected && d.style.cssText.includes('safe-area-inset-top') && d.style.visibility === 'hidden'), geo: window.__lumen.dbg.renderer.info.memory.geometries, tex: window.__lumen.dbg.renderer.info.memory.textures }));
    await page.goto(`${base}?menu=0&tier=low&biome=forest`); await ready(page); await page.waitForTimeout(1500);
    const fresh = await counts();
    const trips = [];
    for (let i = 0; i < 2; i++) {
      for (const b of ['city', 'caverns', 'peaks', 'core']) await swap(page, b);
      // New Game Plus from a finished Core: what the menu's NG+ does.
      const n = await page.evaluate(() => { const p = window.__lumen.pt.progression; p.bossDown = true; localStorage.setItem('lumen.progress', JSON.stringify(p.newGamePlus().toJSON())); window.__shell.go(`${location.pathname}?menu=0&tier=low`); return window.__shell.builds; });
      await page.waitForFunction((n) => window.__shell.builds > n && window.__lumen.ready, n, { timeout: 120000 }); await page.waitForTimeout(1500);
      trips.push(await counts());
    }
    const last = trips.at(-1);
    check('r6 minor 4: the shared safe-area probe is still in the page after the swaps', fresh.probe && trips.every((t) => t.probe), JSON.stringify(trips.map((t) => t.probe)));
    check('r6 minor 5: listeners, water registry and GPU memory after two forest-core-NG+ round trips equal a fresh forest', last.listeners === fresh.listeners && last.regs.water === fresh.regs.water && trips[0].listeners === last.listeners && Math.abs(last.geo - fresh.geo) <= 4 && last.tex - fresh.tex <= 6 && last.tex - trips[0].tex <= 1, JSON.stringify({ fresh, trips }));
    check('NG+ round trips: no page errors', errors.length === 0, errors.slice(0, 2).join(' | '));
    // 7. Review 6, minor 6: a forest reached through New Game Plus renders as a fresh forest (a fixed, still frame).
    const shot = async () => { await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.game.checkpoint); }); await page.waitForTimeout(1500); return page.screenshot(); };
    const state = () => page.evaluate(() => { const d = window.__lumen.dbg; return JSON.stringify([d.world ? 1 : 0]); });
    await page.evaluate(() => window.__shell.go(`${location.pathname}?menu=0&tier=low&still=1&seed=1&biome=forest&luminance=0`)); await page.waitForFunction(() => window.__lumen.ready && window.__lumen.pt.progression.biome === 'forest', null, { timeout: 120000 });
    const a = await shot();
    // NG+ path: core first, then the NG+ forest, with the same still frame.
    await swap(page, 'core');
    await page.evaluate(() => { const p = window.__lumen.pt.progression; p.bossDown = true; const ng = p.newGamePlus(); ng.seed = 1; localStorage.setItem('lumen.progress', JSON.stringify(ng.toJSON())); window.__shell.go(`${location.pathname}?menu=0&tier=low&still=1&luminance=0`); });
    await page.waitForFunction(() => window.__lumen.ready && window.__lumen.pt.progression.biome === 'forest' && window.__shell.builds > 0, null, { timeout: 120000 });
    const b = await shot();
    const diff = await page.evaluate(async ([a, b]) => {
      const img = async (s) => { const i = new Image(); i.src = 'data:image/png;base64,' + s; await i.decode(); const c = new OffscreenCanvas(160, 90); const g = c.getContext('2d'); g.drawImage(i, 0, 0, 160, 90); return g.getImageData(0, 0, 160, 90).data; };
      const x = await img(a), y = await img(b); let d = 0; for (let i = 0; i < x.length; i += 4) d += Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]); return d / (x.length / 4) / 3;
    }, [a.toString('base64'), b.toString('base64')]);
    check('r6 minor 6: a forest reached through Core and New Game Plus renders as a fresh forest (mean pixel difference, still frame)', diff < 3, `${diff.toFixed(2)} / 255`);
    await ctx.close();
  }
  // Review 7 minor: a build that throws part way frees what it made; the retry leaves the GPU as a clean build does.
  {
    const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
    const page = await ctx.newPage();
    await page.goto(`${base}?menu=0&tier=low&biome=forest`); await ready(page); await page.waitForTimeout(1000);
    const mem = () => page.evaluate(() => { const m = window.__lumen.dbg.renderer.info.memory; return { geo: m.geometries, tex: m.textures }; });
    await swap(page, 'city'); const clean = await mem();
    await swap(page, 'forest');
    { // r10 minor: a pass that throws after the composer took it is disposed exactly once
      const n = await page.evaluate(() => { window.__failPass = 3; window.__shell.go(`${location.pathname}?menu=0&tier=low&biome=caverns`); return window.__shell.builds; });
      await page.waitForFunction((n) => window.__shell.builds > n && window.__lumen?.ready && !window.__shell.failed(), n, { timeout: 120000 }); await page.waitForTimeout(800);
      const d = await page.evaluate(() => window.__passDisposed);
      check('r10 minor: a pass failing after insertion is disposed once, and the build recovers', d === 1, `disposed ${d} times`);
      await swap(page, 'forest');
    }
    const n = await page.evaluate(() => { window.__failBuild = 2; window.__shell.go(`${location.pathname}?menu=0&tier=low&biome=city`); return window.__shell.builds; });
    await page.waitForFunction((n) => window.__shell.builds > n && window.__lumen?.ready && !window.__shell.failed(), n, { timeout: 120000 }); await page.waitForTimeout(1500);
    const after = await mem();
    check('r7 minor: two failed builds then a good one hold the GPU memory of one clean build', after.geo === clean.geo && Math.abs(after.tex - clean.tex) <= 1, JSON.stringify({ clean, after }));
    await ctx.close();
  }
} finally { await browser.close(); process.kill(-server.pid); }
process.exit(failed ? 1 : 0);
