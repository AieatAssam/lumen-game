// Assert-based check for the dynamic resolution controller. Run via `npm run check`.
import assert from 'node:assert/strict';
import { DynamicResolution, TARGET_MS } from '../src/render/quality.ts';

const log: number[] = [];
const run = (d: DynamicResolution, gpuMs: (s: number) => number, seconds: number) => {
  for (let t = 0; t < seconds; ) { const ms = Math.max(TARGET_MS, gpuMs(d.scale)); d.update(ms); t += ms / 1000; }
};
// A GPU whose cost scales with pixels (scale^2): 26 ms at full size settles where it fits (0.7: 12.7 ms; 0.8: 16.6 ms).
const d = new DynamicResolution((s) => log.push(s));
run(d, (s) => 26 * s * s, 120);
assert.ok(d.scale >= 0.7 && d.scale <= 0.8, `settles near the size that fits, got ${d.scale}`);
// Hysteresis: after settling, a minute changes size only rarely (failed probes back off).
const n = log.length; run(d, (s) => 26 * s * s, 60);
assert.ok(log.length - n <= 4, `does not oscillate: ${log.length - n} changes in 60 s`);
// Fast enough: stays at full size, never changes.
const e = new DynamicResolution(() => assert.fail('changed size on a fast GPU')); run(e, () => 10, 60); assert.equal(e.scale, 1);
// Isolated hitches (a 300 ms load stall now and then) are ignored.
const h = new DynamicResolution(() => assert.fail('reacted to a hitch')); for (let i = 0; i < 5; i++) { h.update(300); for (let k = 0; k < 30; k++) h.update(TARGET_MS); } assert.equal(h.scale, 1);
// Review 2, B4: a sustained run of 251 ms frames is the frame rate, not a hitch: it steps down.
const slow = new DynamicResolution(() => {}); for (let i = 0; i < 40; i++) slow.update(251); assert.ok(slow.scale < 1, `251 ms frames step down, scale ${slow.scale}`);
// A phone (30 fps target) at a steady 38 ms (26 fps) is missing its target: it steps down.
const ph = new DynamicResolution(() => {}, 1000 / 30); for (let i = 0; i < 1000; i++) ph.update(38); assert.ok(ph.scale < 1, `38 ms on a 30 fps target steps down, scale ${ph.scale}`);
// And at a steady 33.3 ms it holds full size.
const ok30 = new DynamicResolution(() => assert.fail('changed at 30 fps'), 1000 / 30); for (let i = 0; i < 1000; i++) ok30.update(1000 / 30);
// The floor still missing for 8 s reports it (the tier steps down from the next load).
let floored = 0; const fl = new DynamicResolution(() => {}); fl.onFloor = () => floored++; run(fl, () => 200, 40); assert.ok(floored >= 1 && fl.scale === 0.5, 'a hopeless floor reports');
// Hopeless GPU: floors at the minimum.
const f = new DynamicResolution(() => {}); run(f, (s) => 80 * s * s, 30); assert.equal(f.scale, 0.5);
console.log('check-quality: ok');

// Review 3, B4: 35-36 ms on a 30 fps target, and a 251, 251, 33 ms pattern, both step down.
{ const a = new DynamicResolution(() => {}, 1000 / 30); for (let i = 0; i < 600; i++) a.update(35.5 + (i % 2)); assert.ok(a.scale < 1, `35-36 ms on 30 fps steps down: ${a.scale}`); }
{ const b = new DynamicResolution(() => {}, 1000 / 30); for (let i = 0; i < 300; i++) b.update([251, 251, 33][i % 3]); assert.ok(b.scale < 1, `251, 251, 33 steps down: ${b.scale}`); }
// A phone at 20 fps at the floor reports (the tier steps down in place); separate 4 s heavy spells with calm between do not.
{ let n = 0; const c = new DynamicResolution(() => {}, 1000 / 30); c.onFloor = () => n++; for (let i = 0; i < 20 * 30; i++) c.update(50); assert.ok(n >= 1, `20 fps at the floor reports: ${n}`); }
{ let n = 0; const c = new DynamicResolution(() => {}, 1000 / 30); c.min = 1; c.onFloor = () => n++;
  for (let k = 0; k < 6; k++) { for (let i = 0; i < 80; i++) c.update(50); for (let i = 0; i < 90; i++) c.update(30); }
  assert.equal(n, 0, 'separate 4 s heavy spells never ratchet the tier'); }
console.log('check-quality: B4 window rule (35-36 ms, 251/251/33, floor report, no ratchet)');

// Review 4, B4: a repeating 33.3, 33.3, 33.3, 50 ms pattern (26.7 fps) steps down; B-new 3: 3.5 s at 20 fps then 1.5 s
// at 30 fps, eight times, never reports the floor (each slow spell is separate).
{ const a = new DynamicResolution(() => {}, 1000 / 30); for (let i = 0; i < 1200; i++) a.update([100 / 3, 100 / 3, 100 / 3, 50][i % 4]); assert.ok(a.scale < 1, `33/33/33/50 steps down: ${a.scale}`); }
{ let n = 0; const c = new DynamicResolution(() => {}, 1000 / 30); c.min = 1; c.onFloor = () => n++;
  for (let k = 0; k < 8; k++) { for (let i = 0; i < 70; i++) c.update(50); for (let i = 0; i < 45; i++) c.update(1000 / 30); }
  assert.equal(n, 0, `separate 3.5 s slow spells never step the tier: ${n}`); }
// An isolated hitch in steady 30 fps does not.
{ const h = new DynamicResolution(() => assert.fail('a lone hitch at 30 fps'), 1000 / 30); for (let i = 0; i < 600; i++) h.update(i % 100 === 50 ? 250 : 1000 / 30); }
console.log('check-quality: round 4 (26.7 fps pattern, separate spells, lone hitch at 30 fps)');
