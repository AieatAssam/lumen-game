// Full frames of one run at exact simulation times (?step=1), saved one PNG each, plus a half-size contact sheet.
// Usage: node scripts/frames.mjs <query> <t1,t2,...> <outPrefix>   e.g. "biome=peaks&strike=2.95" 2.9,2.97,3.1 screenshots/flash
// Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const PORT = Number(process.env.PORT ?? 4175);
const [query, times, prefix] = process.argv.slice(2);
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
  await page.goto(`http://localhost:${PORT}/?step=1&menu=0&${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
  const shots = [];
  for (const at of times.split(',').map(Number)) {
    await page.evaluate((a) => { window.__lumen.target = a; }, at);
    await page.waitForFunction((a) => window.__lumen.time >= a - 1e-4, at, { timeout: 300000, polling: 16 });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    if (process.env.EVAL) console.log(`t ${at}:`, JSON.stringify(await page.evaluate(process.env.EVAL)));
    const png = await page.screenshot({ path: `${prefix}-${at.toFixed(2)}.png` });
    shots.push({ t: at, png: png.toString('base64') });
  }
  const cols = Math.min(3, shots.length), w = 640, h = 360;
  const sheet = await browser.newPage({ viewport: { width: cols * w, height: Math.ceil(shots.length / cols) * (h + 16) } });
  await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:repeat(${cols},${w}px);font:11px monospace;color:#ccc">${
    shots.map((s) => `<div><img src="data:image/png;base64,${s.png}" width="${w}" height="${h}" style="display:block"><div style="height:16px">t ${s.t.toFixed(3)}</div></div>`).join('')}</body>`);
  await sheet.screenshot({ path: `${prefix}-sheet.png`, fullPage: true });
  console.log(`Saved ${prefix}-*.png (${shots.length} frames)`);
  if (errors.length) { console.log('Console errors:\n' + [...new Set(errors)].slice(0, 6).join('\n')); code = 1; }
  await browser.close();
} catch (err) { console.error(err); code = 1; } finally { server.kill(); }
process.exit(code);
