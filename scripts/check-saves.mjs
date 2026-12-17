// Save and handoff checks in headless Chromium (review 2: A2, A4, A5, A6, A19, B2, C1). Run after `npm run build`.
// Each scenario gets a fresh browser context (its own storage). Exit 1 on a failed scenario or console errors.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4176), KEY = 'lumen.progress', base = `http://localhost:${PORT}/`;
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
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
const run = (o) => JSON.stringify({ v: 2, seed: 1, bossDown: false, rev: 1, biome: 'forest', motes: 0, total: 0, upgrades: {}, powers: [], relit: [], taken: [], ...o });

async function scenario(name, { blocked = false, stored } = {}, body) {
  if (process.env.ONLY && !name.includes(process.env.ONLY)) return; // ONLY=<text>: run the scenarios whose name holds it
  const ctx = await browser.newContext({ viewport: { width: 640, height: 360 } });
  if (stored) await ctx.addInitScript(([k, v]) => { if (!sessionStorage.getItem('planted')) { localStorage.setItem(k, v); sessionStorage.setItem('planted', '1'); } }, [KEY, stored]);
  if (blocked) await ctx.addInitScript(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function (k, v) { if (k === 'lumen.progress') throw new Error('QuotaExceededError'); return set.call(this, k, v); }; });
  const page = await ctx.newPage(), errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  const ready = () => page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 });
  const pt = (f, a) => page.evaluate(f, a);
  const storedRun = () => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? 'null'), KEY);
  try { await body({ page, ready, pt, storedRun }); } catch (e) { check(`${name}: ran`, false, String(e).slice(0, 200)); }
  check(`${name}: no console errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
  await ctx.close();
}
// Walk past the exit of a biome whose boss is down: the transition fires on the next frames.
const leave = async (page) => {
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); });
  await page.waitForNavigation({ timeout: 30000 });
};

await scenario('r8 major 1: every power-up works the moment it is picked up', {}, async ({ page, ready, pt }) => {
  const NAME = { overcharge: 'Overcharge', swarm: 'Swarm', prism: 'Prism', magnet: 'Magnet', phoenix: 'Phoenix' };
  const seen = new Set();
  for (let seed = 1; seen.size < 5 && seed <= 10; seed++) {
    await page.goto(`${base}?menu=0&tier=low&biome=forest&seed=${seed}&r=${seed}`); await ready(); await page.waitForTimeout(600);
    const u = await pt(() => window.__lumen.pt.level.powerUps()[0]);
    if (!u || seen.has(u.kind)) continue;
    const k0 = await pt(() => ({ dmg: window.__lumen.pt.game.dmgK, light: window.__lumen.pt.lightDistance }));
    await pt((x) => window.__lumen.pt.game.respawn(x), u.x);
    let text = '';
    for (let i = 0; i < 20 && !text.startsWith(NAME[u.kind]); i++) { await page.waitForTimeout(150); text = await pt(() => window.__lumen.pt.promptText); }
    const r = await pt(() => ({ ups: [...window.__lumen.pt.game.ups], dmg: window.__lumen.pt.game.dmgK, light: window.__lumen.pt.lightDistance }));
    // Overcharge: the rendered light reaches twice as far at once, not after a reload.
    const live = r.ups.includes(u.kind) && (u.kind !== 'overcharge' || (r.dmg === 2 && k0.dmg === 1 && Math.abs(r.light - 2 * k0.light) < 0.5));
    r.light0 = k0.light;
    check(`r8 major 1: ${u.kind} is live at once and its line is shown`, live && text.startsWith(NAME[u.kind]), JSON.stringify({ ...r, text }));
    seen.add(u.kind);
  }
  check('r8 major 1: all five power-ups were picked up', seen.size === 5, [...seen].join(','));
});

await scenario('r8 major 2: power-ups end with their biome', { stored: run({ bossDown: true, rev: 2 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(600);
  const u = await pt(() => window.__lumen.pt.level.powerUps()[0]);
  await pt((x) => window.__lumen.pt.game.respawn(x), u.x); await page.waitForTimeout(600);
  const held = await pt(() => [...window.__lumen.pt.game.ups]);
  const b0 = await page.evaluate(() => window.__shell.builds);
  await pt(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); });
  await page.waitForFunction((b0) => window.__shell.builds > b0 && window.__lumen?.ready && window.__lumen.pt?.biome === 'city', b0, { timeout: 120000 }); await page.waitForTimeout(800);
  const r = await pt(() => ({ ups: [...window.__lumen.pt.game.ups], taken: [...window.__lumen.pt.progression.upsTaken] }));
  const s = await storedRun();
  check('r8 major 2: a biome finished holding a power-up: the next starts with none held or taken, in play and in the save', held.length === 1 && r.ups.length === 0 && r.taken.length === 0 && (s.ups ?? []).length === 0, JSON.stringify({ held, ...r, saved: s.ups }));
});

await scenario('r8 major 3: a missed Well is no lesson learned', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&biome=peaks&well=2`); await ready(); await page.waitForTimeout(800);
  // The Tempest soaring: the Well is its only counter.
  await pt(() => { const p = window.__lumen.pt, s = p.boss.s; p.game.respawn(p.arena.x0 + 6); s.mode = 'soar'; s.t = 0; s.phase = 2; s.x = p.arena.x0 + 30; s.y = 9; });
  let first = ''; for (let i = 0; i < 20 && !first; i++) { await page.waitForTimeout(150); first = await pt(() => window.__lumen.pt.prompt ?? ''); }
  // Cast it far from the Tempest (out of the auto-aim's reach), facing away.
  await pt(() => { window.__lumen.pt.game.wellCd = 0; window.__lumen.pt.boss.s.x = window.__lumen.pt.arena.x0 + 40; window.__lumen.pt.boss.s.mode = 'soar'; });
  // The respawn's veil drops presses made in the dark (r35 minor 2): cast once it is lifting.
  await page.waitForFunction(() => +getComputedStyle(document.getElementById('veil')).opacity < 0.99, null, { timeout: 15000 });
  await pt(() => { window.__lumen.pt.game.wellCd = 0; });
  await page.keyboard.down('KeyF'); await page.waitForTimeout(100); await page.keyboard.up('KeyF');
  await page.waitForTimeout(500);
  const cast = await pt(() => !!window.__lumen.pt.game.well || window.__lumen.pt.game.wellCd > 0);
  let back = ''; for (let i = 0; i < 40 && !back.startsWith('Closer'); i++) { await page.waitForTimeout(150); await pt(() => { const s = window.__lumen.pt.boss.s; if (s.mode !== 'soar') { s.mode = 'soar'; s.t = 0; } }); back = await pt(() => window.__lumen.pt.promptText); }
  check('r8 major 3: the soar prompt shows, a Well cast wide of the Tempest brings it back within 6 s worded for the miss', first === 'tempest-soar' && cast && back.startsWith('Closer'), JSON.stringify({ first, cast, back }));
  // Within reach, facing away: the Well lands under it and drags it down.
  await pt(() => { const p = window.__lumen.pt, g = p.game; g.wellCd = 0; p.boss.s.x = g.x + 4.5; p.boss.s.mode = 'soar'; p.boss.s.t = 0; });
  await page.keyboard.down('ArrowLeft'); await page.waitForTimeout(120); await page.keyboard.up('ArrowLeft');
  await page.keyboard.down('KeyF'); await page.waitForTimeout(100); await page.keyboard.up('KeyF'); await page.waitForTimeout(900);
  const m = await pt(() => window.__lumen.pt.boss.s.mode);
  check('r8 major 3: a Well cast 4.5 m from the soaring Tempest, facing away, lands under it and downs it', m === 'downed', m);
});

await scenario('r9/r10 minor: every tier step waits for the warnings to clear; a drop no longer needed is dropped', {}, async ({ page, ready, pt }) => {
  for (const [kind, slow] of [['auto drop, still slow', true], ['auto drop, frame rate recovered', false], ['benchmark step', null]]) {
    await page.goto(`${base}?menu=0&biome=forest&r=${slow}`); await ready(); await page.waitForTimeout(800);
    const t0 = await page.evaluate(() => window.__lumen.dbg.tier());
    await pt(() => { const p = window.__lumen.pt, s = p.boss.s; p.game.respawn(p.arena.x0 + 20); s.mode = 'slamTele'; s.t = 0; s.slamX = p.arena.x0 + 20; });
    await page.waitForTimeout(150);
    // Slow frames are held (or calm ones) for as long as the check runs.
    await page.evaluate((slow) => { const d = window.__lumen.dbg.dynres; if (slow !== null) setInterval(() => { d.calmNow = slow ? 0 : 1; }, 5); }, slow);
    const during = await page.evaluate((bench) => { const d = window.__lumen.dbg; if (bench) d.benchStep('low'); else d.dynres.onFloor(); return { tier: d.tier(), drawn: d.tele.drawn.length }; }, slow === null);
    await page.waitForTimeout(300);
    const still = await page.evaluate(() => window.__lumen.dbg.tier());
    await pt(() => { const s = window.__lumen.pt.boss.s; s.mode = 'dormant'; s.t = 0; });
    await page.waitForFunction(() => !window.__lumen.pt.tierDue && window.__lumen.dbg.tele.drawn.length === 0, null, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(500);
    const after = await page.evaluate(() => window.__lumen.dbg.tier());
    const want = slow === false ? after === t0 : after !== t0;
    check(`r10 minor ${kind}: asked under a live warning, nothing steps while it is drawn; then ${slow === false ? 'nothing steps' : 'it steps'}`, t0 !== 'low' && during.drawn > 0 && during.tier === t0 && still === t0 && want, JSON.stringify({ t0, during, still, after }));
  }
});

await scenario('r10 major 3: a jump-dash through every positional trigger registers it', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&dash=1&r=${biome}`); await ready(); await page.waitForTimeout(800);
    // A jump-dash: in the air before the trigger, dashing over it, landing past it.
    const through = async (x) => {
      await pt((x) => { const g = window.__lumen.pt.game; g.respawn(x - 6); }, x); await page.waitForTimeout(700);
      await page.keyboard.down('ArrowRight'); await page.keyboard.down('KeyZ'); await page.waitForTimeout(140);
      await page.keyboard.press('KeyC'); await page.waitForTimeout(300); await page.keyboard.up('KeyZ');
      await page.waitForFunction((x) => window.__lumen.pt.game.x > x + 2, x, { timeout: 15000 }).catch(() => {}); // until past it (headless frame rates are slow)
      await page.keyboard.up('ArrowRight'); await page.waitForTimeout(300);
    };
    const T = await pt(() => { const p = window.__lumen.pt; return { rest: p.level.restSpots().find((r) => r > p.game.checkpoint + 8), arena: p.arena.x0 + 2, up: p.level.powerUps()[0]?.x }; });
    for (const [name, x] of [['checkpoint', T.rest], ['arena checkpoint', T.arena]]) {
      if (x === undefined) continue;
      await through(x);
      const r = await pt(() => ({ cp: window.__lumen.pt.game.checkpoint, saved: window.__lumen.pt.progression.checkpoint, air: window.__lumen.pt.events.filter((e) => e.type === 'checkpoint' && e.air).length }));
      check(`r10 major 3 ${biome}: a jump-dash through the ${name} at ${x.toFixed(1)} sets it, and the save`, r.cp > x - 6 && r.saved === r.cp, JSON.stringify(r));
      if (name === 'arena checkpoint') { // r11 minor: registered in the air, and kept through a reload (Continue)
        // Registered in the air: the body carried over the arena checkpoint well above the ground.
        await page.goto(`${base}?menu=0&tier=low&biome=${biome}&dash=1&playtest&r=air${biome}`); await ready(); await page.waitForTimeout(600);
        await pt((x) => { const p = window.__lumen.pt, g = p.game, y = p.level.height(x) + 3.5; g.phys.teleport(x, y); g.x = x; g.y = y; }, x);
        await page.waitForTimeout(150);
        r.air = await pt(() => window.__lumen.pt.events.filter((e) => e.type === 'checkpoint' && e.air).length);
        await page.waitForTimeout(1200); await page.goto(`${base}?menu=0&tier=low&r=cont${biome}`); await ready(); await page.waitForTimeout(600); // Continue: the save, no biome named
        const back = await pt(() => window.__lumen.pt.game.checkpoint);
        check(`r11 minor ${biome}: the arena checkpoint registered airborne (${r.air} in the air) and survives a reload`, r.air > 0 && Math.abs(back - r.cp) < 0.01, JSON.stringify({ ...r, back }));
      }
    }
    if (T.up !== undefined && T.up < T.arena) { await through(T.up); const held = await pt(() => window.__lumen.pt.game.ups.size); check(`r10 major 3 ${biome}: a jump-dash over the first pickup takes it`, held === 1, `held ${held}`); }
  }
});

await scenario('r10/r11 major: lessons follow the route: the right technique before each crossing, Strike before the first foes', {}, async ({ page, ready, pt }) => {
  const at = async (biome, x, want, not) => {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&r=teach${x}`); await ready(); await page.waitForTimeout(800);
    await pt((x) => window.__lumen.pt.game.respawn(x), x);
    let txt = '', hit = false; for (let i = 0; i < 25; i++) { await page.waitForTimeout(200); txt = await pt(() => window.__lumen.pt.promptText); if (want.test(txt)) { hit = true; break; } }
    return { txt, ok: hit && !(not && not.test(txt)) };
  };
  await page.goto(`${base}?menu=0&tier=low&biome=caverns&seed=1&r=teach64`); await ready(); await page.waitForTimeout(800);
  await pt(() => window.__lumen.pt.game.respawn(64)); let seen72 = [];
  for (let i = 0; i < 20; i++) { await page.waitForTimeout(200); seen72.push(await pt(() => window.__lumen.pt.promptText)); }
  check('r11: before the caverns crystal bridge at 72, no jump-dash lesson (4 s)', !seen72.some((t) => /Too far/.test(t)), [...new Set(seen72)].join(' | '));
  const b = await at('caverns', 646, /Too far to jump/); check('r11: before the caverns chasm at 654, the jump-dash lesson', b.ok, b.txt);
  const c = await at('core', 64, /rafts/, /Too far/); check('r11: before the core channel at 73-81, the lift lesson, never jump-dash', c.ok, c.txt);
  // The forest's first foes, jump held throughout from the start: Strike is on screen before the first one is met.
  await page.goto(`${base}?menu=0&tier=low&biome=forest&seed=1&r=strike`); await ready(); await page.waitForTimeout(800);
  const first = await pt(() => Math.min(...window.__lumen.pt.crawlerXs()));
  await page.keyboard.down('ArrowRight'); await page.keyboard.down('Space');
  let said = false, hurt = false;
  for (let i = 0; i < 200 && !hurt; i++) {
    await page.waitForTimeout(50);
    const r = await pt((fx) => { const p = window.__lumen.pt; return { t: p.promptText, x: p.game.x, hp: p.game.combat.hp, max: p.game.maxHp ?? 99 }; }, first);
    if (/strike/i.test(r.t)) said = true;
    if (r.x > first - 1.5 || r.hp < 5) hurt = true;
  }
  await page.keyboard.up('Space'); await page.keyboard.up('ArrowRight');
  check(`r11: holding jump into the forest's first foes (x ${first.toFixed(1)}), Strike is taught before they are met`, said, `strike shown: ${said}`);
});

await scenario('r10 minor: a Well detonation and the burning field reach an open boss inside them, in every biome', {}, async ({ page, ready, pt }) => {
  const OPEN = { forest: 'recover', city: 'stuck', caverns: 'stunned', peaks: 'grounded', core: 'open' };
  for (const [biome, mode] of Object.entries(OPEN)) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=area`); await ready(); await page.waitForTimeout(800);
    const out = {};
    for (const src of ['well', 'burn']) {
      await pt(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 12); });
      await page.waitForTimeout(300);
      out[src] = await pt(([mode, src]) => {
        const p = window.__lumen.pt, g = p.game, s = p.boss.s; s.x = p.arena.x0 + 20; s.mode = mode; s.t = 0.01; if (src === 'well') s.y = p.arena.floor + 1; s.open = undefined;
        if ('low' in (p.boss.S ?? {})) s.y = p.boss.S.low;
        const hp = s.hp, y = p.arena.floor + 1;
        if (src === 'well') g.well = { x: s.x, y, t: 99, r: 4 }; else g.burn = { x: s.x, y, t: 0, next: 0 };
        return hp;
      }, [mode, src]);
      await page.waitForTimeout(120);
      out[src] = await pt((hp) => hp - window.__lumen.pt.boss.s.hp, out[src]);
    }
    check(`r10 minor ${biome}: the Well's detonation and the burning field hurt the open boss inside them`, out.well > 0 && out.burn > 0, JSON.stringify(out));
  }
});

await scenario('r10 minor: the tick a phase ends still counts for it (an Arc that fizzles as it ends; a Nova that lands as the Heart flares)', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&biome=caverns&arc=1&r=tick`); await ready(); await page.waitForTimeout(800);
  await pt(() => { const p = window.__lumen.pt, s = p.boss.s; p.game.respawn(p.arena.x0 + 14); s.x = p.arena.x0 + 22; s.mode = 'sing'; s.t = 0.01; s.phase = 2; });
  let id = ''; for (let i = 0; i < 20 && id !== 'geode-high'; i++) { await page.waitForTimeout(100); id = await pt(() => { window.__lumen.pt.boss.s.t = 0.01; return window.__lumen.pt.need?.id; }); }
  await pt(() => { const p = window.__lumen.pt; p.game.arcCd = 3; p.boss.s.mode = 'idle'; p.boss.s.t = 0; }); // cast, and the phase ends, in one tick
  await page.waitForTimeout(300);
  const geode = await pt(() => window.__lumen.pt.needMissed());
  await page.goto(`${base}?menu=0&tier=low&biome=core&nova=1&well=1&r=tick2`); await ready(); await page.waitForTimeout(800);
  await pt(() => { const p = window.__lumen.pt, s = p.boss.s; p.game.respawn(p.arena.x0 + 14); s.x = p.arena.x0 + 20; s.mode = 'drift'; s.t = 0.01; });
  let hid = ''; for (let i = 0; i < 20 && !hid.startsWith('heart-'); i++) { await page.waitForTimeout(100); hid = await pt(() => { window.__lumen.pt.boss.s.t = 0.01; return window.__lumen.pt.need?.id ?? ''; }); }
  await pt(() => { window.__lumen.pt.game.nova.t = 0; window.__lumen.pt.boss.s.t = 0.01; }); await page.waitForTimeout(60);
  await pt(() => { const p = window.__lumen.pt; p.game.nova.t = -1; p.boss.s.hp -= 3; p.boss.s.mode = 'flareTele'; p.boss.s.t = 0; }); // the Nova lands as drift ends in a flare
  await page.waitForTimeout(300);
  const heart = await pt(() => window.__lumen.pt.needMissed());
  check('r10 minor: an Arc cast on the tick the Geode leaves its high opening is recorded as a miss with Arc', id === 'geode-high' && geode.some(([k, a]) => k === 'geode-high' && a === 'arc'), JSON.stringify({ id, geode }));
  check('r10 minor: a Nova that hurt the Heart as its drift ended in a flare is a success, not a miss', hid.startsWith('heart-') && !heart.some(([k]) => k === hid), JSON.stringify({ hid, heart }));
});

await scenario('r11 major 5: Phoenix revives on the footing actually stood on (a bridge, beside a lift, at a lava lip), in every biome', {}, async ({ page, ready, pt }) => {
  const found = {};
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=phx`); await ready(); await page.waitForTimeout(800);
    const spots = await pt(() => {
      const p = window.__lumen.pt, o = {}; const C = [...Array(44).keys()].map((i) => p.level.chunk(i));
      const b = C.flatMap((c) => c.boxes).find((b) => b.kind === 'bridge'); if (b) o.bridge = { x: b.cx, y: b.cy + b.hy };
      const L = p.game.lifts[0]; if (L) o.lift = { x: L.l.cx, y: L.top, hx: L.l.hx };
      const lava = C.flatMap((c) => c.pits).find((q) => q.water !== undefined && q.x0 > 60 && !p.game.lifts.some((L) => L.l.cx > q.x0 && L.l.cx < q.x1)); if (lava) o.lava = { x: lava.x0, y: p.level.height(lava.x0 - 1) };
      return o;
    });
    for (const [kind, sp] of Object.entries(spots)) {
      found[`${biome} ${kind}`] = true;
      // Walk onto the footing (a bank first, for the lift), so the footing is recorded by standing, not by a respawn.
      await pt(([sp, kind]) => { const g = window.__lumen.pt.game; g.ups.add('phoenix');
        if (kind === 'lift') g.respawn(sp.x - sp.hx - 4); else if (kind === 'lava') g.respawn(sp.x - 4); else g.respawn(sp.x - 1.5, sp.y + 0.67); }, [sp, kind]);
      await page.keyboard.down('ArrowRight');
      const edge = kind === 'lift' ? sp.x - sp.hx - 1.5 : kind === 'lava' ? sp.x - 1.2 : sp.x;
      await page.waitForFunction((e) => window.__lumen.pt.game.x > e, edge, { timeout: 4000 }).catch(() => {}); // as far as it walks
      await page.keyboard.up('ArrowRight'); await page.waitForTimeout(300);
      const at = await pt(() => ({ x: window.__lumen.pt.game.x, y: window.__lumen.pt.game.y }));
      if (kind === 'lift') { await pt((sp) => { const g = window.__lumen.pt.game; g.phys.teleport(sp.x, sp.y + 0.7); g.x = sp.x; g.y = sp.y + 0.7; }, sp); await page.waitForTimeout(500); }
      const n0 = await pt(() => window.__lumen.pt.game.respawns);
      // The fall: dropped into what lies below, and the kill path takes it from there.
      await pt(() => { const p = window.__lumen.pt, g = p.game; const y = p.level.killY(g.x) - 1; g.phys.teleport(g.x, y); g.y = y; }); // the game moves from its own x, y
      await page.waitForFunction((n0) => window.__lumen.pt.game.respawns > n0, n0, { timeout: 8000 }).catch(() => {});
      const rev = await pt(() => ({ x: +window.__lumen.pt.game.x.toFixed(2), y: +window.__lumen.pt.game.y.toFixed(2), n: window.__lumen.pt.game.respawns }));
      const ok = rev.n > n0 && (kind === 'lift' ? Math.abs(rev.x - sp.x) > sp.hx && Math.abs(rev.x - sp.x) < 20 : Math.abs(rev.x - at.x) < 3 && Math.abs(rev.y - at.y) < 0.6);
      check(`r11 major 5 ${biome}: Phoenix after a fall ${kind === 'lift' ? 'from a lift revives on the bank beside it' : kind === 'bridge' ? 'off a bridge revives on the bridge' : 'into lava revives at its lip'}`, ok, JSON.stringify({ sp, at, rev, n0 }));
    }
  }
  check('r11 major 5: the sweep met a bridge in the caverns, a lift in the core, and lava', !!found['caverns bridge'] && !!found['core lift'] && Object.keys(found).some((k) => k.endsWith('lava')), JSON.stringify(Object.keys(found)));
});

await scenario('r13 major 1: a ground dash over a pit or lava leaves the ground; Phoenix never revives over a hazard', {}, async ({ page, ready, pt }) => {
  let entered = 0, revs = 0;
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&dash=1&r=dashpit`); await ready(); await page.waitForTimeout(800);
    const pits = await pt(() => { const p = window.__lumen.pt, L = p.level, out = []; for (let x = 20; x < p.arena.x0 - 10 && out.length < 4; x += 0.5) { const q = L.pitAt(x); if (q && !q.shallow && q.x1 - q.x0 >= 2.5 && !out.some((o) => o.x0 === q.x0)) out.push({ x0: q.x0, x1: q.x1 }); } return out; });
    for (const q of pits) {
      const r = await pt(async (q) => {
        const p = window.__lumen.pt, g = p.game, x = q.x0 - 0.7, y = p.level.height(x) + 1.0;
        g.respawn(x); g.ups.add('phoenix'); g.combat.invuln = 0;
        // The respawn's veil drops presses made in the dark (r35 minor 2): press once it is lifting.
        const veil = document.getElementById('veil'), tv = performance.now();
        while (+getComputedStyle(veil).opacity >= 0.99 && performance.now() - tv < 15000) await new Promise((r) => requestAnimationFrame(r));
        g.combat.invuln = 0;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight' }));
        await new Promise((r) => setTimeout(r, 120));
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft', key: 'Shift' }));
        await new Promise((r) => setTimeout(r, 60));
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ShiftLeft', key: 'Shift' }));
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight', key: 'ArrowRight' }));
        const L = p.level, bad = [], revives = [], t0 = performance.now(); let over = false, spent = false;
        while (performance.now() - t0 < 2500) {
          await new Promise((r) => requestAnimationFrame(r));
          const inPit = g.x > q.x0 + 0.55 && g.x < q.x1 - 0.55; // past the capsule's reach of either lip
          if (inPit) over = true;
          const onLift = g.lifts.some((K) => Math.abs(K.l.cx - g.x) < K.l.hx + 0.3);
          if (inPit && g.grounded && !onLift && ![-0.2, 0, 0.2].some((d) => L.boxBelow(g.x + d, g.y - 0.62)) && g.y - 0.62 > L.height(g.x) + 0.3) bad.push([+g.x.toFixed(2), +g.y.toFixed(2)]); // grounded over a lethal pit with no box underfoot
          if (inPit && !g.footingSafe(g.x, g.y) && g.safeX > q.x0 + 0.55 && g.safeX < q.x1 - 0.55 && !L.boxUnder(g.safeX, g.safeY - 0.62)) bad.push(['safe', +g.safeX.toFixed(2)]);
          if (!spent && !g.ups.has('phoenix')) { spent = true; revives.push({ x: +g.x.toFixed(2), safe: g.footingSafe(g.x, g.y) }); }
        }
        return { over, bad: bad.slice(0, 3), revives, deathsAfter: p.events.filter((e) => e.type === 'death').length };
      }, q);
      if (r.over) entered++; revs += r.revives.length;
      check(`r13 major 1 ${biome} pit ${q.x0.toFixed(1)}-${q.x1.toFixed(1)}: never grounded over the pit during or after the dash; any Phoenix revive is on safe footing`, !r.bad.length && r.revives.every((v) => v.safe), JSON.stringify(r));
    }
  }
  check('r13 major 1: the dashes carried the body over pits in the sweep', entered >= 3 && revs >= 3, `${entered} entered, ${revs} revives`);
});

await scenario('r14 major 1: a ground dash over any gap never earns jumpdash; a jump then a dash does', {}, async ({ page, ready, pt }) => {
  const press = async (codes, ms) => pt(async ([codes, ms]) => { for (const c of codes) window.dispatchEvent(new KeyboardEvent('keydown', { code: c })); await new Promise((r) => setTimeout(r, ms)); for (const c of codes) window.dispatchEvent(new KeyboardEvent('keyup', { code: c })); }, [codes, ms]);
  let gaps = 0;
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&dash=1&r=gdash`); await ready(); await page.waitForTimeout(800);
    const pits = await pt(() => { const p = window.__lumen.pt, L = p.level, out = []; for (let x = 20; x < p.arena.x0 - 10; x += 0.5) { const q = L.pitAt(x); if (q && !q.shallow && !out.some((o) => o.x0 === q.x0)) out.push({ x0: q.x0, x1: q.x1 }); } return out; });
    for (const q of pits) {
      await pt((q) => { const g = window.__lumen.pt.game; g.respawn(q.x0 - 0.7); g.combat.invuln = 99; }, q);
      await page.waitForTimeout(150);
      await pt(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight' })); await new Promise((r) => setTimeout(r, 80)); window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ShiftLeft' })); await new Promise((r) => setTimeout(r, 60)); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ShiftLeft' })); await new Promise((r) => setTimeout(r, 900)); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight' })); });
      gaps++;
    }
    const techs = await pt(() => window.__lumen.pt.techs);
    check(`r14 major 1 ${biome}: ground dashes over ${pits.length} gaps leave jumpdash unlearned`, !techs.includes('jumpdash'), JSON.stringify(techs));
  }
  check('r14 major 1: the sweep dashed over gaps', gaps >= 10, `${gaps}`);
  // Control: the caverns chasm crossed with a real jump and then a dash is credited.
  await page.goto(`${base}?menu=0&tier=low&biome=caverns&dash=1&r=jdash`); await ready(); await page.waitForTimeout(800);
  const q = await pt(() => { const L = window.__lumen.pt.level; for (let x = 640; x < 700; x += 0.25) { const p = L.pitAt(x); if (p && !p.shallow && p.x1 - p.x0 > 3.5) return { x0: p.x0, x1: p.x1 }; } return null; });
  await pt((q) => { const g = window.__lumen.pt.game; g.respawn(q.x0 - 1); g.combat.invuln = 99; }, q);
  await page.waitForTimeout(200);
  await pt(async () => { const d = (c) => window.dispatchEvent(new KeyboardEvent('keydown', { code: c })), u = (c) => window.dispatchEvent(new KeyboardEvent('keyup', { code: c })), w = (ms) => new Promise((r) => setTimeout(r, ms));
    const g = window.__lumen.pt.game; d('ArrowRight'); await w(120); d('Space'); await w(50); while (g.grounded || g.move.vy > 0.6) await new Promise((r) => requestAnimationFrame(r)); d('ShiftLeft'); await w(60); u('ShiftLeft'); await w(150); u('Space'); await w(1500); u('ArrowRight'); }); // dash at the apex: a real jump-dash, not a timing guess
  const after = await pt(() => ({ x: window.__lumen.pt.game.x, techs: window.__lumen.pt.techs }));
  check('r14 major 1 control: a jump then a dash over the caverns chasm earns jumpdash', !!q && after.x > q.x1 && after.techs.includes('jumpdash'), JSON.stringify({ q, after }));
});

await scenario('r14 major 2: a lethal hit mid-jump over a pit, water or lava revives the player standing safely (Phoenix)', {}, async ({ page, ready, pt }) => {
  let revived = 0;
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=phxhit`); await ready(); await page.waitForTimeout(800);
    const pits = await pt(() => { const p = window.__lumen.pt, L = p.level, out = []; for (let x = 20; x < p.arena.x0 - 10 && out.length < 3; x += 0.5) { const q = L.pitAt(x); if (q && !q.shallow && q.x1 - q.x0 >= 2.5 && !out.some((o) => o.x0 === q.x0)) out.push({ x0: q.x0, x1: q.x1, kind: q.water !== undefined ? 'water' : q.ember ? 'lava' : 'pit' }); } return out; });
    for (const q of pits) {
      const r = await pt(async (q) => {
        const p = window.__lumen.pt, g = p.game, w = (ms) => new Promise((r) => setTimeout(r, ms));
        g.respawn(q.x0 - 0.8); await w(150); g.ups.add('phoenix'); g.combat.invuln = 0;
        const n0 = p.events.filter((e) => e.type === 'death').length, r0 = g.respawns;
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight' })); window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Space' }));
        const t0 = performance.now(); let hitAt = null;
        while (performance.now() - t0 < 1500 && hitAt === null) { await new Promise((r) => requestAnimationFrame(r)); if (g.x > q.x0 + 0.6 && !g.grounded) { g.combat.hp = 1; g.combat.invuln = 0; g.combat.dashT = 0; g.damagePlayer(5, g.x + 1); hitAt = +g.x.toFixed(2); } }
        window.dispatchEvent(new KeyboardEvent('keyup', { code: 'Space' })); window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight' }));
        const spent = !g.ups.has('phoenix'), at = { x: +g.x.toFixed(2), y: +g.y.toFixed(2) };
        await w(2000); // neutral input: does the revived player stay up?
        return { hitAt, spent, at, safe: g.groundUnder(at.x, at.y), stood: g.grounded, fell: g.respawns - r0 > (spent ? 1 : 0) || p.events.filter((e) => e.type === 'death').length - n0 > 1, hp: g.combat.hp };
      }, q);
      if (r.spent) revived++;
      check(`r14 major 2 ${biome} ${q.kind} ${q.x0.toFixed(1)}: Phoenix after a lethal hit mid-jump leaves the player standing on safe ground (or is kept)`, r.hitAt !== null && (!r.spent || (r.safe && r.stood && !r.fell)), JSON.stringify(r));
    }
  }
  // r15 major 2: standing on the lip, a lethal hit from the land side; the revive must not slide over the edge.
  for (const biome of ['city', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=phxlip`); await ready(); await page.waitForTimeout(800);
    const r = await pt(async () => {
      const p = window.__lumen.pt, g = p.game, L = p.level, w = (ms) => new Promise((r) => setTimeout(r, ms));
      let q = null; for (let x = 40; x < p.arena.x0 - 10 && !q; x += 0.5) { const k = L.pitAt(x); if (k && !k.shallow) q = k; }
      for (let x = q.x0 - 0.3; x > q.x0 - 4; x -= 0.25) { g.respawn(x); await w(300); if (g.grounded && g.footingSafe(g.x, g.y) && g.x < q.x0) break; } // the nearest standing spot on the lip
      g.ups.add('phoenix'); g.combat.hp = 1; g.combat.invuln = 0; g.combat.dashT = 0;
      const r0 = g.respawns; g.damagePlayer(5, g.x - 1); const spent = !g.ups.has('phoenix'), x0 = g.x;
      await w(2000);
      return { pit: q.x0, x0, x: +g.x.toFixed(2), spent, stood: g.grounded, fell: g.respawns > r0 + (spent && g.x !== x0 ? 1 : 0), safe: g.footingSafe(g.x, g.y) };
    });
    check(`r15 major 2 ${biome}: a lethal hit on the lip toward the pit: Phoenix leaves the player standing, not sliding in`, r.spent && r.stood && !r.fell && r.safe && r.x < r.pit, JSON.stringify(r));
  }
  check('r14 major 2: Phoenix revived after lethal hits in the sweep', revived >= 8, `${revived}`);
});

await scenario('r15 major 3: the Well blast damages everything its pull holds, cast low and mid-air', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'city', 'peaks']) for (const lift of [0.4, 3.2]) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&well=1&r=wellb`); await ready(); await page.waitForTimeout(800);
    const r = await pt(async (lift) => {
      const p = window.__lumen.pt, g = p.game, w = (ms) => new Promise((r) => setTimeout(r, ms));
      const xs = p.crawlerXs().filter((x) => x > 15).sort((a, b) => a - b); if (!xs.length) return null;
      const cx = xs[0]; g.respawn(cx - 5); g.combat.invuln = 99; await w(200);
      const hits = []; const orig = g.onEnemyHit; g.onEnemyHit = (h) => { hits.push(+h.x.toFixed(1)); orig(h); };
      g.well = { x: cx, y: p.level.height(cx) + lift, t: 0, r: 4 };
      let held = 0;
      while (g.well) { const T = []; g.enemies?.arcTargets(T, () => {}); g.flyers?.arcTargets(T, () => {}); held = T.filter((t) => Math.hypot(t.x - g.well.x, t.y - g.well.y) <= g.well.r).length; await new Promise((r) => requestAnimationFrame(r)); g.combat.invuln = 99; }
      g.onEnemyHit = orig;
      return { held, hits: hits.length };
    }, lift);
    check(`r15 major 3 ${biome} well ${lift} m up: every foe held at the blast takes damage`, !!r && r.held > 0 && r.hits >= r.held, JSON.stringify(r));
  }
});

await scenario('r17 major 3: a storage write that throws (quota full) while changing volume applies it and never freezes the game', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&biome=forest&r=quota`); await ready(); await page.waitForTimeout(800);
  const r = await pt(async () => {
    const p = window.__lumen.pt, w = (ms) => new Promise((r) => setTimeout(r, ms));
    const orig = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); };
    let err = null; try { p.music.setSettings({ ...p.music.getSettings(), music: 0.37 }); } catch (e) { err = String(e); }
    const t0 = window.__lumen.time; await w(1500); const t1 = window.__lumen.time;
    Storage.prototype.setItem = orig;
    return { err, music: p.music.getSettings().music, advanced: +(t1 - t0).toFixed(2) };
  });
  check('r17 major 3: the volume applies in memory, nothing throws, and the simulation keeps running', r.err === null && r.music === 0.37 && r.advanced > 0.5, JSON.stringify(r));
});

await scenario('r18 major: at 0 % music and effects no audio path reaches the output, in every biome', {}, async ({ page, ready, pt }) => {
  await page.addInitScript(() => { // record the real graph: every node-to-node connection made
    const E = (window.__edges = []), c = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...a) { if (to instanceof AudioNode) E.push([this, to]); return c.call(this, to, ...a); };
  });
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=mute`); await ready(); await page.waitForTimeout(600);
    await page.keyboard.press('ArrowRight'); await page.waitForTimeout(2500); // a gesture starts sound; the bed and score build
    const r = await pt(async () => {
      const p = window.__lumen.pt; p.music.setSettings({ music: 0, effects: 0 });
      p.music.tick(); await new Promise((r) => setTimeout(r, 4000)); // thunder, gale, menu ticks: sources made while muted too
      const E = window.__edges, dest = E.find(([, t]) => t instanceof AudioDestinationNode)?.[1];
      if (!dest) return { state: window.__lumen.audio().state, edges: E.length };
      const muted = (n) => n instanceof GainNode && n.gain.value < 1e-3, out = new Map();
      for (const [a, b] of E) (out.get(a) ?? out.set(a, []).get(a)).push(b);
      const hasIn = new Set(E.map(([, b]) => b)), sources = [...out.keys()].filter((n) => !hasIn.has(n));
      const seen = new Set(), stack = sources.filter((n) => !muted(n)); let leak = null;
      while (stack.length && !leak) { const n = stack.pop(); if (seen.has(n)) continue; seen.add(n); if (n === dest) { leak = true; break; } for (const m of out.get(n) ?? []) if (!muted(m)) stack.push(m); }
      return { state: window.__lumen.audio().state, edges: E.length, sources: sources.length, leak: !!leak };
    });
    check(`r18 major ${biome}: with music and effects at 0, no source reaches the output (${r.sources} sources, ${r.edges} connections)`, r.state === 'running' && r.edges > 20 && r.leak === false, JSON.stringify(r));
  }
});

await scenario('r18 minor: a damaged #run= fragment falls back to the save and the game starts', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&r=frag#run=%`); await ready(); await page.waitForTimeout(1500);
  const r = await pt(() => ({ t: window.__lumen.time, shell: [...document.querySelectorAll('div[data-shell]')].filter((e) => /graphics device/.test(e.textContent) && getComputedStyle(e).display !== 'none').length }));
  check('r18 minor: the game runs and no graphics-reset notice shows', r.t > 0.5 && r.shell === 0, JSON.stringify(r));
});

await scenario('r19 major: stopping at any shrine makes it the checkpoint; quit and continue resume there', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&r=shr`); await ready(); await page.waitForTimeout(500);
    const xs = await pt(() => window.__lumen.pt.shrines.map((s) => s.x));
    const got = [];
    for (const sx of xs) { // walk up to it from 6 m back, stop 1.2 m short (inside the 1.8 m the menu opens at)
      await pt((sx) => { const g = window.__lumen.pt.game; g.respawn(sx - 6); }, sx); await page.waitForTimeout(300);
      await page.keyboard.down('ArrowRight');
      await page.waitForFunction((sx) => window.__lumen.pt.game.x >= sx - 1.2, sx, { timeout: 8000 }).catch(() => {});
      await page.keyboard.up('ArrowRight'); await page.waitForTimeout(400);
      got.push(await pt(() => { const p = window.__lumen.pt; return { x: p.game.x, cp: p.progression.checkpoint, sx: 0 }; }));
      got.at(-1).sx = sx;
    }
    const bad = got.filter((g) => g.sx > 20 && !(g.cp >= g.sx - 2.5)); // an unset checkpoint fails too (the start shrine is the start)
    check(`r19 major ${biome}: each of ${xs.length} shrines is the checkpoint once reached`, xs.length > 0 && bad.length === 0, JSON.stringify(bad.length ? bad : got).slice(0, 300));
    // Quit at the first shrine and Continue: the run resumes there, not back at the biome's start.
    const sx = xs.find((x) => x > 20); // the first shrine ahead, on a fresh run: walk up to it, quit, continue
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&r=shq`); await ready(); await page.waitForTimeout(500);
    await pt((sx) => { window.__lumen.pt.game.respawn(sx - 6); }, sx); await page.waitForTimeout(300);
    await page.keyboard.down('ArrowRight');
    await page.waitForFunction((sx) => window.__lumen.pt.game.x >= sx - 1.2, sx, { timeout: 8000 }).catch(() => {});
    await page.keyboard.up('ArrowRight'); await page.waitForTimeout(400);
    await pt(() => { window.__lumen.pt.menu.hooks.quit(); }); // the menu's own Quit (it saves and goes to the title)
    await page.waitForURL((u) => !String(u).includes('r=shq'), { timeout: 30000 }); await ready(); await page.waitForTimeout(600);
    await pt(() => { window.__lumen.pt.menu.hooks.continueGame(); }); // and its Continue
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt?.game && !window.__lumen.pt.menu.open, null, { timeout: 60000 }).catch(() => {}); await page.waitForTimeout(800);
    const back = await pt(() => ({ x: window.__lumen.pt.game.x, biome: window.__lumen.pt.biome }));
    check(`r19 major ${biome}: quit at the shrine (x=${sx.toFixed(1)}) continues there`, back.biome === biome && Math.abs(back.x - sx) < 3, JSON.stringify(back));
  }
});

await scenario('r23 major 3: once a boss wakes the arena is sealed, and a passive player anywhere inside is hit', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&r=q5&at=814`); await ready(); await page.waitForTimeout(1500);
    const r = await pt(() => {
      const p = window.__lumen.pt, g = p.game, a = p.arena, L = p.level, out = { biome: p.biome, x0: a.x0, x1: a.x1 };
      const idle = { move: 0, jumpPressed: false, jumpHeld: false, attack: false };
      const put = (x) => { const y = L.height(x) + 0.62; g.x = x; g.phys.teleport(x, y); g.y = y; };
      put(a.x0 + 12);
      let k = 0; while (!g.sealed && k++ < 600) g.step(idle);
      out.sealedAfter = k; out.sealVisible = p.sealMesh.visible;
      // Try to leave: run and dash west into the seal for 4 s.
      const orig = g.onRespawn; g.onRespawn = () => { (out.resp ??= []).push([+g.x.toFixed(1), +g.y.toFixed(1), /\.die /.test(new Error().stack) ? 'fall' : 'hit']); orig?.(); };
      let minX = Infinity; for (let i = 0; i < 240; i++) { g.combat.hp = 5; g.step({ move: -1, jumpPressed: i % 40 === 0, jumpHeld: i % 40 < 20, attack: false, dash: i % 30 === 0 }); minX = Math.min(minX, g.x); if (!g.sealed && out.drop === undefined) out.drop = { i, x: +g.x.toFixed(2), y: +g.y.toFixed(2), prev: [+g.prevX.toFixed(2), +g.prevY.toFixed(2)], kill: +L.killY(g.prevX).toFixed(2), h: +L.height(g.prevX).toFixed(2), cp: g.checkpoint, mode: g.boss?.s?.mode, hp: g.combat.hp }; }
      out.minX = +minX.toFixed(2); out.heldIn = minX > a.x0;
      // Coverage: a player standing still at each spot in the sealed arena is hit within 45 s.
      out.safe = [];
      for (const x of [...Array(Math.ceil((a.x1 - 1 - a.x0 - 0.8) / 3)).keys()].map((k) => a.x0 + 0.8 + k * 3).concat([a.x1 - 0.3])) { // to the far wall
        g.combat.hp = 5; g.combat.invuln = 0; put(x);
        let t = 0; const hp0 = g.combat.hp;
        while (t < 45 * 60 && g.combat.hp >= hp0 && g.sealed) { g.step(idle); t++; if (Math.abs(g.x - x) > 0.6) put(x); }
        (out.s ??= []).push([+x.toFixed(1), +(t / 60).toFixed(1), g.combat.hp, g.respawns, +g.x.toFixed(2), g.sealed]);
        if (g.combat.hp >= hp0) out.safe.push(+x.toFixed(1));
        if (!g.sealed) { out.unsealed = +x.toFixed(1); break; }
      }
      // Cleanup: the player's death lowers the seal; so does the boss's (it rises again only on a new waking).
      g.combat.hp = 5; put(a.x0 + 12); for (let i = 0; i < 120 && !g.sealed; i++) g.step(idle);
      g.combat.invuln = 0; g.combat.hp = 1; g.damagePlayer(1, g.x + 1); for (let i = 0; i < 5; i++) g.step(idle);
      out.afterDeath = g.sealed;
      put(a.x0 + 12); for (let i = 0; i < 240 && !g.sealed; i++) g.step(idle);
      out.resealed = g.sealed;
      g.boss.s.hp = 0; g.boss.s.mode = 'dead'; for (let i = 0; i < 5; i++) { g.combat.invuln = 99; g.step(idle); }
      out.afterBossDeath = g.sealed;
      return out;
    });
    check(`r23 major 3 ${biome}: the seal rises on waking, shows, and holds the player in`, r.sealedAfter < 600 && r.sealVisible && r.heldIn, JSON.stringify(r));
    check(`r23 major 3 ${biome}: no spot in the sealed arena is safe from the boss (passive player hit within 45 s at every 3 m)`, r.safe.length === 0 && r.unsealed === undefined && r.afterDeath === false && r.resealed === true && r.afterBossDeath === false, JSON.stringify(r));
  }
});
await scenario('r23 major 2: no menu opens during the Core ending (Kindle at the shrine, Pause, Escape)', { stored: run({ biome: 'core', bossDown: true, rev: 9, powers: ['dash', 'arc', 'well'] }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  const r = await pt(async () => {
    const p = window.__lumen.pt, g = p.game, t0 = performance.now(); let opened = 0, samples = 0, tried = 0, nearShrine = 0;
    const sh = p.shrines.filter((s) => s.g.visible).sort((a, b) => Math.abs(a.x - g.x) - Math.abs(b.x - g.x))[0];
    const key = (code) => { window.dispatchEvent(new KeyboardEvent('keydown', { code, key: code === 'KeyE' ? 'e' : code })); window.dispatchEvent(new KeyboardEvent('keyup', { code, key: code === 'KeyE' ? 'e' : code })); };
    while (performance.now() - t0 < 30000 && window.__lumen?.pt === p) {
      key(samples % 2 ? 'KeyE' : 'Escape');
      if (window.__lumen?.pt !== p) break; // the ending is over: the title page
      if (p.menu.open) opened++;
      for (const sc of ['pause', 'shrine', 'settings', 'controls', 'confirm', 'main']) { p.menu.show(sc); tried++; if (p.menu.open) { opened++; p.menu.close(); } }
      await new Promise((r) => setTimeout(r, 250)); samples++;
      if (p.menu.open) opened++;
    }
    return { opened, samples, tried, shrine: sh?.x };
  });
  check('r23 major 2: Kindle, Pause and every menu screen, tried every 0.25 s through the ending, open nothing: the one guard turned each away', r.opened === 0 && r.tried > 300 && r.samples > 60, JSON.stringify(r));
});
await scenario('r22 major 2: no pause opens during the Core ending', { stored: run({ biome: 'core', bossDown: true, rev: 9, powers: ['dash', 'arc', 'well'] }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  // The ending starts on load (the boss is down); pause keys and taps every 0.25 s must not open the menu.
  const r = await pt(async () => {
    const p = window.__lumen.pt, t0 = performance.now(); let opened = 0, samples = 0, flood = 0;
    const fl = [...document.body.children].find((e) => e.style.background === 'rgb(255, 246, 230)' || e.style.background === '#fff6e6');
    while (performance.now() - t0 < 30000) {
      window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Escape', key: 'Escape' }));
      await new Promise((r) => setTimeout(r, 250)); samples++;
      if (p.menu.open) opened++;
      flood = Math.max(flood, Number(fl?.style.opacity || 0));
    }
    return { opened, samples, flood };
  });
  check('r22 major 2: no pause opens during the Core ending (every 0.25 s for 30 s)', r.opened === 0 && r.flood > 0.5, JSON.stringify(r));
});
await scenario('r21 major 1: Enter on the title never deletes a save without confirmation', { stored: run({ biome: 'core', done: true, bossDown: true, rev: 9, powers: ['dash', 'arc', 'well'] }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?tier=low`); await ready();
  // The finished save: Enter (New Game's position) must open the confirmation, not begin anew.
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  const raw = await page.evaluate((k) => localStorage.getItem(k), KEY);
  const confirm = await page.getByRole('button', { name: /Begin anew/ }).count();
  check('r21 major 1: a finished save survives Enter on the title (the confirm screen opens)', confirm > 0 && raw && raw.includes('"done":true'), JSON.stringify({ confirm, kept: raw?.slice(0, 80) }));
});
await scenario('r28 minor 1: an old save’s moved mote marks only its replacement, once', { stored: run({ rev: 2, motes: 1, total: 1, taken: ['m238.10'] }) }, async ({ page, ready, pt }) => {
  const look = async () => { await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(400); return pt(() => [...window.__lumen.pt.progression.taken]); };
  const a = await look(); await pt(() => window.__lumen.pt.save?.()); const b = await look();
  const ok = (t) => t.includes('m229.90') && !t.includes('m237.49') && !t.includes('m238.10');
  check('r28 minor 1: m238.10 (moved by the spacing rule) marks m229.90 taken, not the unchanged m237.49, and stays spent on reload', ok(a) && ok(b) && a.length === 1 && b.length === 1, JSON.stringify({ a, b }));
});

await scenario('r29 minor 1: seed 5, an old mote maps by chunk and slot', { stored: run({ seed: 5, rev: 2, motes: 2, total: 2, taken: ['m1159.76', 'm709.53'] }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(400);
  const t = await pt(() => [...window.__lumen.pt.progression.taken]);
  check('r29 minor 1: m1159.76 marks its slot\'s mote m1179.06 (not m1142.33); m709.53, whose slot is empty now, hides nothing', JSON.stringify([...t].sort()) === JSON.stringify(['m1179.06', 'm709.53']), JSON.stringify(t));
});

await scenario('r32 minor 8: a live step to Low rebuilds the Forest chunks and strips the swarm', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&biome=forest&tier=high&swarm=4`); await ready(); await page.waitForTimeout(800);
  await page.evaluate(() => window.__lumen.dbg.benchStep('low'));
  await page.waitForFunction(() => window.__lumen.dbg.tier() === 'low', null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const r = await pt(() => { const p = window.__lumen.pt; return { dressed: p.crawlers.list.filter((c) => c.kind === 'swarm' && c.mesh.children.length > 0).length, swarm: p.crawlers.list.filter((c) => c.kind === 'swarm').length, x: p.game.x }; });
  check('r32 minor 8: after the step no swarm crawler keeps its crest or eyes, and play goes on', r.swarm > 0 && r.dressed === 0 && Number.isFinite(r.x), JSON.stringify(r));
});

await scenario('r35 minor 2: no movement while the respawn veil is fully dark; a press in the dark is dropped', {}, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&biome=forest&tier=low`); await ready(); await page.waitForTimeout(1200);
  await page.evaluate(() => { const g = window.__lumen.pt.game; g.respawn(g.x + 30); });
  await page.keyboard.down('ArrowRight');
  // Sample each frame: the hero's x while the veil's opacity is still 1.
  const r = await page.evaluate(() => new Promise((done) => { const g = window.__lumen.pt.game, v = document.getElementById('veil'), x0 = g.x; let moved = 0, n = 0;
    const f = () => { const o = +getComputedStyle(v).opacity; if (o >= 0.999) { moved = Math.max(moved, Math.abs(g.x - x0)); n++; requestAnimationFrame(f); } else done({ moved, n }); }; f(); }));
  await page.keyboard.up('ArrowRight');
  check('r35 minor 2: the hero stays put while the veil is fully dark', r.n > 3 && r.moved < 0.005, JSON.stringify(r));
});

await scenario('r24 major: a stale title never writes over a newer save', { stored: run({ biome: 'core', done: true, bossDown: true, rev: 9, powers: ['dash'] }) }, async ({ page, ready }) => {
  const res = [];
  let rev = 10;
  for (const act of ['newGamePlus', 'continueGame', 'newGame']) {
    rev += 10;
    await page.goto(`${base}?tier=low`); await ready(); await page.waitForTimeout(400);
    // Another tab saves a newer run after this title was built.
    await page.evaluate(([k, v]) => localStorage.setItem(k, v), [KEY, run({ biome: 'peaks', rev, checkpoint: 400 })]);
    const nav = page.waitForNavigation({ timeout: 8000 }).then(() => true, () => false);
    await page.evaluate((a) => window.__lumen.pt.menu.hooks[a](), act);
    const navigated = await nav; await ready().catch(() => {}); await page.waitForTimeout(1500);
    const raw = await page.evaluate((k) => localStorage.getItem(k), KEY);
    const title = await page.evaluate(() => ({ rev: window.__lumen.pt?.progression?.rev, started: window.__lumen.started, menu: !!document.querySelector('.lm-menu, [class*=menu]') }));
    res.push({ act, title, rebuilt: title.rev === rev, navigated, kept: !!raw && raw.includes(`"rev":${rev}`) && raw.includes('"peaks"'), url: page.url().replace(base, '') });
  }
  check('r24 major: NG+, Continue and New Game on a stale title rebuild it from the newer save instead of writing', res.every((r) => r.kept && r.navigated && r.rebuilt && !r.url.includes('fresh')), JSON.stringify(res));
});
await scenario('r21 major 1b: an unfinished save survives Enter on the title', { stored: run({ biome: 'peaks', rev: 4 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?tier=low`); await ready();
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  const raw = await page.evaluate((k) => localStorage.getItem(k), KEY);
  const confirm = await page.getByRole('button', { name: /Begin anew/ }).count();
  check('r21 major 1b: an unfinished save survives Enter on the title (Continue is first, confirm one step away)', confirm === 0 && raw && raw.includes('"rev":4'), JSON.stringify({ confirm, kept: raw?.slice(0, 60) }));
});

await scenario('r21 major 2: a quit while grounded resumes within 5 m, every 5 m in every biome', {}, async ({ page, ready, pt }) => {
  for (const [biome, seed] of [['city', 2], ['forest', 1], ['city', 1], ['caverns', 1], ['peaks', 1], ['core', 1]]) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=${seed}&r=q5`); await ready(); await page.waitForTimeout(400);
    const res = await pt(() => {
      const p = window.__lumen.pt, g = p.game, L = p.level, out = { n: 0, bad: [] };
      const end = p.resumeMax + 22; // past the end wall
      for (let x = 10; x <= end; x += 5) {
        g.respawn(x); g.x = x; g.phys.teleport(x, L.height(x) + 0.62); g.y = L.height(x) + 0.62; g.phys.contacts = { ...g.phys.contacts, grounded: true };
        const qp = g.quitPoint(), q = qp.x, r = qp.y !== undefined && p.standable(q, qp.y) ? q : p.resumeX(q), ref = Math.min(x, p.resumeMax), dist = Math.abs(r - ref); // past the end wall the quit clamps to it
        out.n++; if (dist > 5 || !p.resumeOK(q)) out.bad.push([x, q, r]);
      }
      return out;
    });
    check(`r21 major 2 ${biome} seed ${seed}: quit every 5 m (${res.n} samples) resumes within 5 m`, res.n > 20 && res.bad.length === 0, JSON.stringify(res.bad.slice(0, 4)));
  }
});

await scenario('r25 major: a grounded quit on any surface resumes on it', {}, async ({ page, ready, pt }) => {
  const runs = [];
  for (const biome of ['forest', 'caverns', 'city', 'peaks', 'core']) for (const seed of [1, 7, 15]) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=${seed}&r=q5`); await ready(); await page.waitForTimeout(400);
    const res = await pt(() => {
      const p = window.__lumen.pt, g = p.game, L = p.level, idle = { move: 0, jumpPressed: false, jumpHeld: false, attack: false };
      const out = { n: 0, kinds: {}, bad: [], skip: {} };
      const boxes = [], lifts = [];
      for (let i = 0; i < 80; i++) { let c; try { c = L.chunk(i); } catch { break; } boxes.push(...c.boxes); lifts.push(...c.lifts); }
      for (let x = 2; x <= p.resumeMax + 2; x += 2) {
        // The surfaces a figure can stand on at x: the ground (outside lethal pits), every box top, a lift deck.
        const tops = [];
        const pit = L.pitAt(x);
        if (!pit || pit.shallow) tops.push([pit ? 'pool' : 'ground', L.height(x)]);
        for (const b of boxes) if (Math.abs(x - b.cx) < b.hx - 0.2) tops.push([pit ? 'bridge' : 'platform', b.cy + b.hy]);
        if (out.n === 0 && x > 100) out.first = [x, tops.length];
        for (const l of lifts) if (Math.abs(x - l.cx) < l.hx - 0.2) tops.push(['lift', null]);
        for (const [kind, top] of tops) {
          let y;
          if (kind === 'lift') { const L2 = g.lifts.find((q) => Math.abs(q.l.cx - x) < q.l.hx); if (!L2) continue; y = L2.top + 0.62; }
          else y = top + 0.62;
          g.respawn(x, y); g.checkpoint = 0; g.checkpointY = undefined; g.combat.invuln = 99;
          // Arrive the way a player does: the last safe footing is the bank or deck behind, then stand here.
          let sx = x; while (sx > 2 && !p.standable(sx, L.height(sx) + 0.62)) sx -= 0.25; g.safeX = sx; g.safeY = L.height(sx) + 0.62;
          for (let i = 0; i < 6; i++) g.step(idle);
          if (!(g.move.grounded && g.phys.contacts.grounded) || Math.abs(g.x - x) > 0.6) { const k = !g.phys.contacts.grounded ? 'air' : 'moved'; out.skip[k] = (out.skip[k] ?? 0) + 1; continue; } // not a grounded stand
          const q = g.quitPoint();
          const r = q.y !== undefined && p.standable(q.x, q.y) ? q.x : p.resumeX(q.x);
          out.n++; out.kinds[kind] = (out.kinds[kind] ?? 0) + 1;
          if (Math.abs(r - g.x) > 5 + (kind === 'lift' ? 30 : 0) || (q.y !== undefined && !p.standable(q.x, q.y))) out.bad.push([kind, +g.x.toFixed(2), q, +r.toFixed(2)]);
        }
      }
      return out;
    });
    runs.push({ biome, seed, ...res, bad: res.bad.length }); console.log(JSON.stringify({ biome, seed, skip: res.skip, first: res.first }));
    check(`r25 major ${biome} seed ${seed}: quit every 2 m on every surface (${res.n} stands ${JSON.stringify(res.kinds)}) resumes within 5 m`, res.n > 200 && res.bad.length === 0, JSON.stringify(res.bad.slice(0, 4)));
  }
});
await scenario('r25 major b: quit on the Peaks rope bridge and continue resumes on the deck', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&biome=peaks&seed=1&at=600`); await ready(); await page.waitForTimeout(600);
  const before = await pt(() => {
    const p = window.__lumen.pt, g = p.game, L = p.level, idle = { move: 0, jumpPressed: false, jumpHeld: false, attack: false };
    const pit = L.pitAt(689), b = [...Array(80).keys()].flatMap((i) => L.chunk(i).boxes).find((q) => Math.abs(689 - q.cx) < q.hx);
    const y = b.cy + b.hy + 0.62; g.x = g.prevX = 689; g.y = g.prevY = y; g.phys.teleport(689, y);
    for (let i = 0; i < 30; i++) g.step(idle);
    return { x: g.x, y: g.y, pit: !!pit && !pit.shallow, grounded: g.phys.contacts.grounded };
  });
  await page.evaluate(() => window.__lumen.pt.menu.hooks.quit());
  await page.waitForTimeout(1500); await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(800);
  const after = await pt(() => { const g = window.__lumen.pt.game; return { x: g.x, y: g.y, respawns: g.respawns }; });
  check('r25 major b: the bridge quit at x=689 resumes on the deck within 5 m, not at the shrine, and never dies (review 26)', before.pit && before.grounded && Math.abs(after.x - before.x) < 5 && Math.abs(after.y - before.y) < 0.5 && after.respawns === 0, JSON.stringify({ before, after }));
});
await scenario('r26 major: continue on any surface spawns cleanly (no death, HP or power-up change in 2 s, never inside rock)', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'caverns', 'city', 'peaks', 'core']) for (const seed of [1, 7, 15]) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=${seed}&r=q5`); await ready(); await page.waitForTimeout(400);
    const res = await pt(() => {
      const p = window.__lumen.pt, g = p.game, L = p.level, idle = { move: 0, jumpPressed: false, jumpHeld: false, attack: false };
      for (const e of [...p.crawlers.list, ...p.flyers.list]) { e.active = false; e.mesh.visible = false; try { e.collider.setEnabled(false); } catch {} }
      const out = { n: 0, kinds: {}, bad: [] };
      const boxes = [], lifts = [];
      for (let i = 0; i < 80; i++) { let c; try { c = L.chunk(i); } catch { break; } boxes.push(...c.boxes); lifts.push(...c.lifts); }
      const W = g.phys.world, C = g.phys.collider, S = C.shape, small = new S.constructor(S.halfHeight, S.radius - 0.06);
      const inside = () => { let hit = false; W.intersectionsWithShape(C.translation(), C.rotation(), small, () => { hit = true; return false; }, undefined, undefined, C); return hit; };
      for (let x = 2; x <= p.resumeMax + 2; x += 2) {
        const tops = [], pit = L.pitAt(x);
        if (!pit || pit.shallow) tops.push([pit ? 'pool' : 'ground', L.height(x)]);
        for (const b of boxes) if (Math.abs(x - b.cx) < b.hx - 0.2) tops.push([pit ? 'bridge' : 'platform', b.cy + b.hy]);
        for (const l of lifts) if (Math.abs(x - l.cx) < l.hx - 0.2) tops.push(['lift', null]);
        for (const [kind, top] of tops) {
          let y;
          if (kind === 'lift') { const L2 = g.lifts.find((q) => Math.abs(q.l.cx - x) < q.l.hx); if (!L2) continue; y = L2.top + 0.62; } else y = top + 0.62;
          if (kind !== 'lift' && !p.standable(x, y)) continue; // inside a block: nowhere a player stands
          g.respawn(x, y); g.checkpoint = 0; g.checkpointY = undefined; g.combat.invuln = 99;
          let sx = x; while (sx > 2 && !p.standable(sx, L.height(sx) + 0.62)) sx -= 0.25; g.safeX = sx; g.safeY = L.height(sx) + 0.62;
          for (let i = 0; i < 6; i++) g.step(idle);
          if (!(g.move.grounded && g.phys.contacts.grounded) || Math.abs(g.x - x) > 0.6) continue;
          // Quit here, then continue: the loader's path (a respawn at the saved footing), with Phoenix held.
          const q = g.quitPoint(), at = q.y !== undefined && p.standable(q.x, q.y) ? q : { x: p.resumeX(q.x) };
          g.respawn(at.x, at.y); g.combat.invuln = 0; g.ups.add('phoenix');
          const r0 = g.respawns, hp0 = g.combat.hp; let rock = false; // the collider's pose follows a teleport at the next step
          for (let i = 0; i < 120; i++) { g.step(idle); if (i < 3 || i % 30 === 0) rock ||= inside(); }
          out.n++; out.kinds[kind] = (out.kinds[kind] ?? 0) + 1;
          if (g.respawns !== r0 || g.combat.hp !== hp0 || !g.ups.has('phoenix') || rock) out.bad.push([kind, x, at, { died: g.respawns - r0, hp: g.combat.hp - hp0, phoenix: g.ups.has('phoenix'), rock }]);
        }
      }
      return out;
    });
    check(`r26 major ${biome} seed ${seed}: continue on every surface every 2 m (${res.n} ${JSON.stringify(res.kinds)}): no death, HP or power-up change in 2 s, never inside rock`, res.n > 200 && res.bad.length === 0, JSON.stringify(res.bad.slice(0, 4)));
  }
});
for (const [biome, x, extra] of [['peaks', 689.21, ''], ['caverns', 818.25, ''], ['forest', 106, '']]) {
  await scenario(`r26 major reload: ${biome} quit at x=${x} and continue with Phoenix held`, {}, async ({ page, ready, pt }) => {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&at=${x - 30}${extra}`); await ready(); await page.waitForTimeout(600);
    await pt((x) => {
      const p = window.__lumen.pt, g = p.game, L = p.level, idle = { move: 0, jumpPressed: false, jumpHeld: false, attack: false };
      const b = [...Array(80).keys()].flatMap((i) => L.chunk(i).boxes).filter((q) => Math.abs(x - q.cx) < q.hx).sort((a, c) => (c.cy + c.hy) - (a.cy + a.hy))[0];
      const y = (b && (L.pitAt(x) || b.cy - b.hy < L.height(x) + 1.6) ? b.cy + b.hy : L.height(x)) + 0.62;
      g.respawn(x, y); for (let i = 0; i < 30; i++) g.step(idle);
      g.ups.add('phoenix'); p.progression.ups.add('phoenix');
    }, x);
    await page.evaluate(() => window.__lumen.pt.menu.hooks.quit()); await page.waitForTimeout(1500);
    await page.goto(`${base}?menu=0&tier=low`); await ready();
    const r = await pt(async () => {
      const p = window.__lumen.pt, g = p.game, r0 = g.respawns, hp0 = g.combat.hp, x0 = g.x, y0 = g.y;
      const t0 = performance.now(); while (performance.now() - t0 < 2500) await new Promise((r) => requestAnimationFrame(r));
      return { x0, y0, x: g.x, y: g.y, died: g.respawns - r0, r0, hp: g.combat.hp - hp0, phoenix: g.ups.has('phoenix'), deaths: p.events.filter?.((e) => e.type === 'death').length };
    });
    check(`r26 major reload ${biome} x=${x}: resumes in place, no death, HP or Phoenix lost`, Math.abs(r.x0 - x) < 5 && r.died === 0 && r.hp === 0 && r.phoenix, JSON.stringify(r));
  });
}
await scenario('r13 major 2: a fresh run that walks into the first foes without ever jumping sees Strike before first contact', {}, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low&biome=forest&r=nojump`); await ready(); await page.waitForTimeout(800);
  const r = await pt(async () => {
    const p = window.__lumen.pt, g = p.game, hp0 = g.combat.hp;
    window.dispatchEvent(new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight' }));
    let strikeAt = null, hitAt = null, near = null; const t0 = performance.now();
    while (performance.now() - t0 < 25000 && hitAt === null) {
      await new Promise((r) => requestAnimationFrame(r));
      const d = Math.min(...p.crawlerXs().map((cx) => cx - g.x).filter((v) => v > -1));
      if (near === null && d < 7) near = +g.x.toFixed(1);
      if (strikeAt === null && /strike outward/i.test(p.promptText ?? '')) strikeAt = +g.x.toFixed(1);
      if (g.combat.hp < hp0) hitAt = +g.x.toFixed(1);
      if (d < 1.5) window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight', key: 'ArrowRight' })); // stand and let it come
    }
    window.dispatchEvent(new KeyboardEvent('keyup', { code: 'ArrowRight', key: 'ArrowRight' }));
    return { near, strikeAt, hitAt, jumped: p.events.some((e) => e.type === 'prompt' && e.id === 'jump' && e.done) };
  });
  check('r13 major 2: Strike is on screen before the first foe makes contact, with no jump ever made', r.strikeAt !== null && r.hitAt !== null && r.strikeAt <= r.hitAt && r.near !== null, JSON.stringify(r));
});

await scenario('r11 minor: the power a boss leaves is announced before the exit takes the player (every biome)', {}, async ({ page, ready, pt }) => {
  for (const [biome, id, word] of [['forest', 'dash', 'Flare Dash'], ['city', 'arc', 'Arc is yours'], ['caverns', 'well', 'Gravity Well'], ['peaks', 'dilation', 'Time Dilation']]) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=ann`); await page.evaluate(() => localStorage.clear()); await page.goto(`${base}?menu=0&tier=low&biome=${biome}&r=ann2`); await ready(); await page.waitForTimeout(800);
    // The boss dies with the player standing past the exit line: the exit must wait for the announcement.
    await pt(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); p.boss.s.hp = 0.01; p.boss.s.mode = p.boss.s.mode === 'dormant' ? 'stalk' : p.boss.s.mode; });
    await pt(() => { const p = window.__lumen.pt, s = p.boss.s; s.hp = 0; s.mode = 'dead'; s.t = 0; });
    let shown = false, left = false;
    for (let i = 0; i < 100 && !left; i++) { await page.waitForTimeout(150); const r = await pt((w) => ({ t: window.__lumen.pt.promptText, l: window.__lumen.pt.leaving }), word); if (r.t.includes(word)) shown = true; if (r.l) left = true; }
    check(`r11 minor ${biome}: "${word}" is on screen before the exit takes the player`, shown && left, JSON.stringify({ shown, left }));
  }
});

await scenario('r7 major 2: power-ups and health through Quit and Continue', { stored: run({ upgrades: { energy: 3 }, rev: 2 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?tier=low`); await ready(); await page.waitForTimeout(800);
  await page.keyboard.press('Enter'); await page.waitForFunction(() => window.__lumen.screen() === null); await page.waitForTimeout(500);
  const first = await pt(() => { const L = window.__lumen, g = L.pt.game; return { hp: g.combat.hp }; });
  // Walk onto the first two pickups, then reach a checkpoint (it saves), then Quit to menu and Continue.
  const ups = await pt(() => window.__lumen.pt.level.powerUps().slice(0, 2));
  for (const u of ups) { await pt((x) => window.__lumen.pt.game.respawn(x), u.x); await page.waitForTimeout(400); }
  const held = await pt(() => [...window.__lumen.pt.game.ups].sort());
  await pt((x) => window.__lumen.pt.game.onCheckpoint(x), ups[1].x + 2);
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  for (let i = 0; i < 8 && !(await page.evaluate(() => { const m = window.__lumen.pt.menu; return m.items[m.sel]?.text().startsWith('Quit'); })); i++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(100); }
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.screen() === 'main', null, { timeout: 120000 }); await page.waitForTimeout(500);
  await page.keyboard.press('Enter'); // Continue
  await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.screen() === null, null, { timeout: 120000 }); await page.waitForTimeout(500);
  const after = await pt((xs) => { const p = window.__lumen.pt; return { ups: [...p.game.ups].sort(), hp: p.game.combat.hp, x: p.game.x, still: p.pickups ? null : 0 }; }, ups.map((u) => u.x));
  check('r7 major 2: power-ups held at a checkpoint are held after Quit and Continue', held.length === 2 && JSON.stringify(after.ups) === JSON.stringify(held), JSON.stringify({ held, after: after.ups }));
  check('r7 major 2: an Energy III run starts and continues at its full 8 health', first.hp === 8 && after.hp === 8, JSON.stringify({ first: first.hp, after: after.hp }));
  const s = await storedRun();
  check('r7 major 2: the save keeps the held kinds and the pickups taken', JSON.stringify([...s.ups].sort()) === JSON.stringify(held) && s.upsTaken.length === 2, JSON.stringify({ ups: s.ups, taken: s.upsTaken }));
});

await scenario('C1 stale tab', { stored: run({ rev: 3 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), biome: 'city', rev: 99, powers: ['dash'] })), KEY); // another tab played on
  await pt(() => { window.__lumen.pt.progression.collect(5); window.__lumen.pt.save(); });
  await page.evaluate(() => { Object.defineProperty(document, 'hidden', { value: true, configurable: true }); document.dispatchEvent(new Event('visibilitychange')); });
  const s = await storedRun();
  check('C1: a stale tab never writes over a newer revision', s.biome === 'city' && s.rev === 99, `stored ${s.biome} rev ${s.rev}`);
});

await scenario('C1 menu keeps the campaign', { stored: run({ biome: 'peaks', rev: 7, powers: ['dash', 'arc', 'well'] }) }, async ({ page, ready, storedRun }) => {
  await page.goto(`${base}?tier=low`); await ready(); await page.waitForTimeout(800);
  await page.keyboard.press('Enter'); await page.waitForTimeout(800); // one careless Enter: Continue
  check('C1: with a save, Enter on the menu continues it', (await page.evaluate(() => window.__lumen.screen())) === null && (await storedRun()).biome === 'peaks');
  await page.goto(`${base}?tier=low&r=1`); await ready(); await page.waitForTimeout(800);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.keyboard.press('Enter'); await page.waitForTimeout(800); // the confirm screen defaults to Back
  check('C1: New Game asks first; Enter on the question keeps the run', (await page.evaluate(() => window.__lumen.screen())) === 'main' && (await storedRun()).biome === 'peaks');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Enter');
  await page.waitForURL(/seed=/); await ready(); await page.waitForTimeout(500);
  const s = await storedRun();
  check('C1: confirmed, the new run replaces the old one with a higher revision', s.biome === 'forest' && s.rev > 7 && !page.url().includes('fresh'), `${s.biome} rev ${s.rev} `);
});

await scenario('C1 old tab vs a newer run of another seed', { stored: run({ rev: 3 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  await page.evaluate((k) => localStorage.setItem(k, JSON.stringify({ ...JSON.parse(localStorage.getItem(k)), seed: 9, rev: 4 })), KEY);
  await pt(() => window.__lumen.pt.save());
  check('C1: a stale tab does not overwrite a newer run with another seed', (await storedRun()).seed === 9);
});

await scenario('C2 no reload under the player', {}, async ({ page, ready }) => {
  // A slow device: the clock runs 4x, so the load benchmark measures 60+ ms frames and picks low.
  await page.addInitScript(() => { const now = performance.now.bind(performance), t0 = now(); performance.now = () => t0 + (now() - t0) * 4; });
  let navs = 0; page.on('framenavigated', (f) => { if (f === page.mainFrame()) navs++; });
  await page.goto(`${base}`); await ready(); navs = 0;
  await page.keyboard.press('Enter'); // New Game while the benchmark samples
  await page.waitForFunction(() => localStorage.getItem('lumen.tier.auto') || Object.keys(localStorage).some((k) => /tier/i.test(k) && localStorage.getItem(k) === 'low'), null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(3000);
  const st = await page.evaluate(() => ({ screen: window.__lumen.screen(), tier: Object.entries(localStorage).filter(([k]) => /tier/i.test(k)) }));
  check('C2: a tier picked after New Game steps down in place, no reload', navs === 0 && st.screen === null && JSON.stringify(st.tier).includes('low'), `navs ${navs} ${JSON.stringify(st)}`);
});

await scenario('B4 tier step in place', {}, async ({ page, ready }) => {
  // Round 5: a stepped tier and a fresh load of it are the same state (particle slots simulated and drawn, both spawn
  // rings, fog buffer and program, shadow maps, enabled passes, water SSR, the blob), High to Low and High to Medium.
  const dump = () => page.evaluate(() => window.__lumen.dbg.tierDump());
  const settle = async () => { await page.keyboard.down('ArrowRight'); await page.waitForTimeout(1200); await page.keyboard.up('ArrowRight'); await page.waitForTimeout(300); };
  for (const to of ['low', 'medium']) {
    await page.goto(`${base}?menu=0&tier=high&dyn=0&r=${to}`); await ready(); await page.waitForTimeout(1000);
    await page.evaluate((to) => window.__lumen.dbg.stepTier(to), to); await settle();
    const stepped = await dump();
    // Review 7: a fight after the step compiles nothing (the warm-up ran again for the new tier).
    const before = stepped.programs.length;
    await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 8); });
    await page.keyboard.down('ArrowRight'); await page.waitForTimeout(6000); await page.keyboard.up('ArrowRight');
    const during = await page.evaluate(() => window.__lumen.dbg.tierDump().programs.length);
    check(`B4 (r7): a boss fight after High stepped to ${to} compiles no new shader programs`, during <= before, `${before} -> ${during}`);
    await page.goto(`${base}?menu=0&tier=${to}&dyn=0&r=f${to}`); await ready(); await page.waitForTimeout(1000); await settle();
    const fresh = await dump();
    // Programs held: no more than a fresh load of the tier holds (their keys embed creation order, so counts compare).
    const extra = [...stepped.programs]; for (const n of fresh.programs) { const i = extra.indexOf(n); if (i >= 0) extra.splice(i, 1); }
    // ponytail: shadow depth/distance variants (three's own, one per caster flag set) are tolerated; every other program must match.
    const other = extra.filter((e) => !/^(depth|distance),/.test(e));
    check(`B4 (r7): High stepped to ${to} holds only programs a fresh ${to} load holds (by name, shadow variants aside)`, other.length === 0, `${stepped.programs.length} vs ${fresh.programs.length}; other ${JSON.stringify(other)}, shadow variants ${extra.length - other.length}`);
    delete stepped.programs; delete fresh.programs;
    const diff = Object.keys(fresh).filter((k) => JSON.stringify(fresh[k]) !== JSON.stringify(stepped[k]));
    check(`B4 (r5): High stepped to ${to} in place equals a fresh ${to} load`, diff.length === 0, diff.length ? diff.map((k) => `${k}: stepped ${JSON.stringify(stepped[k])} fresh ${JSON.stringify(fresh[k])}`).join(' ; ') : JSON.stringify(stepped.fx));
    // New B1: every spawn ring (each emitter type draws from one) lies inside the drawn range, stepped or fresh.
    const inside = (d) => d.fx.rings.every(([a, b]) => a >= 0 && b <= d.fx.drawn && b <= d.fx.capacity);
    check(`B1 (r5): every particle spawn ring is inside the drawn slots (${to}, stepped and fresh)`, inside(stepped) && inside(fresh), JSON.stringify([stepped.fx.rings, stepped.fx.drawn]));
  }
});

await scenario('B2 fragment vs newer save', { stored: run({ biome: 'caverns', rev: 10, powers: ['dash', 'arc'] }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(run({ biome: 'city', rev: 5, powers: ['dash'] }))}`); await ready();
  check('B2: an older fragment loses to the newer save', (await pt(() => window.__lumen.pt.biome)) === 'caverns');
  await page.goto(`${base}?menu=0&tier=low&r=2#run=${encodeURIComponent(run({ biome: 'city', rev: 12, powers: ['dash'] }))}`); await ready();
  check('B2: a newer fragment wins (storage refused that write)', (await pt(() => window.__lumen.pt.biome)) === 'city');
});

await scenario('A4 two handoffs with storage blocked', { blocked: true }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(run({ biome: 'forest', bossDown: true, rev: 2 }))}`); await ready();
  await leave(page); await ready();
  check('A4: first handoff reaches the city', (await pt(() => window.__lumen.pt.biome)) === 'city', page.url().slice(0, 80));
  await pt(() => { const p = window.__lumen.pt; p.progression.bossDown = true; });
  await page.evaluate(() => { const p = window.__lumen.pt; p.progression.powers.add('arc'); });
  // The city's boss is dead in this run: reload through the same handoff path with bossDown set.
  await page.goto(`${base}?tier=low&seed=1&menu=0#run=${encodeURIComponent(run({ biome: 'city', bossDown: true, rev: 9, powers: ['dash', 'arc'] }))}`); await ready();
  await leave(page); await ready();
  check('A4: second handoff reloads into the caverns (not stuck behind the veil)', (await pt(() => window.__lumen.pt.biome)) === 'caverns');
  const t0 = await pt(() => window.__lumen.pt.game.simTime); await page.waitForTimeout(800);
  check('A4: the caverns run', (await pt(() => window.__lumen.pt.game.simTime)) > t0);
});

await scenario('A4 transition freezes the world', { stored: run({ bossDown: true, rev: 2 }) }, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  const t = await page.evaluate(async () => {
    const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3);
    await new Promise((r) => { const f = () => (p.leaving ? r() : requestAnimationFrame(f)); f(); });
    const a = p.game.simTime; await new Promise((r) => setTimeout(r, 600)); return [a, p.game.simTime];
  });
  check('A4: simulation stops during the transition fade', t[0] === t[1], JSON.stringify(t));
});

await scenario('A6 out-of-level checkpoint', { stored: run({ checkpoint: 1e100, rev: 2 }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(1500);
  const s = await pt(() => ({ x: window.__lumen.pt.game.x, g: window.__lumen.pt.game.move.grounded, d: window.__lumen.pt.events.filter((e) => e.type === 'death').length }));
  // Review 23: a number outside the range is clamped into it (the biome start only when there is no number at all).
  check('A6: a damaged checkpoint of 1e100 starts at the level start, on the ground (review 24: not the boss arena)', s.x < 60 && s.g && s.d === 0, JSON.stringify(s));
});
await scenario('old layout: a save from the stretch the levels no longer have resumes at the last rest, and in the arena once the boss is down', { stored: run({ biome: 'forest', checkpoint: 1200, rev: 3, taken: ['m238.10', 'm709.53'], motes: 2, total: 2 }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(1500);
  const s = await pt(() => { const p = window.__lumen.pt; return { x: p.game.x, g: p.game.move.grounded, rest: p.level.restSpots().at(-1), total: p.progression.total }; });
  check('old layout: x=1200 resumes at the last rest, grounded, its motes kept', Math.abs(s.x - s.rest) < 3 && s.g && s.total === 2, JSON.stringify(s));
});
await scenario('old layout: a save past the old arena with the boss down resumes by its shrine', { stored: run({ biome: 'forest', checkpoint: 1290, bossDown: true, powers: ['dash'], shrineX: 1300, rev: 9 }) }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(1500);
  const s = await pt(() => { const p = window.__lumen.pt; return { x: p.game.x, g: p.game.move.grounded, x0: p.arena.x0, x1: p.arena.x1, sh: p.shrines.map((q) => q.x) }; });
  check('old layout: boss down at x=1290 resumes in the arena, every shrine inside the level', s.x > s.x0 && s.x < s.x1 && s.g && s.sh.every((x) => x < s.x1), JSON.stringify(s));
});
await scenario('r23 major 1b: every biome clamps stale positions', {}, async ({ page, ready, pt }) => {
  for (const biome of ['forest', 'caverns', 'city', 'peaks', 'core']) {
    await page.goto(`${base}?menu=0&tier=low&biome=${biome}&seed=1&r=q5`); await ready(); await page.waitForTimeout(400);
    const r = await pt(() => { const p = window.__lumen.pt, L = p.level, rest = L.restSpots().at(-1); return [861.2, 866, 1309.01, 1314, 5000, -40, -1e9, 1e100, 640.5, 200, 300.25, 455].map((v) => { const x = p.resumeX(v), c = Math.min(p.resumeMax, Math.max(-30, v)); return { v, x: +x.toFixed(2), ok: p.resumeOK(x) && p.standable(x, L.height(x) + 0.62) && (v > 868 && v < 1400 ? Math.abs(x - rest) < 3 : v >= 1400 || v < -38 ? x < 60 : Math.abs(x - c) <= 64) }; }); });
    check(`r23 major 1 ${biome}: stale positions land on footing in the level; damaged ones start at the start`, r.every((e) => e.ok), JSON.stringify(r.filter((e) => !e.ok)));
  }
});

await scenario('A2 periodic save and A19 drops in flight', { stored: run({ rev: 2 }) }, async ({ page, ready, pt, storedRun }) => {
  await page.goto(`${base}?menu=0&tier=low`); await ready();
  await pt(() => window.__lumen.pt.progression.collect(4));
  await page.waitForFunction(() => window.__lumen.pt.game.simTime > 6, null, { timeout: 60000 });
  await page.waitForTimeout(4500);
  check('A2: motes earned are saved within seconds, with no hide or quit', (await storedRun()).total >= 4, `total ${(await storedRun()).total}`);
  const before = await pt(() => window.__lumen.pt.progression.total);
  await pt(() => { const p = window.__lumen.pt; p.drop(p.game.x + 6, p.game.y + 3, 3); p.save(); });
  check('A19: drops still in flight are banked in the save', (await storedRun()).total === before + 3, `${before} -> ${(await storedRun()).total}`);
  // B-new 4: a far kill's drop (still flying, nothing else earned) changes the autosave signature: saved with no call.
  const t2 = await storedRun();
  await pt(() => { const p = window.__lumen.pt; p.drop(p.game.x + 40, p.game.y + 3, 2); });
  await page.waitForTimeout(5000);
  check('B-new 4: a drop in flight alone triggers the autosave', (await storedRun()).rev > t2.rev, `rev ${t2.rev} -> ${(await storedRun()).rev}`);
});

await scenario('A5 context loss with storage blocked', { blocked: true }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(run({ biome: 'city', rev: 4, powers: ['dash'], motes: 7, total: 7 }))}`); await ready();
  await pt(() => window.__lumen.pt.progression.collect(5));
  const ext = await page.evaluate(() => { const gl = document.querySelector('canvas').getContext('webgl2'); window.__lose = gl.getExtension('WEBGL_lose_context'); window.__lose.loseContext(); return true; });
  await page.waitForTimeout(500);
  check('A5: a DOM notice shows while the canvas is gone', await page.evaluate(() => [...document.querySelectorAll('div')].some((d) => d.textContent.includes('graphics device was reset') && getComputedStyle(d).display !== 'none')), String(ext));
  await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.evaluate(() => window.__lose.restoreContext())]);
  await ready();
  const s = await pt(() => ({ b: window.__lumen.pt.biome, m: window.__lumen.pt.progression.total }));
  check('A5: restore with storage blocked keeps the run (handed over in the URL)', s.b === 'city' && s.m === 12, JSON.stringify(s));
});

await scenario('B-new 5 restore during a handoff', { blocked: true }, async ({ page, ready, pt }) => {
  await page.goto(`${base}?menu=0&tier=low#run=${encodeURIComponent(run({ biome: 'city', bossDown: true, rev: 4, powers: ['dash'] }))}`); await ready();
  await page.evaluate(() => { const gl = document.querySelector('canvas').getContext('webgl2'); window.__lose = gl.getExtension('WEBGL_lose_context'); });
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x1 - 3); });
  await page.waitForFunction(() => window.__lumen.pt.leaving, null, { timeout: 20000 });
  await page.evaluate(() => window.__lose.loseContext()); await page.waitForTimeout(200);
  await Promise.all([page.waitForNavigation({ timeout: 30000 }), page.evaluate(() => window.__lose.restoreContext())]);
  await ready();
  check('B-new 5: a restore during the handoff goes on to the next biome with the run', (await pt(() => window.__lumen.pt.biome)) === 'caverns');
});

await scenario('A15 controller-only sound hint', {}, async ({ page, ready }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
  // The browser's autoplay rule, as a real one applies it: resume() without user activation leaves the context
  // suspended (Playwright's Chromium would otherwise allow it). Calls are counted; a fake pad is plugged in.
  await page.addInitScript(() => {
    const res = AudioContext.prototype.resume; window.__resumes = 0; let act = false;
    for (const ev of ['keydown', 'pointerdown', 'touchend']) addEventListener(ev, (e) => { if (e.isTrusted) act = true; }, true);
    const AC = window.AudioContext; window.AudioContext = class extends AC { constructor(...a) { super(...a); if (!act) void this.suspend(); } };
    AudioContext.prototype.resume = function () { window.__resumes++; return act ? res.call(this) : Promise.resolve(); };
    const pad = { id: 'fake', index: 0, connected: true, axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) };
    window.__pad = pad; navigator.getGamepads = () => [pad];
    window.__unact = navigator.userActivation?.hasBeenActive === false;
    window.__starts = 0; for (const P of [OscillatorNode, AudioBufferSourceNode]) { const st = P.prototype.start; P.prototype.start = function (...a) { window.__starts++; return st.apply(this, a); }; }
  });
  await page.goto(`${base}?menu=0&tier=low`); await ready(); await page.waitForTimeout(600);
  const note = () => page.evaluate(() => [...document.querySelectorAll('div')].some((d) => d.textContent.startsWith('Press any key or tap once for sound') && d.style.display === 'block'));
  const r0 = await page.evaluate(() => window.__resumes);
  await page.evaluate(() => { window.__pad.buttons[0].pressed = true; }); await page.waitForTimeout(200);
  await page.evaluate(() => { window.__pad.buttons[0].pressed = false; }); await page.waitForTimeout(200);
  // At load it is tried only where the browser does not report the page unactivated (Chromium does: no try, no warning).
  const unact = await page.evaluate(() => window.__unact);
  check('A15: sound is tried on a pad button edge (and at load unless the page reports no activation)', (unact || r0 >= 1) && (await page.evaluate(() => window.__resumes)) > r0, `load ${r0}, unactivated ${unact}`);
  // Round 4: pad X (Attack, not a menu button) also tries; five swings while suspended schedule no sound at all.
  const r1 = await page.evaluate(() => window.__resumes), s0 = await page.evaluate(() => window.__starts);
  for (let i = 0; i < 5; i++) { await page.evaluate(() => { window.__pad.buttons[2].pressed = true; }); await page.waitForTimeout(120); await page.evaluate(() => { window.__pad.buttons[2].pressed = false; }); await page.waitForTimeout(250); }
  const [r2, s1] = await page.evaluate(() => [window.__resumes, window.__starts]);
  check('A15: every pad button edge tries sound (X: 5 swings, 5 tries)', r2 - r1 >= 5, `${r2 - r1}`);
  check('B1: no one-shot is scheduled while sound is suspended (no backlog on resume)', s1 === s0, `${s1 - s0} sources started`);
  // Round 5: every other way sound is made (menu ticks, thunder, the ending chord, a hit) goes through the same gate.
  const s2 = await page.evaluate(() => { const m = window.__lumen.dbg.music; for (let i = 0; i < 4; i++) { m.tick(); m.thunder(60, true); } m.resolve(); window.__lumen.pt.game.onHurt?.(); return window.__starts; });
  await page.waitForTimeout(300);
  const s3 = await page.evaluate(() => window.__starts);
  check('B1 (r5): menu ticks, thunder, the ending chord and a hit start nothing while suspended', s3 === s2 && s2 === s1, `${s3 - s1} sources started`);
  check('A15: with no key, click or tap, a note says how to turn sound on', await note(), await page.evaluate(() => window.__lumen.audio().state));
  await page.keyboard.press('KeyX'); await page.waitForTimeout(800);
  check('A15: a key press starts sound and the note goes', !(await note()) && (await page.evaluate(() => window.__lumen.audio().state)) === 'running');
});

await scenario('A20 exit prompt after an unused power', { stored: run({ biome: 'caverns', bossDown: true, powers: ['dash', 'arc', 'well'], rev: 2 }) }, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=low&playtest&speed=4`); await ready();
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.arena.x0 + 6); });
  await page.waitForFunction(() => window.__lumen.pt.game.simTime > 20, null, { timeout: 90000 });
  const ids = await page.evaluate(() => window.__lumen.pt.events.filter((e) => e.type === 'prompt').map((e) => e.id));
  check('A20: the Gravity Well announcement yields to the exit prompt though the Well was never used', ids.includes('well') && ids.includes('exit'), ids.join(','));
});

await scenario('A20 auto exposure adapts', {}, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=high`); await ready(); await page.waitForTimeout(3000);
  const read = () => page.evaluate(() => { const d = window.__lumen.dbg, px = new Uint16Array(4); d.renderer.readRenderTargetPixels(d.post.eye.a, 0, 0, 1, 1, px); return Math.exp(d.THREE.DataUtils.fromHalfFloat(px[0])); });
  const l0 = await read();
  await page.evaluate(() => { const d = window.__lumen.dbg; d.scene.traverse((o) => { if (o.isLight) o.intensity *= 12; }); });
  await page.waitForTimeout(500); const l1 = await read();
  await page.waitForTimeout(3500); const l2 = await read();
  check('A20: the eye adapts toward a brighter scene over seconds, not at once', l1 > l0 * 1.2 && l2 > l1 * 1.2, `${l0.toFixed(3)} -> ${l1.toFixed(3)} -> ${l2.toFixed(3)}`);
});

await scenario('A20 plants regrow on relight', {}, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=low&at=-6`); await ready(); await page.waitForTimeout(800);
  const n0 = await page.evaluate(() => window.__lumen.dbg.relightFx.tufts.count);
  await page.goto(`${base}?menu=0&tier=low&at=-6&relit=all&r=1`); await ready(); await page.waitForTimeout(800);
  const n1 = await page.evaluate(() => window.__lumen.dbg.relightFx.tufts.count);
  check('A20: plants stand around a relit landmark, none around a dead one', n0 === 0 && n1 >= 15, `${n0} -> ${n1}`);
  // B-new 7: in the Core, no tuft stands down a pit (under its lava): each sits on ground above the pit's kill plane.
  let bad = 0, all = 0;
  for (const at of [60, 240, 420, 600, 780, 960]) {
    await page.goto(`${base}?menu=0&tier=low&biome=core&at=${at}&relit=all&r=${at}`); await ready(); await page.waitForTimeout(800);
    const [b, n] = await page.evaluate(() => {
      const t = window.__lumen.dbg.relightFx.tufts, g = window.__lumen.pt.game.ground, m = new window.__lumen.dbg.THREE.Matrix4(), p = new window.__lumen.dbg.THREE.Vector3();
      let b = 0; for (let i = 0; i < t.count; i++) { t.getMatrixAt(i, m); p.setFromMatrixPosition(m); if (p.y < g.killY(p.x) + 0.25) b++; } return [b, t.count];
    });
    bad += b; all += n;
  }
  check('B-new 7: no Core plant stands under the lava', bad === 0 && all > 0, `${bad} of ${all}`);
});

await scenario('B5 half-float-only GPU', {}, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=high&nofloat=half`); await ready(); await page.waitForTimeout(1500);
  const on = await page.evaluate(() => window.__lumen.dbg.post.passes.ssao.enabled);
  check('B5: no SSAO (32-bit float target) on a GPU with half floats only', on === false);
});

await scenario('10 Nova orb catches a runner', { stored: run({ biome: 'core', powers: ['dash', 'arc', 'well', 'dilation'], rev: 2 }) }, async ({ page, ready }) => {
  await page.goto(`${base}?menu=0&tier=low&playtest`); await ready();
  await page.evaluate(() => { const p = window.__lumen.pt; p.game.respawn(p.novaX + 3); });
  await page.keyboard.down('ArrowRight'); await page.waitForTimeout(4000); await page.keyboard.up('ArrowRight');
  const got = await page.evaluate(() => window.__lumen.pt.events.some((e) => e.type === 'unlock' && e.power === 'nova'));
  check('10: running on past the Nova orb, it catches up and is taken', got);
});

await browser.close(); server.kill();
process.exit(failed ? 1 : 0);
