// Steps a page through simulation time and logs window.__lumen.boss() every 2 s: following a fight or a demo by numbers.
// Usage: node scripts/probe.mjs "<query>" <endSeconds>. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const PORT = 4175, q = process.argv[2] ?? 'demo=boss', end = Number(process.argv[3] ?? 120);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'], cwd: '/Users/aieat/git/lumen-game' });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 640, height: 360 } });
p.on('pageerror', (e) => console.log('ERR', e.message));
await p.goto(`http://localhost:${PORT}/?step=1&still=1&${q}`);
await p.waitForFunction(() => window.__lumen?.ready, null, { timeout: 120000 });
for (let t = 2; t <= end; t += 2) {
  await p.evaluate((a) => { window.__lumen.target = a; }, t);
  await p.waitForFunction((a) => window.__lumen.time >= a - 1e-4, t, { timeout: 120000, polling: 16 });
  console.log(t, JSON.stringify(await p.evaluate(() => window.__lumen.boss())));
}
await b.close(); server.kill(); process.exit(0);
