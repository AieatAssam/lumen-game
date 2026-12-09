// Phone check in Playwright device emulation, touch only: start from the menu, move, jump, strike, pause and resume,
// open the controls screen; screenshots at 390x844 and 844x390. Env: PORT, OUT (dir), CPU (throttle rate, e.g. 4).
// Run after `npm run build`. Exit 1 on a failed step or console errors.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { chromium, devices } from 'playwright';

const PORT = Number(process.env.PORT ?? 4193), OUT = process.env.OUT ?? 'screenshots/mobile';
mkdirSync(OUT, { recursive: true });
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

// Review 9: with every power held, each biome's fight prompt stays clear of every touch button shown, both ways round.
for (const [tag, vp] of [['portrait', { width: 390, height: 844 }], ['landscape', { width: 844, height: 390 }]]) {
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: vp, deviceScaleFactor: 3 });
  const page = await ctx.newPage();
  const NEED = { forest: (s) => { s.mode = 'recover'; }, city: (s) => { s.mode = 'fenceTele'; }, caverns: (s) => { s.mode = 'sing'; }, peaks: (s) => { s.mode = 'soar'; s.phase = 2; }, core: (s) => { s.mode = 'drift'; } };
  for (const biome of Object.keys(NEED)) {
    await page.goto(`http://localhost:${PORT}/?menu=0&tier=low&biome=${biome}&nova=1&well=2&r=${tag}`);
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 }); await page.waitForTimeout(800);
    await page.evaluate(() => window.__lumen.dbg.touch?.root?.querySelectorAll?.('.lt-btn').forEach((e) => e.classList.remove('hide')));
    await page.evaluate(() => document.querySelectorAll('.lt-btn').forEach((e) => e.classList.remove('hide')));
    await page.evaluate(([f]) => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 6); new Function('s', `(${f})(s)`)(p.boss.s); p.boss.s.t = 0; p.boss.s.x = p.arena.x0 + 20; }, [NEED[biome].toString()]);
    let r = null; for (let i = 0; i < 30 && !r; i++) { await page.waitForTimeout(150); await page.evaluate(([f]) => new Function('s', `(${f})(s)`)(window.__lumen.pt.boss.s), [NEED[biome].toString()]); r = await page.evaluate(() => { const p = window.__lumen.pt; return p.prompt && p.need && p.promptText.startsWith(p.need.say.slice(0, 12)) && p.promptRect; }); }
    const bad = r ? await page.evaluate((r) => [...document.querySelectorAll('.lt-btn')].filter((e) => !e.classList.contains('hide') && e.getBoundingClientRect().width > 0).map((e) => [e.getAttribute('aria-label'), e.getBoundingClientRect()]).filter(([, b]) => b.left < r.x + r.w && b.right > r.x && b.top < r.y + r.h && b.bottom > r.y).map(([n]) => n), r) : ['no prompt'];
    check(`${tag} ${biome}: the fight prompt, every power held, clears every touch button`, bad.length === 0, `${bad.join(',')} ${JSON.stringify(r)}`);
  }
  await ctx.close();
}
await browser.close(); server.kill();
process.exit(failed ? 1 : 0);
