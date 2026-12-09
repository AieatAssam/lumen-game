// Review 5, new C2: on a GPU with half-float targets only (?nofloat=half: the particle system is off) and on Low, every
// boss hit that lands is covered by a visible non-particle telegraph (render/telegraph.ts) on the frame it is live.
// The player stands in each arena and drifts about, kept alive; every damagePlayer call is recorded with the boss's mode.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4178), base = `http://localhost:${PORT}/`;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${name} ${detail}`); if (!ok) failed++; };
// The attack modes each boss must have landed at least once (every damaging attack it has).
const WANT = { forest: ['slam', 'sweep', 'rain', 'wave'], city: ['spear', 'sweep', 'fence'], caverns: ['charge', 'fall', 'sing'], peaks: ['dive', 'bolt', 'gale'], core: ['flare', 'rain'] };
try {
  for (const biome of Object.keys(WANT)) {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${base}?menu=0&tier=low&nofloat=half&speed=3&biome=${biome}&seed=3`);
    await page.waitForFunction(() => window.__lumen?.ready && window.__lumen.pt, null, { timeout: 120000 });
    const r = await page.evaluate(async () => {
      const pt = window.__lumen.pt, g = pt.game, tele = window.__lumen.dbg.tele, fx = window.__lumen.dbg.fx, a = pt.arena;
      const hits = [];
      // Review 6, minor 7: the telegraph material was compiled with the other shaders, before any attack (none drawn yet).
      const warm = tele.drawn.length === 0 && !!window.__lumen.dbg.renderer.properties.get(tele.slots[0].mat).currentProgram;
      const dmg = g.damagePlayer.bind(g);
      g.damagePlayer = (amount, fromX) => {
        const s = g.boss?.s, forestWave = pt.biome === 'forest' && !['slam', 'sweep', 'rain'].includes(s?.mode);
        // Covered now (the last drawn frame) or on the next one: a travelling wave is spent by the hit and drawn no more.
        const over = () => tele.drawn.some((d) => h.x > d.x0 - 0.6 && h.x < d.x1 + 0.6);
        const h = { mode: forestWave ? 'wave' : s?.mode === 'soarBolt' ? 'bolt' : s?.mode === 'stagger' ? (pt.biome === 'caverns' ? 'sing' : 'gale') : s?.mode ?? 'enemy', x: g.x, covered: null };
        const before = over();
        hits.push(h);
        // Checked on the next drawn frame: a visible telegraph mesh over the player's x.
        requestAnimationFrame(() => {
          const on = []; window.__lumen.dbg.scene.traverse((o) => { if (o.userData.telegraph && o.visible) on.push(o); });
          h.covered = before && (on.length > 0 || h.mode === 'wave'); // drawn already on the frame before the hit (the windup's warning), not after
        });
        g.combat.hp = Math.max(g.combat.hp, 2); return dmg(amount, fromX);
      };
      window.__sid = 1e6; g.respawn((a.x0 + a.x1) / 2);
      const foot = g.y - g.ground.height(g.x);
      // Moved, not respawned (a respawn grants invulnerability and would dodge the very hits counted here).
      const tp = (x) => { const y = g.ground.height(x) + foot; g.phys.teleport(x, y); g.x = g.prevX = x; g.y = g.prevY = y; };
      const t0 = performance.now();
      while (performance.now() - t0 < 90000) {
        await new Promise((r) => setTimeout(r, 250));
        g.combat.hp = 5;
        if (Math.random() < 0.15) tp(a.x0 + 4 + Math.random() * (a.x1 - a.x0 - 8)); // wander the arena: every attack finds the player
        // Walk into a warned zone now and then (a careless player): every attack gets its chance to land.
        const w = g.boss && !g.boss.dead ? g.boss.zones().filter((z) => z.warn) : [];
        if (w.length && Math.random() < 0.85) { const z = w[Math.floor(Math.random() * w.length)]; tp(Math.max(a.x0 + 1, Math.min(a.x1 - 1, z.x0 + Math.random() * (z.x1 - z.x0)))); }
        // Wear the boss down (strikes across the arena at a few heights) so it goes through every phase and its later attacks.
        if (Math.random() < 0.3 && g.boss && !g.boss.dead) for (const y of [0.5, 1.5, 2.5, 3.5, 5]) g.boss.strike(a.x0, a.x1, g.boss.floor + y, 1, 1, ++window.__sid, () => {});
        if (g.boss && g.boss.s.hp <= 1) g.boss.s.hp = 2; // never killed: the fight goes on
        if (g.boss && 'phase' in g.boss.s) g.boss.s.phase = Math.min(2, Math.floor((performance.now() - t0) / 20000)); // through every phase's attacks
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return { particlesOff: fx.off, hits, warm };
    });
    check(`r6 minor 7 ${biome}: the telegraph shader is compiled at warm-up, before the first attack`, r.warm);
    const bossHits = r.hits.filter((h) => h.mode !== 'enemy');
    const bare = bossHits.filter((h) => !h.covered);
    const modes = [...new Set(bossHits.map((h) => h.mode))];
    check(`C2 (r5) ${biome}: with particles off, every boss hit had a visible mesh telegraph over the player on the frame before it landed`, r.particlesOff && bossHits.length > 0 && bare.length === 0, `${bossHits.length} hits, uncovered ${JSON.stringify(bare.slice(0, 3))}, modes ${modes.join(',')}`);
    const missing = WANT[biome].filter((m) => !modes.includes(m));
    check(`C2 (r6) ${biome}: every damaging attack landed at least once`, missing.length === 0, missing.length ? `not seen: ${missing.join(',')}` : modes.join(','));
    check(`${biome}: no page errors`, errors.length === 0, errors.slice(0, 2).join(' | '));
    await page.close();
  }
} finally { await browser.close(); process.kill(-server.pid); }
process.exit(failed ? 1 : 0);
