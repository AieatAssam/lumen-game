// Phone performance in Playwright device emulation with CPU throttling: the load benchmark picks a tier (fresh
// storage), then the game runs 20 s of real-time play (stick held right) and reports the tier, the dynamic
// resolution scale and frame-interval percentiles. GPU is this machine's: real phones are untested.
// Env: PORT, CPU (throttle rate, default 4), DEVICE ('iPhone 13' | 'Pixel 5'), BIOME.
import { spawn } from 'node:child_process';
import { chromium, devices } from 'playwright';
const PORT = Number(process.env.PORT ?? 4194), CPU = Number(process.env.CPU ?? 4), DEV = process.env.DEVICE ?? 'Pixel 5';
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ ...devices[DEV] });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const log = [];
page.on('console', (m) => { if (m.text().includes('load benchmark')) log.push(m.text()); });
const go = async () => {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await page.goto(`http://localhost:${PORT}/?menu=0${process.env.BIOME ? `&biome=${process.env.BIOME}` : ''}`);
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 600000 });
};
await go();
await page.waitForTimeout(12000); // the load benchmark runs over frames 40-130 and may reload onto its pick
await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 600000 });
await page.waitForTimeout(3000);
const r = await page.evaluate(() => new Promise((res) => {
  const t = []; let last = performance.now();
  const f = (n) => { t.push(n - last); last = n; if (t.length < 600) requestAnimationFrame(f); else { t.sort((a, b) => a - b); res(t); } };
  requestAnimationFrame(f);
}));
const tier = await page.evaluate(() => localStorage.getItem('lumen.tier.auto'));
const scale = await page.evaluate(() => window.__lumen.dbg?.renderer.getPixelRatio());
const pct = (p) => r[Math.floor(r.length * p)].toFixed(1);
console.log(`${DEV} CPU x${CPU}: auto tier ${tier}, scale ${scale}, frame p50 ${pct(0.5)} p90 ${pct(0.9)} p99 ${pct(0.99)} ms, >34 ms ${r.filter((x) => x > 34).length}/600 ${log.join(' ')}`);
await browser.close(); server.kill(); process.exit(0);
