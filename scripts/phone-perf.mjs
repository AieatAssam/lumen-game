// Phone performance in Playwright device emulation with CPU throttling: the load benchmark picks a tier (fresh
// storage), then the game runs 20 s of real-time play (stick held right) and reports the tier, the dynamic
// resolution scale and frame-interval percentiles. GPU is this machine's: real phones are untested.
// Env: PORT, CPU (throttle rate, default 4), DEVICE ('iPhone 13' | 'Pixel 5'), BIOME.
import { spawn } from 'node:child_process';
import { chromium, devices } from 'playwright';
const PORT = Number(process.env.PORT ?? 4194), CPU = Number(process.env.CPU ?? 4), DEV = process.env.DEVICE ?? 'Pixel 5';
const server = spawn('npx', ['vite', 'preview', ...(process.env.DIST ? ['--outDir', process.env.DIST] : []), '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const ctx = await browser.newContext({ ...devices[DEV] });
const page = await ctx.newPage();
const cdp = await ctx.newCDPSession(page);
const log = [];
page.on('console', (m) => { if (m.text().includes('load benchmark')) log.push(m.text()); });
const go = async () => {
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
  await page.goto(`http://localhost:${PORT}/?menu=0${process.env.TIER ? `&tier=${process.env.TIER}` : ""}${process.env.BIOME ? `&biome=${process.env.BIOME}` : ''}`);
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 600000 });
};
await go();
await page.waitForTimeout(12000); // the load benchmark runs over frames 40-130 and may reload onto its pick
await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 600000 });
const coarse = await page.evaluate(() => matchMedia('(pointer: coarse)').matches);
await page.keyboard.down('ArrowRight'); // play while measuring: run, and jump now and then
const jumper = setInterval(() => page.keyboard.press('KeyZ').catch(() => {}), 1500);
await page.waitForTimeout(3000);
const r = await page.evaluate(() => new Promise((res) => {
  const t = []; let last = performance.now();
  const f = (n) => { t.push(n - last); last = n; if (t.length < 600) requestAnimationFrame(f); else { t.sort((a, b) => a - b); res(t); } };
  requestAnimationFrame(f);
}));
clearInterval(jumper); await page.keyboard.up('ArrowRight');
const moved = await page.evaluate(() => window.__lumen.state().x);
const tier = await page.evaluate(() => localStorage.getItem('lumen.tier.auto'));
const running = await page.evaluate(() => window.__lumen.pt?.tier ?? null); // the tier actually in use (a forced one skips Auto)
const scale = await page.evaluate(() => window.__lumen.dbg?.renderer.getPixelRatio());
const pct = (p) => r[Math.floor(r.length * p)].toFixed(1);
console.log(`${DEV} CPU x${CPU}: running tier ${running} (auto pick ${tier}), scale ${scale}, frame p50 ${pct(0.5)} p90 ${pct(0.9)} p99 ${pct(0.99)} ms, >34 ms ${r.filter((x) => x > 34).length}/600 ${log.join(' ')}`);
const ok = coarse && running !== null && (!process.env.TIER || running === process.env.TIER) && moved > 5 && r[Math.floor(r.length * 0.5)] <= 34 && r.filter((x) => x > 34).length / r.length < 0.1;
console.log(`${ok ? 'PASS' : 'FAIL'}: coarse pointer ${coarse} (phone target), running tier ${running}${process.env.TIER ? ` = forced ${process.env.TIER}` : ''}, moved to x ${moved.toFixed(1)}, p50 <= 34 ms and under 10% of frames slower`);
await browser.close(); server.kill(); process.exit(ok ? 0 : 1);
