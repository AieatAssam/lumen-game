// CPU profile and sampled allocations over S seconds of real-time play, with every busy stretch of 40 ms or more and
// what ran in it. Usage: node scripts/profile.mjs "<query>" <seconds>. Run after `npm run build`.
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';
const PORT = 4182;
const server = spawn('npx', ['vite', 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { stdio: ['ignore', 'pipe', 'pipe'] });
await new Promise((r) => server.stdout.on('data', (d) => { if (String(d).includes(String(PORT))) r(); }));
const b = await chromium.launch({ args: ['--use-angle=metal', '--enable-webgl', '--ignore-gpu-blocklist'] });
const p = await b.newPage({ viewport: { width: 1920, height: 1080 } });
await p.goto(`http://localhost:${PORT}/?dyn=0&${process.argv[2]}`);
await p.waitForFunction(() => window.__lumen?.ready, null, { timeout: 300000 });
const c = await p.context().newCDPSession(p);
await c.send('Profiler.enable'); await c.send('Profiler.setSamplingInterval', { interval: 200 });
await c.send('HeapProfiler.enable'); await c.send('HeapProfiler.startSampling', { samplingInterval: 4096 });
await c.send('Profiler.start');
await p.waitForTimeout(+process.argv[3] * 1000);
const { profile } = await c.send('Profiler.stop');
const { profile: heap } = await c.send('HeapProfiler.stopSampling');
const self = new Map(); const byId = new Map(profile.nodes.map((n) => [n.id, n]));
const dt = profile.timeDeltas; const counts = new Map();
profile.samples.forEach((id, i) => counts.set(id, (counts.get(id) ?? 0) + (dt[i] ?? 0)));
for (const [id, us] of counts) { const n = byId.get(id); const k = `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.split('/').pop()}:${n.callFrame.lineNumber}`; self.set(k, (self.get(k) ?? 0) + us); }
// Busy stretches: 40 ms or more without an idle sample; top functions (with callers) inside each.
{ let t = 0, start = -1, acc = new Map(); const name = (id) => { const n = byId.get(id); return `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber}`; };
  const parent = new Map(); for (const n of profile.nodes) for (const c of n.children ?? []) parent.set(c, n.id);
  const chain = (id) => { const out = []; for (let k = id, i = 0; k && i < 6; k = parent.get(k), i++) out.push(name(k)); return out.join(' < '); };
  profile.samples.forEach((id, i) => { t += dt[i] ?? 0; const idle = byId.get(id).callFrame.functionName === '(idle)';
    if (!idle) { if (start < 0) { start = t; acc = new Map(); } const k = chain(id); acc.set(k, (acc.get(k) ?? 0) + (dt[i] ?? 0)); }
    else if (start >= 0) { if (t - start > 40000) { console.log(`busy ${((t - start) / 1000).toFixed(0)} ms at ${(start / 1e6).toFixed(2)} s:`); [...acc].sort((a, b) => b[1] - a[1]).slice(0, 4).forEach(([k, v]) => console.log('   ', (v / 1000).toFixed(1), k)); } start = -1; } }); }
console.log('CPU self ms (top 15):'); [...self].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log((v / 1000).toFixed(0).padStart(6), k));
const alloc = new Map();
const walk = (n, stack) => { const k = `${n.callFrame.functionName || '(anon)'}:${n.callFrame.lineNumber}`; const s = n.selfSize; if (s) { const kk = `${k} <- ${stack.slice(-3).join(' <- ')}`; alloc.set(kk, (alloc.get(kk) ?? 0) + s); } for (const ch of n.children) walk(ch, [...stack, k]); };
walk(heap.head, []);
console.log('Sampled allocations KB (top 15):'); [...alloc].sort((a, b) => b[1] - a[1]).slice(0, 15).forEach(([k, v]) => console.log((v / 1024).toFixed(0).padStart(7), k.slice(0, 200)));
await b.close(); server.kill(); process.exit(0);
