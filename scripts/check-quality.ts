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
// Hitches (a 300 ms load stall) are ignored.
const h = new DynamicResolution(() => assert.fail('reacted to a hitch')); for (let i = 0; i < 5; i++) h.update(300); assert.equal(h.scale, 1);
// Hopeless GPU: floors at the minimum.
const f = new DynamicResolution(() => {}); run(f, (s) => 80 * s * s, 30); assert.equal(f.scale, 0.5);
console.log('check-quality: ok');
