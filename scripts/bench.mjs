// Frame time and per-pass cost for each biome x tier, in traversal (standing at the start, Luminance 0.5) and in the
// boss fight (demo=boss stepped to FIGHT_AT s, impact passes forced on, a shockwave). 1920x1080 headless Chromium on Metal.
// rAF p50/p90: 300 real frames at vsync (16.7 = holding 60). Flushed ms: frames back to back with a readPixels flush,
// which adds a constant ~6 ms canvas readback in headless Chrome (it shows up as the last pass, the one that draws
// to the canvas: 'fxaa', or 'grade' with ?aa=msaa), so read it for relative costs, not as the frame a player sees.
// Each cost is a paired A/B median (pass off vs all on, GPU flushed per frame): see benchPasses in src/main.ts.
// Usage: node scripts/bench.mjs [biomes=forest,city,caverns,peaks,core] [tiers=high,medium,low] [modes=walk,fight]
// Env MESHES=1: also the costliest scene objects (hidden vs shown). Env QUICK=1: frame times only, no per-pass A/B (a quarter of the time). Env DIST=<dir>: serve another build (an earlier one for before/after). Run after `npm run build`, with nothing else using the GPU. Prints a markdown table.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4177, FIGHT_AT = 12;
// Each biome's boss with its scripted agent, from the arena's start (seed 1).
const FIGHT = { forest: 'demo=boss', city: 'agent=undertow&at=1259&menu=0', caverns: 'agent=geode&at=1259&menu=0', peaks: 'agent=tempest&at=1259&menu=0', core: 'agent=heart&at=1259&menu=0' };
const [biomes, tiers, modes] = [['forest,city,caverns,peaks,core'], ['high,medium,low'], ['walk,fight']].map((d, i) => (process.argv[2 + i] ?? d[0]).split(','));
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const rows = [];
for (const biome of biomes) for (const tier of tiers) for (const mode of modes) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => console.error('ERR', biome, tier, e.message));
  const qs = mode === 'fight' ? `biome=${biome}&tier=${tier}&${FIGHT[biome]}&step=1&dyn=0` : `biome=${biome}&tier=${tier}&luminance=0.5&menu=0&step=1&dyn=0${process.env.EXTRA ?? ''}`;
  await page.goto(`http://localhost:${PORT}/?${qs}`);
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
  if (mode === 'fight') {
    await page.evaluate((a) => { window.__lumen.target = a; }, FIGHT_AT);
    await page.waitForFunction((a) => window.__lumen.time >= a - 1e-3, FIGHT_AT, { timeout: 300000, polling: 50 });
  }
  const r = await page.evaluate((q) => window.__lumen.bench(/demo=boss|agent=/.test(location.search), q), !!process.env.QUICK);
  rows.push({ biome, tier, mode, ...r });
  if (process.env.MESHES) console.error(biome, tier, mode, 'meshes', JSON.stringify(await page.evaluate(() => window.__lumen.benchMeshes())));
  console.error(biome, tier, mode, r.frame, "raf", r.p50, r.p90, JSON.stringify(r.cost));
  await page.close();
}
await browser.close(); server.kill();
const keys = [...new Set(rows.flatMap((r) => Object.keys(r.cost)))];
console.log(`| biome | tier | mode | rAF p50 | rAF p90 | flushed ms | ${keys.join(' | ')} |\n|${'---|'.repeat(6 + keys.length)}`);
for (const r of rows) console.log(`| ${r.biome} | ${r.tier} | ${r.mode} | **${r.p50.toFixed(1)}** | ${r.p90.toFixed(1)} | ${r.frame.toFixed(1)} | ${keys.map((k) => r.cost[k]?.toFixed(2) ?? '').join(' | ')} |`);
process.exit(0);
