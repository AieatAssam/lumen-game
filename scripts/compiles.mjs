// Logs every shader compile, link and first use (getProgramInfoLog blocks until the driver finishes) after the page is
// ready, with the sim time and call stack: shaders must compile behind the load. Usage: node scripts/compiles.mjs "<query>" <seconds>.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const PORT = 4183;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort'], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 960, height: 540 } });
await p.addInitScript(() => {
  window.__log = [];
  for (const fn of ['getProgramInfoLog', 'linkProgram', 'compileShader']) {
    const o = WebGL2RenderingContext.prototype[fn];
    WebGL2RenderingContext.prototype[fn] = function (...a) { const t0 = performance.now(); const r = o.apply(this, a); const ms = performance.now() - t0; if (window.__lumen?.ready) window.__log.push(`${(window.__lumen.time).toFixed(2)}s ${fn} ${ms.toFixed(1)}ms ${new Error().stack.split('\n').slice(2, 7).map((l) => l.trim().replace(/https?:\/\/[^/]+\/assets\//, '')).join(' < ')}`); return r; };
  }
});
await p.goto(`http://localhost:${PORT}/?dyn=0&${process.argv[2]}`);
await p.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
await p.waitForTimeout(+process.argv[3] * 1000);
console.log((await p.evaluate(() => window.__log)).join('\n'));
await b.close(); server.kill(); process.exit(0);
