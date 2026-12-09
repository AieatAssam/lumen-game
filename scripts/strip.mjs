// Captures consecutive frames of one demo run at exact simulation times and tiles crops around the player
// into one contact sheet, for judging motion in sequence.
// Usage: node scripts/strip.mjs <query> <startAT> <count> <stepSeconds> <out.png> [cropPx=420]
// Example: node scripts/strip.mjs "demo=run-jump&luminance=0.5" 0.5 16 0.05 screenshots/strip-run.png
// The page runs with ?step=1: the simulation advances only to each requested time, so frames are exactly
// stepSeconds apart however slowly the headless browser renders. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4174);
const [query, startAT, count, step, out, cropArg] = process.argv.slice(2);
const crop = Number(cropArg ?? 420);
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((resolve, reject) => {
  const t = setTimeout(() => reject(new Error('vite preview did not start')), 20000);
  server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) { clearTimeout(t); resolve(); } });
  server.on('exit', (c) => reject(new Error(`vite preview exited ${c}`)));
});
let code = 0;
try {
  const browser = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader'] });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`http://localhost:${PORT}/?step=1&still=1&${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 60000 });
  const shots = [];
  for (let i = 0; i < Number(count); i++) {
    const at = Number(startAT) + i * Number(step);
    await page.evaluate((a) => { window.__lumen.target = a; }, at);
    await page.waitForFunction((a) => window.__lumen.time >= a - 1e-4, at, { timeout: 120000, polling: 16 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))); // a frame rendered at that time
    const { px, py, time } = await page.evaluate(() => window.__lumen);
    const x = Math.round(Math.min(Math.max(px * 1920 - crop / 2, 0), 1920 - crop));
    const y = Math.round(Math.min(Math.max(py * 1080 - crop / 2, 0), 1080 - crop));
    shots.push({ t: time, png: (await page.screenshot({ clip: { x, y, width: crop, height: crop } })).toString('base64') });
  }
  const cols = Math.min(8, shots.length), size = 230;
  const sheet = await browser.newPage({ viewport: { width: cols * size, height: Math.ceil(shots.length / cols) * (size + 16) } });
  await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${size}px);font:11px monospace;color:#ccc">${
    shots.map((s) => `<div><img src="data:image/png;base64,${s.png}" width="${size}" height="${size}" style="display:block"><div style="height:16px">t ${s.t.toFixed(3)}</div></div>`).join('')}</body>`);
  await sheet.screenshot({ path: out, fullPage: true });
  console.log(`Saved ${out} (${shots.length} frames)`);
  if (errors.length) { console.log('Console errors:\n' + errors.join('\n')); code = 1; }
  await browser.close();
} catch (err) { console.error(err); code = 1; } finally { server.kill(); }
process.exit(code);
