// Real-time frame pacing: 1080p, N rAF intervals after load (vsync), percentiles, frames over 20 ms and long-task time.
// Usage: [DYN=1 (dynamic resolution on)] node scripts/spikes.mjs "<query>" <frames>. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const PORT = 4181;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto(`http://localhost:${PORT}/?${process.env.DYN ? "" : "dyn=0&"}${process.argv[2]}`);
await p.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
const r = await p.evaluate((n) => new Promise((res) => {
  const t = []; let last = performance.now(); let lt = 0;
  new PerformanceObserver((l) => { for (const e of l.getEntries()) lt += e.duration; }).observe({ type: 'longtask', buffered: false });
  const f = (now) => { t.push(+(now - last).toFixed(1)); last = now; if (t.length < n) requestAnimationFrame(f); else res({ t, lt }); };
  requestAnimationFrame(f);
}), +process.argv[3]);
const s = [...r.t].sort((a, b) => a - b);
console.log('n', s.length, 'p50', s[s.length >> 1], 'p90', s[Math.floor(s.length * 0.9)], 'p99', s[Math.floor(s.length * 0.99)], 'max', s.at(-1), '>20ms', r.t.filter((x) => x > 20).length, 'longtask ms', r.lt.toFixed(0));
if (process.env.DYN) console.log('scale', await p.evaluate(() => window.__lumen.dbg.renderer.getPixelRatio()));
console.log('worst frames at index', r.t.map((x, i) => [x, i]).filter(([x]) => x > 40).slice(0, 30).map(([x, i]) => `${i}:${x}`).join(' '));
await b.close(); server.kill(); process.exit(0);
