// Captures a short strip of consecutive frames from one demo run, for judging motion in sequence.
// Usage: node scripts/strip.mjs <query> <startAT> <count> <stepSeconds> <outPrefix>
// Example: node scripts/strip.mjs "demo=run-jump&still=1&overlay=1" 0.5 10 0.05 scratchpad/run
// Each frame waits until the simulation clock (window.__lumen.time) reaches its target time, so frames are
// sampled at sim time; the overlay on each frame shows the exact time, state and position.
// Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = 4174;
const [query, startAT, count, step, prefix] = process.argv.slice(2);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
  server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); resolve(); } });
  server.on('exit', (c) => reject(new Error(`vite preview exited ${c}`)));
});
let code = 0;
try {
  const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  await page.goto(`http://localhost:${PORT}/?${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  for (let i = 0; i < Number(count); i++) {
    const at = Number(startAT) + i * Number(step);
    await page.waitForFunction((a) => window.__lumen.time >= a, at, { timeout: 120000, polling: 4 });
    const out = `${prefix}-${String(i).padStart(2, '0')}.png`;
    await page.screenshot({ path: out });
    console.log(`${out} sim t=${(await page.evaluate(() => window.__lumen.time)).toFixed(3)}`);
  }
  await browser.close();
} catch (err) { console.error(err); code = 1; } finally { server.kill(); }
process.exit(code);
