// Playtest harness: plays the real game through the real input layer (scripts/playtest-agent.js, in the page) in
// several styles, New Game through all five biomes and the ending, then New Game Plus; asserts on the game's own
// event log. Run after `npm run build`.
// Env: PORT, STYLES (comma list), SEEDS (comma list), SPEED, UNTIL (biome to stop after, default: the ending + NG+),
//      QUICK=1 (forest only, careful, one seed), CONC (parallel runs, default 2), OUT (report dir).
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright';

const quick = !!process.env.QUICK;
const PORT = Number(process.env.PORT ?? 4195), SPEED = Number(process.env.SPEED ?? 4), OUT = process.env.OUT ?? 'screenshots/playtest';
const STYLES = (process.env.STYLES ?? (quick ? 'careful' : 'careful,rusher,collector,clumsy,masher')).split(',');
const SEEDS = (process.env.SEEDS ?? (quick ? '1' : '1,7')).split(',').map(Number);
const UNTIL = process.env.UNTIL ?? (quick ? 'forest' : 'ngplus');
const CONC = Number(process.env.CONC ?? 2), LIMIT_S = Number(process.env.LIMIT ?? (quick ? 600 : 3600)); // wall seconds a run
const AGENT = readFileSync(new URL('./playtest-agent.js', import.meta.url), 'utf8');
mkdirSync(OUT, { recursive: true });

// Its own process group: npx's vite child dies with it on any exit (a timeout's SIGTERM included), never left holding the port.
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
const stop = () => { try { process.kill(-server.pid, 'SIGTERM'); } catch { /* gone */ } };
process.on('exit', stop); for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { stop(); process.exit(1); });
await new Promise((r, j) => { server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }); server.stderr.on('data', (d) => { if (/in use|error/i.test(String(d))) j(new Error(`preview: ${d}`)); }); });
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-precise-memory-info'] });
const REPEATABLE = new Set(['gust', 'light', 'heavy', 'lift', 'exit', 'hold', 'wall', 'shrine', 'nova']);

async function run(style, seed) {
  const name = `${style}-s${seed}`, t0 = Date.now();
  // TOUCH=1: a landscape phone with touch (the touch HUD and its layout, phone-sized rendering); the agent still steers by keys.
  const ctx = await browser.newContext(process.env.TOUCH ? { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport: { width: 640, height: 360 } });
  await ctx.addInitScript(({ cfg }) => { if (!sessionStorage.getItem('pt.cfg')) sessionStorage.setItem('pt.cfg', cfg); }, { cfg: JSON.stringify({ style, rng: seed, quits: !!process.env.QUITS }) });
  await ctx.addInitScript(AGENT);
  const page = await ctx.newPage();
  const byLoad = new Map(); // performance.timeOrigin -> load record; events arrive through the sink as they happen
  await page.exposeFunction('__ptSink', (load, e) => { let l = byLoad.get(load); if (!l) { l = { url: '', biome: '?', events: [], mem: [], sim: 0, ng: 0 }; byLoad.set(load, l); loads.push(l); } l.events.push(e); });
  const errors = [], fails = [], loads = [];
  let cur = null; // this page load's record
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  const fail = (m) => { if (!fails.includes(m)) fails.push(m); };
  await page.goto(`http://localhost:${PORT}/?playtest&speed=${SPEED}&tier=low&seed=${seed}${process.env.START ? `&biome=${process.env.START}&menu=0` : ''}`); // START: begin in that biome (fresh, its powers held)
  let done = false, ngStarted = false, lastBiome = '';
  while (!done && Date.now() - t0 < LIMIT_S * 1000) {
    await page.waitForTimeout(1500);
    let s;
    try {
      s = await page.evaluate(() => {
        const L = window.__lumen, pt = L?.pt; if (!pt || !L.ready) return null;
        return { load: pt.load, url: location.href, biome: pt.biome, events: pt.events, screen: L.screen(), agent: L.ptAgent, x: pt.game.x, y: pt.game.y, hp: pt.game.combat.hp, lum: pt.lum, veil: pt.veil, flood: pt.flood, leaving: pt.leaving, mem: pt.mem(), sim: pt.game.simTime, ng: pt.progression.ng ?? 0, nan: [pt.game.x, pt.game.y, pt.game.camX, pt.game.camY].some((v) => !Number.isFinite(v)) };
      });
    } catch { continue; } // navigating
    if (!s) continue;
    cur = byLoad.get(s.load);
    if (!cur) { cur = { url: '', biome: '?', events: [], mem: [], sim: 0, ng: 0 }; byLoad.set(s.load, cur); loads.push(cur); }
    Object.assign(cur, { url: s.url, biome: s.biome, sim: s.sim, ng: s.ng }); cur.mem.push(s.mem); if (s.agent?.pace) cur.pace = s.agent.pace;
    s.events = cur.events;
    if (s.nan) fail(`${s.biome}: NaN position`);
    if (s.lum >= 0 && s.lum < 0.004 && s.veil < 0.05 && s.flood < 0.05 && !s.leaving && !s.screen) fail(`${s.biome}: black frame at x ${s.x.toFixed(1)}`);
    if (s.agent && s.agent.stallT > 45) { fail(`${s.biome}: stuck at x ${s.x.toFixed(1)}, y ${s.y.toFixed(1)} (best ${s.agent.bestX.toFixed(1)})`); await page.screenshot({ path: `${OUT}/${name}-stuck-${s.biome}.png` }); break; }
    const rs = s.events.filter((e) => e.type === 'respawn');
    // A death loop is dying again and again in one place (10 within 4 m); scattered deaths are a clumsy player, capped at 40.
    const ds = s.events.filter((e) => e.type === 'death');
    const stuck = ds.some((d) => ds.filter((e) => Math.abs(e.x - d.x) < 4).length >= 10);
    if (stuck || rs.length > 40) { fail(`${s.biome}: death loop, ${rs.length} deaths; deaths at ${JSON.stringify(s.events.filter((e) => e.type === 'death').slice(-4).map(({ x, y, hp, boss }) => [x, y, hp, boss]))}`); await page.screenshot({ path: `${OUT}/${name}-loop-${s.biome}.png` }); break; }
    if (s.biome !== lastBiome) { lastBiome = s.biome; console.log(`  ${name}: ${s.biome}${s.ng ? ' (NG+)' : ''} at ${((Date.now() - t0) / 1000).toFixed(0)} s`); }
    if (UNTIL === s.biome && s.events.some((e) => e.type === 'transition')) done = true;
    if (s.events.some((e) => e.type === 'ending')) { if (UNTIL === 'core') done = true; else ngStarted = true; }
    // Runs start at NG 0, so a forest load in NG+ means the campaign ended: no need to have caught the 'ending' event
    // (a Quit and Continue around the core's end can hide it, and the run then looped NG+ until the time limit).
    if ((ngStarted || UNTIL === 'ngplus') && s.ng > 0 && s.biome === 'forest' && s.sim > 20) done = true;
  }
  if (!done && !fails.length) fail(`time limit at ${lastBiome}`);
  if (process.env.QUITS) { const [q, asked] = await page.evaluate(() => ['pt.quitsDone', 'pt.quitsAsked'].map((k) => Number(sessionStorage.getItem(k) || 0))).catch(() => [0, 0]); if (q === 0 || q < asked - 1) fail(`QUITS: ${q} of ${asked} Quit to menu and Continue round trips happened`); else console.log(`  ${name}: ${q} Quit and Continue`); }
  // Per-load assertions.
  for (const l of loads) {
    const ev = l.events, seen = new Map();
    // A prompt may come back only after yielding to another (a lesson outranks it); else it fired twice.
    let prev = null;
    for (const e of ev.filter((e) => e.type === 'prompt' && !e.back)) { if (e.id === prev || !seen.has(e.id)) seen.set(e.id, (seen.get(e.id) ?? 0) + 1); prev = e.id; }
    for (const [id, n] of seen) if (n > 1 && !REPEATABLE.has(id)) fail(`${l.biome}: prompt '${id}' shown ${n} times`);
    for (const e of ev.filter((e) => e.type === 'respawn')) if (e.hp <= 0 || !Number.isFinite(e.x)) fail(`${l.biome}: respawn at ${e.x} with hp ${e.hp}`);
    if (ev.some((e) => e.type === 'transition') && !ev.some((e) => e.type === 'bossDeath') && !l.url.includes('#run')) {
      if (!loads.some((o) => o !== l && o.biome === l.biome && o.events.some((e) => e.type === 'bossDeath'))) fail(`${l.biome}: left without the boss's death`);
    }
    const m = l.mem.filter((x) => x.geometries), g = m.map((x) => x.geometries + x.textures);
    if (g.length > 6 && g.at(-1) > g[Math.floor(g.length / 3)] * 1.6 + 40) fail(`${l.biome}: GPU objects grew ${g[Math.floor(g.length / 3)]} -> ${g.at(-1)}`);
    const d = m.map((x) => x.draws); if (Math.max(...d) > 1500) fail(`${l.biome}: ${Math.max(...d)} draw calls`);
    const hp = m.map((x) => x.heap).filter(Boolean); // JS heap within the biome: late third against the early third
    if (hp.length > 12) { const a = hp.slice(Math.floor(hp.length / 6), Math.floor(hp.length / 3)), b = hp.slice(-Math.floor(hp.length / 6)); const ma = Math.min(...a), mb = Math.min(...b); if (mb > ma * 1.5 + 30e6) fail(`${l.biome}: JS heap grew ${(ma / 1e6).toFixed(0)} -> ${(mb / 1e6).toFixed(0)} MB`); }
    const pg = m.map((x) => x.programs); if (pg.length > 6 && pg.at(-1) > pg[Math.floor(pg.length / 3)] + 10) fail(`${l.biome}: shader programs grew ${pg[Math.floor(pg.length / 3)]} -> ${pg.at(-1)}`);
  }
  if (errors.length) await page.screenshot({ path: `${OUT}/${name}-error.png` }).catch(() => {});
  for (const e of errors.slice(0, 3)) fail(`console: ${e.slice(0, 160)}`);
  const PACE = 8; // a person stops to look; the replays hold the route itself to 5 s
  for (const l of loads) if (l.pace?.quiet > PACE && style === 'careful') fail(`${l.biome}: ${l.pace.quiet} s with nothing to do at x ${l.pace.at}`);
  const row = { name, style, seed, ok: !fails.length, fails, wall: Math.round((Date.now() - t0) / 1000), biomes: loads.map((l) => `${l.biome}${l.ng ? '+' : ''}:${l.sim.toFixed(0)}s:${l.events.filter((e) => e.type === 'respawn').length}d${l.pace?.arena ? `(arena ${l.pace.arena}s, quiet ${l.pace.quiet}s@${l.pace.at}, walking back ${l.pace.back}s, jump lesson x${l.pace.jumps})` : ''}`).join(' ') };
  console.log(`${row.ok ? 'PASS' : 'FAIL'} ${name} (${row.wall} s) ${row.biomes}${fails.length ? '\n    ' + fails.join('\n    ') : ''}`);
  await ctx.close();
  return row;
}

const jobs = STYLES.flatMap((st) => SEEDS.map((sd) => [st, sd])), rows = [];
await Promise.all(Array.from({ length: CONC }, async () => { while (jobs.length) { const [st, sd] = jobs.shift(); rows.push(await run(st, sd)); } }));
writeFileSync(`${OUT}/matrix.json`, JSON.stringify(rows, null, 1));
await browser.close(); server.kill();
console.log(`${rows.filter((r) => r.ok).length}/${rows.length} runs passed`);
process.exit(rows.every((r) => r.ok) ? 0 : 1);
