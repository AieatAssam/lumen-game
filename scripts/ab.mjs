// Ad-hoc A/B in the page: node scripts/ab.mjs "<query>" "<js expr returning [label, off(), on()][]>"
// Env AT=<sim s>: step there first. The page's scene, renderer, post chain and camera are in window.__lumen.dbg. Prints median cost of each (3 rounds, 30 frames).
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const PORT = 4179;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
p.on('pageerror', (e) => console.error('ERR', e.message));
await p.goto(`http://localhost:${PORT}/?step=1&dyn=0&${process.argv[2]}`);
await p.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
if (process.env.AT) { await p.evaluate((a) => { window.__lumen.target = a; }, +process.env.AT); await p.waitForFunction((a) => window.__lumen.time >= a - 1e-3, +process.env.AT, { timeout: 300000, polling: 50 }); }
console.log(JSON.stringify(await p.evaluate((src) => {
  const { renderer, post } = window.__lumen.dbg, gl = renderer.getContext(), px = new Uint8Array(4);
  const block = (m) => { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); const t0 = performance.now(); for (let i = 0; i < m; i++) { post.composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); } return (performance.now() - t0) / m; };
  const tests = (0, eval)(src)(window.__lumen.dbg);
  const out = { frame: +block(30).toFixed(2) };
  for (const [label, off, on] of tests) {
    const d = [];
    for (let r = 0; r < 3; r++) { block(5); const a = block(30); off(); block(5); d.push(a - block(30)); on(); }
    out[label] = +d.sort((x, y) => x - y)[1].toFixed(2);
  }
  return out;
}, process.argv[3])));
await b.close(); server.kill(); process.exit(0);
