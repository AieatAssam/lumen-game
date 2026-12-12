// Phone check in Playwright device emulation, touch only: start from the menu, move, jump, strike, pause and resume,
// open the controls screen; screenshots at 390x844 and 844x390. Env: PORT, OUT (dir), CPU (throttle rate, e.g. 4).
// Run after `npm run build`. Exit 1 on a failed step or console errors.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, devices } from 'playwright';

const PORT = Number(process.env.PORT ?? 4193), OUT = process.env.OUT ?? 'screenshots/mobile';
mkdirSync(OUT, { recursive: true });
// No DIST: build the working tree into a temporary folder first, so the check never runs a stale dist/ (a build from
// before the code it tests).
if (!process.env.DIST) {
  const { mkdtempSync } = await import('node:fs'); const { tmpdir } = await import('node:os'); const { join } = await import('node:path');
  const { execFileSync } = await import('node:child_process');
  process.env.DIST = mkdtempSync(join(tmpdir(), 'lumen-build-'));
  execFileSync('npx', ['vite', 'build', '--outDir', process.env.DIST, '--emptyOutDir'], { stdio: 'ignore' });
}
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
try {
  for (const [tag, vp] of [['portrait', { width: 390, height: 844 }], ['landscape', { width: 844, height: 390 }]]) {
    const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: vp, deviceScaleFactor: 3 });
    const page = await ctx.newPage();
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    const cdp = await ctx.newCDPSession(page);
    if (process.env.CPU) await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(process.env.CPU) });
    // Touch drag through CDP (multi-touch capable): points as [id, x, y].
    const touches = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([id, x, y]) => ({ id, x, y, radiusX: 8, radiusY: 8, force: 1 })) });
    const tapAt = async (x, y) => { await touches('touchStart', [[1, x, y]]); await page.waitForTimeout(60); await touches('touchEnd', []); await page.waitForTimeout(250); };
    const center = (sel) => page.evaluate((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, sel);
    const S = () => page.evaluate(() => window.__lumen.screen());
    const st = () => page.evaluate(() => window.__lumen.state());
    await page.goto(`http://localhost:${PORT}/?seed=3&tier=low`);
    await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
    await page.waitForTimeout(800);
    await page.screenshot({ path: `${OUT}/${tag}-menu.png` });
    check(`${tag}: main menu`, (await S()) === 'main');
    // Controls screen (tap its item), its touch layout, back.
    await tapAt(...(await center('button[aria-label="Controls"]')));
    check(`${tag}: controls screen by tap`, (await S()) === 'controls');
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${OUT}/${tag}-controls.png` });
    await tapAt(...(await center('button[aria-label="Back"]')));
    await tapAt(...(await center('button[aria-label="New Game"]')));
    check(`${tag}: New Game by tap`, (await S()) === null);
    const x0 = (await st()).x;
    // Hold the stick right (drag from 60,h-120 to +60 px) while tapping jump and strike with another finger.
    const h = vp.height, sx = 70, sy = h - 110;
    await touches('touchStart', [[1, sx, sy]]); await touches('touchMove', [[1, sx + 70, sy]]);
    const jump = await center('[aria-label="jump"]'), strike = await center('[aria-label="attack"]');
    for (let i = 0; i < 12; i++) {
      await touches('touchMove', [[1, sx + 70, sy], [2, ...(i % 2 ? jump : strike)]]); await page.waitForTimeout(120);
      await touches('touchMove', [[1, sx + 70, sy]]); await page.waitForTimeout(180);
    }
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${OUT}/${tag}-play.png` });
    await touches('touchEnd', []);
    // Review 2, B6: two fingers on Jump, one lifts: Jump is still held (each finger owns its press).
    await touches('touchStart', [[3, ...jump]]); await touches('touchStart', [[3, ...jump], [4, jump[0] + 6, jump[1] + 4]]);
    await touches('touchEnd', [[4, jump[0] + 6, jump[1] + 4]]); await page.waitForTimeout(80);
    const stillHeld = await page.evaluate(() => window.__lumen.dbg.touch.isHeld('jump'));
    await touches('touchEnd', []); await page.waitForTimeout(80);
    const released = !(await page.evaluate(() => { const t = window.__lumen.dbg.touch; t.sampled(); return t.isHeld('jump'); }));
    check(`${tag}: two fingers on a button, one lifts: still held; both lift: released`, stillHeld && released, `${stillHeld} ${released}`);
    // Review 3, B6: no two touch circles overlap (all shown, as with every power won).
    const overl = await page.evaluate(() => {
      const els = [...document.querySelectorAll('.lt-btn')].filter((e) => e.getAttribute('aria-label') !== 'pause');
      for (const e of els) e.classList.remove('hide');
      const c = els.map((e) => { const r = e.getBoundingClientRect(); return [e.getAttribute('aria-label'), r.x + r.width / 2, r.y + r.height / 2, r.width / 2]; });
      const bad = [];
      for (let i = 0; i < c.length; i++) for (let j = i + 1; j < c.length; j++) if (Math.hypot(c[i][1] - c[j][1], c[i][2] - c[j][2]) < c[i][3] + c[j][3] - 0.5) bad.push(c[i][0] + '/' + c[j][0]);
      return bad;
    });
    check(`${tag}: no two touch buttons overlap`, overl.length === 0, overl.join(' '));
    const s1 = await st();
    check(`${tag}: touch moved the figure`, s1.x > x0 + 2, `x ${x0} -> ${s1.x}`);
    await tapAt(...(await center('[aria-label="pause"]')));
    check(`${tag}: pause button`, (await S()) === 'pause');
    await page.screenshot({ path: `${OUT}/${tag}-pause.png` });
    await tapAt(...(await center('button[aria-label="Resume"]')));
    check(`${tag}: resume by tap`, (await S()) === null);
    // Shrine screen (opened directly: the shrine itself is reached in the playtest).
    await page.evaluate(() => { window.__lumen.dbg?.menu?.show('shrine'); });
    if (await S() === 'shrine') { await page.waitForTimeout(300); await page.screenshot({ path: `${OUT}/${tag}-shrine.png` }); }
    const scroll = await page.evaluate(() => [scrollX, scrollY, visualViewport.scale]);
    check(`${tag}: no page scroll or zoom`, scroll[0] === 0 && scroll[1] === 0 && scroll[2] === 1, JSON.stringify(scroll));
    check(`${tag}: no console errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
    await ctx.close();
  }
} catch (e) { console.error(e); failed++; }

// Reviews 9 and 10: every boss's required cue, every power held, on a phone held either way and turned mid-lesson: the
// text box is wholly on screen and clear of every touch button shown; the feet and the floor under the boss are in view.
for (const [tag, vp] of [['portrait', { width: 390, height: 844 }], ['landscape', { width: 844, height: 390 }]]) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: vp, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  const NEED = { forest: (s) => { s.mode = 'recover'; }, city: (s) => { s.mode = 'fenceTele'; }, caverns: (s) => { s.mode = 'sing'; }, peaks: (s) => { s.mode = 'soar'; s.phase = 2; s.y = 9; }, core: (s) => { s.mode = 'drift'; } };
  const hold = (biome) => page.evaluate(([f]) => { const s = window.__lumen.pt.boss.s; new Function('s', `(${f})(s)`)(s); s.t = 0.01; }, [NEED[biome].toString()]);
  const measure = async (biome) => {
    let r = null; for (let i = 0; i < 40 && !r; i++) { await page.waitForTimeout(150); await hold(biome); r = await page.evaluate(() => { const p = window.__lumen.pt; return p.prompt && p.need && p.promptText.startsWith(p.need.say.slice(0, 12)) && p.promptRect; }); }
    if (!r) return ['no prompt'];
    await page.waitForTimeout(1500); await hold(biome); // the camera settles on the framing
    return page.evaluate((r) => {
      const W = innerWidth, H = innerHeight, p = window.__lumen.pt, bad = [];
      if (r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H) bad.push(`text off screen ${JSON.stringify(r)}`);
      for (const e of document.querySelectorAll('.lt-btn')) { const b = e.getBoundingClientRect(); if (e.classList.contains('hide') || !b.width) continue; if (b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y) bad.push(`under ${e.getAttribute('aria-label')}`); }
      const feet = p.screenY(p.game.x, p.game.y - 0.9), floor = p.screenY(p.boss.s.x, p.arena.floor);
      if (feet > H - 4) bad.push(`feet below the screen (${feet.toFixed(0)} of ${H})`);
      if (floor > H - 4) bad.push(`floor cue below the screen (${floor.toFixed(0)} of ${H})`);
      return bad;
    }, r);
  };
  for (const biome of Object.keys(NEED)) {
    await page.setViewportSize(vp);
    await page.goto(`http://localhost:${PORT}/?menu=0&tier=low&biome=${biome}&nova=1&well=2&r=${tag}`);
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 }); await page.waitForTimeout(800);
    await page.evaluate(() => document.querySelectorAll('.lt-btn').forEach((e) => { if (e.getAttribute('aria-label') !== 'interact') e.classList.remove('hide'); }));
    await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 14); p.boss.s.x = p.arena.x0 + 20; });
    const a = await measure(biome);
    check(`${tag} ${biome}: the required cue, every power held, is on screen and clear of the buttons`, a.length === 0, a.join('; '));
    await page.setViewportSize({ width: vp.height, height: vp.width }); // turned mid-lesson
    await page.evaluate(() => document.querySelectorAll('.lt-btn').forEach((e) => { if (e.getAttribute('aria-label') !== 'interact') e.classList.remove('hide'); }));
    const b = await measure(biome);
    check(`${tag} ${biome}: turned mid-lesson, the cue is laid out again on screen and clear of the buttons`, b.length === 0, b.join('; '));
  }
  await ctx.close();
}
// Review 11: sampled every frame, not settled: a wall-slide at the arena's right wall while the Tempest soars, and a
// turn from portrait to landscape mid-soar: the feet and the floor stay inside the screen on every frame.
{
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/?menu=0&tier=low&biome=peaks&well=2&r=frames`);
  await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 }); await page.waitForTimeout(800);
  const soar = () => page.evaluate(() => { const p = window.__lumen.pt, s = p.boss.s; s.mode = 'soar'; s.phase = 2; s.y = 9; s.t = 0.01; s.x = p.arena.x1 - 6; });
  const sample = (ms) => page.evaluate((ms) => new Promise((res) => {
    const p = window.__lumen.pt, out = []; const t0 = performance.now();
    const f = () => { const s = p.boss.s; s.mode = 'soar'; s.t = 0.01; const H = innerHeight; out.push(Math.max(p.screenY(p.game.x, p.game.y - 0.62), p.screenY(p.game.x, p.arena.floor)) - H);
      if (performance.now() - t0 < ms) requestAnimationFrame(f); else res({ frames: out.length, worst: Math.max(...out) }); };
    requestAnimationFrame(f);
  }), ms);
  await page.setViewportSize({ width: 844, height: 390 }); await page.waitForTimeout(600); await soar();
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); p.game.phys.teleport(p.arena.x1 - 1.2, p.arena.floor + 5); p.game.x = p.arena.x1 - 1.2; p.game.y = p.arena.floor + 5; });
  await page.keyboard.down('ArrowRight'); const slide = await sample(1500); await page.keyboard.up('ArrowRight');
  check('r11 major 3: wall-sliding at the right wall under the soaring Tempest (844x390), every frame keeps the feet and floor on screen', slide.worst <= 0, JSON.stringify(slide));
  // Review 11 minor: the soaring Tempest's heart stays in frame too, three metres off (the camera draws back for it).
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 9); }); await soar();
  const heart = await page.evaluate(() => new Promise((res) => { const p = window.__lumen.pt; let n = 0, worst = Infinity, low = -Infinity;
    const f = () => { const s = p.boss.s; s.mode = 'soar'; s.t = 0.01; if (n > 60) { worst = Math.min(worst, p.screenY(s.x, p.arena.floor + s.y)); low = Math.max(low, p.screenY(p.game.x, p.arena.floor)); }
      if (++n < 150) requestAnimationFrame(f); else res({ heartTop: worst, floor: low, H: innerHeight }); }; requestAnimationFrame(f); }));
  check('r11 minor: at 844x390 the soaring Tempest\'s heart and the floor cue are both in frame', heart.heartTop > 0 && heart.floor < heart.H, JSON.stringify(heart));
  await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(600);
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 20); }); await soar(); await page.waitForTimeout(800);
  const pr = page.evaluate(() => new Promise((r) => setTimeout(r, 50))).then(() => sample(1200));
  await page.setViewportSize({ width: 844, height: 390 }); const turn = await pr;
  check('r11 major 3: turned portrait to landscape mid-soar, every frame keeps the feet and floor on screen', turn.worst <= 0, JSON.stringify(turn));
  // Before the arena (the boss exists, asleep): on the highest ground of the approach, the feet stay in frame too.
  const hi = await page.evaluate(() => { const p = window.__lumen.pt; let x = p.arena.x0 - 60, best = x; for (let k = x; k < p.arena.x0 - 6; k += 0.5) if (p.level.height(k) > p.level.height(best)) best = k; p.game.respawn(best); return { x: best, h: p.level.height(best), floor: p.arena.floor }; });
  await page.waitForTimeout(800);
  const feet = await page.evaluate(() => new Promise((res) => { const p = window.__lumen.pt, o = []; let n = 0;
    const f = () => { const y = p.screenY(p.game.x, p.game.y - 0.62); o.push(y); if (++n < 60) requestAnimationFrame(f); else res({ min: Math.min(...o), max: Math.max(...o), H: innerHeight }); }; requestAnimationFrame(f); }));
  check('r11 major 3: on the high ground before the arena, the feet stay inside the frame', feet.min > 0 && feet.max < feet.H, JSON.stringify({ hi, feet }));
  await ctx.close();
}
// Review 11: every lesson, boss line and miss line, in every biome, at 320x568, 390x844, 844x390 and 568x320: wholly on
// screen, under no touch button, and at least 12 px.
for (const vp of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 844, height: 390 }, { width: 568, height: 320 }]) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: vp, deviceScaleFactor: 2 });
  const page = await ctx.newPage(); const bad = []; let n = 0;
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`http://localhost:${PORT}/?menu=0&tier=low&biome=${biome}&nova=1&well=2&arc=1&r=fit`);
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 }); await page.waitForTimeout(600);
    await page.evaluate(() => document.querySelectorAll('.lt-btn').forEach((e) => { if (e.getAttribute('aria-label') !== 'interact') e.classList.remove('hide'); }));
    const strs = await page.evaluate(() => window.__lumen.pt.promptStrings());
    for (const s of strs) {
      n++;
      await page.evaluate((s) => window.__lumen.pt.forcePrompt(s), s);
      let r = null; for (let i = 0; i < 40 && !r; i++) { await page.waitForTimeout(50); r = await page.evaluate((s) => window.__lumen.pt.promptText === s && window.__lumen.pt.promptRect, s); }
      if (!r) { bad.push(`${biome}: never shown: ${s}`); continue; }
      const why = await page.evaluate((r) => {
        const W = innerWidth, H = innerHeight, o = [];
        if (r.x < 0 || r.y < 0 || r.x + r.w > W || r.y + r.h > H) o.push(`off screen ${JSON.stringify(r)}`);
        for (const e of document.querySelectorAll('.lt-btn')) { const b = e.getBoundingClientRect(); if (e.classList.contains('hide') || !b.width) continue; if (b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y) o.push(`under ${e.getAttribute('aria-label')}`); }
        if (window.__lumen.pt.promptPx < 12) o.push(`${window.__lumen.pt.promptPx} px`);
        return o;
      }, r);
      if (why.length) bad.push(`${biome}: "${s}": ${why.join('; ')}`);
      await page.evaluate(() => window.__lumen.pt.forcePrompt('')); await page.waitForTimeout(30);
    }
  }
  check(`r11 major 2 ${vp.width}x${vp.height}: all ${n} prompt lines fit on screen, clear of the buttons, at 12 px or more`, bad.length === 0, bad.slice(0, 4).join(' | '));
  await ctx.close();
}
// Review 20 major: on a phone, a tap can set Music and Effects to every value from 0 to 100 (− and + at 44 px or more).
{
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  const page = await ctx.newPage();
  await page.goto(`http://localhost:${PORT}/?tier=low&screen=settings&r=vol`);
  await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 }); await page.waitForTimeout(800);
  for (const which of ['music', 'effects']) {
    const idx = await page.evaluate((w) => window.__lumen.pt.menu.items?.findIndex((it) => it.text().toLowerCase().startsWith(w)), which);
    const btn = async (d) => { const r = await page.locator(`button[data-adjust="${d}"][data-i="${idx}"]`).boundingBox(); return r; };
    const seen = new Set(), sizes = [];
    const get = () => page.evaluate((w) => Math.round(window.__lumen.pt.music.getSettings()[w] * 100), which);
    for (const d of [-1, 1]) for (let k = 0; k < 24; k++) {
      const r = await btn(d); if (!r) break; sizes.push(Math.min(r.width, r.height));
      await page.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2); await page.waitForTimeout(40); seen.add(await get());
    }
    const all = Array.from({ length: 21 }, (_, i) => i * 5).every((v) => seen.has(v));
    check(`r20 major ${which}: taps reach every value 0..100 in 5 % steps, targets >= 44 px`, all && sizes.length > 0 && Math.min(...sizes) >= 44, JSON.stringify({ idx, seen: [...seen].sort((a, b) => a - b), min: Math.min(...sizes) }));
  }
  await ctx.close();
}
await browser.close(); server.kill();
process.exit(failed ? 1 : 0);
