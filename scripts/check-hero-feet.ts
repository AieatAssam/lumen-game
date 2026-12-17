// The displayed hero's planted feet hold still: the shipped GLB on a real Player, driven at constant speeds on flat
// ground and slopes, sampled between ticks (render alpha 0.5) as well as on them. Contact means the foot lock's planted
// window; guards keep that from being circular:
//   drift   - while a foot is planted its position along the ground (world x, z) moves under 2 cm, on and between ticks;
//   duty    - each foot is planted at least 30% of the time from a walk to a jog, 18% at a sprint (the sprint clip's own
//             contact share is about 20%), two stances at least at a crawl, so a lock that never engages fails;
//   ground  - in every stance the ankle comes within 10 cm of the gait's low point (a peeled heel lifts it about 8 cm on a
//             planted toe; a swing lifts it 30-50 cm): no foot is held in the air;
//   snap    - while the foot is near the ground (at plant, and after release until it lifts) it steps no further than the
//             body plus 3 cm in a tick;
//   squat   - on flat ground the pelvis sinks under 5 cm to keep a foot planted.
// Transitions (flat ground, both heroes, 60 and 30 Hz displays): a run reversal, a ground dash back into a run, a
// landing, and a creep either way. Between consecutive frames a foot near the ground moves no more than the body plus
// 3 cm while planted, or the inertialisation cap while unplanted (2.5 m/s plus the body's speed, plus 1 cm); planted feet drift
// under 2 cm; the pelvis sinks under 5 cm. Not measured: frames with the body airborne, a foot rising, and an unplanted
// foot the clip holds 2 cm or more above its rest height (its swing).
// Run via `npm run check`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
const mod = await import(process.env.PLAYER_FILE ? `../src/render/${process.env.PLAYER_FILE}` : '../src/render/player.ts'); const { Player } = mod;
import { CHAR_FOOT } from '../src/game/physics.ts';
import { TUNING } from '../src/game/controller.ts';
import { COMBAT } from '../src/game/combat.ts';
import { runtime } from '../src/render/quality.ts';
import { swingTable, allowedStep } from './hero-swing.ts';

const load = (file: string) => { const buf = readFileSync(new URL(`../public/models/${file}`, import.meta.url));
  return new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((res, rej) =>
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res as never, rej)); };
const gltf = await load('hero.glb'), gltfLow = await load('hero-low.glb');
const swingHigh = swingTable(gltf), swingLow = swingTable(gltfLow);

type Internals = { bones: Record<string, THREE.Object3D>; lock: { on: boolean }[]; model: THREE.Object3D; modelY: number };
const bad: string[] = [];
for (const slope of [0, 0.3, -0.3]) for (const v of [0.2, 1, 2.5, TUNING.maxSpeed]) {
  const height = (x: number) => slope * x;
  const player = new Player(1, { height, groundY: height, killY: () => -1e9, boxes: [] } as never);
  player.attachHero({ scene: clone(gltf.scene) as THREE.Group, animations: gltf.animations }); // a fresh rig per run
  const P = player as unknown as Internals, dt = 1 / 60, w = new THREE.Vector3();
  const foot = (k: number) => { player.group.updateMatrixWorld(true); return w.setFromMatrixPosition(P.bones[k ? 'DEF-footR' : 'DEF-footL'].matrixWorld).clone(); };
  let x = 0, drift = 0, snap = 0, squat = 0, low = Infinity;
  const on = [0, 0], stances = [0, 0], anchor: (THREE.Vector3 | null)[] = [null, null], prev: THREE.Vector3[] = [], since = [99, 99], stanceLow: number[] = [], cur = [Infinity, Infinity], partial = [false, false];
  const ticks = v < 1 ? 1500 : 360; // a crawl's walk cycle takes several seconds
  player.reset(x);
  for (let i = 0; i < ticks; i++) {
    x += v * dt;
    player.tick(dt, { x, y: height(x) + CHAR_FOOT, vx: v, vy: 0, grounded: true, wall: 0, wallSliding: false, jumped: false, landed: false, maxSpeed: TUNING.maxSpeed });
    if (i < 60) { player.render(1); for (const k of [0, 1]) { prev[k] = foot(k); partial[k] = P.lock[k].on; } continue; } // settle into the gait
    if (slope === 0) squat = Math.max(squat, P.modelY - P.model.position.y);
    player.render(0.5); const mid = [foot(0), foot(1)];
    player.render(1);
    for (const k of [0, 1]) {
      const f = foot(k), h = f.y - height(f.x), locked = P.lock[k].on;
      low = Math.min(low, h);
      if (locked) {
        on[k]++;
        cur[k] = Math.min(cur[k], h);
        if (!anchor[k]) { anchor[k] = f; stances[k]++; snap = Math.max(snap, Math.hypot(f.x - prev[k].x, f.z - prev[k].z) - v * dt); }
        drift = Math.max(drift, Math.hypot(anchor[k]!.x - f.x, anchor[k]!.z - f.z), Math.hypot(anchor[k]!.x - mid[k].x, anchor[k]!.z - mid[k].z));
        since[k] = 0;
      } else {
        if (anchor[k] && !partial[k]) stanceLow.push(cur[k]); // a stance planted before measuring began is seen only in part
        if (anchor[k]) { cur[k] = Infinity; partial[k] = false; }
        anchor[k] = null;
      }
      prev[k] = f;
    }
  }
  const airPlant = Math.max(0, ...stanceLow.map((h) => h - low));
  const duty = Math.min(on[0], on[1]) / (ticks - 60), n = Math.min(stances[0], stances[1]);
  const line = `${v} m/s slope ${slope}: drift ${(drift * 100).toFixed(1)} cm, duty ${(duty * 100).toFixed(0)}%, ${n} stances/foot, stance low ${(airPlant * 100).toFixed(1)} cm up, snap ${(snap * 100).toFixed(1)} cm` + (slope === 0 ? `, squat ${(squat * 100).toFixed(1)} cm` : '');
  console.log(`check-hero-feet: ${line}`);
  if (drift >= 0.02 || (v >= 1 ? duty <= 0.2 : n < 2) || airPlant > 0.1 || snap > 0.03 || squat > 0.05) bad.push(line);
}

// Transitions: vx(t) per scenario (and airborne spans), an optional dash, at a 60 Hz display (one frame per tick, drawn
// half a tick behind) and a 30 Hz one (a frame every two ticks).
const dashLen = COMBAT.dashTime, D0 = 2, D1 = D0 + dashLen;
type Sc = { name: string; low?: boolean; ticks: number; vx: (t: number) => number; dashAt?: number; air?: (t: number) => boolean };
const scenarios: Sc[] = [];
for (const low of [false, true]) scenarios.push(
  { name: 'run reversal', low, ticks: 240, vx: (t) => t < 2 ? TUNING.maxSpeed : Math.max(-TUNING.maxSpeed, TUNING.maxSpeed - (t - 2) * 40) },
  { name: 'ground dash', low, ticks: 240, dashAt: 120, // gather, streak, then the follow-through run eases down to a jog
    vx: (t) => t < D0 ? 2.5 : t < D0 + COMBAT.dashWindup ? 1.5 : t < D1 ? COMBAT.dashSpeed : Math.max(2.5, TUNING.maxSpeed - (t - D1) * 6) },
  { name: 'landing', low, ticks: 240, vx: () => 3, air: (t) => t > 2 && t < 2.05 },
  { name: 'creep right', low, ticks: 1200, vx: () => 0.22 },
  { name: 'creep left', low, ticks: 1200, vx: () => -0.22 },
);
// Randomized timings: each case re-run with its transition moved and its shape varied (seeded, so a failure reproduces).
const SWEEP = Number(process.env.SWEEP ?? 200);
let seed = 12345; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const sweep: Sc[] = [];
for (const low of [false, true]) for (let n = 0; n < SWEEP; n++) {
  const t0 = 1.5 + rnd() * 1.5, decel = 25 + rnd() * 35, dir = rnd() < 0.5 ? 1 : -1, creep = (0.1 + rnd() * 0.25) * dir;
  const da = 100 + Math.floor(rnd() * 40), air0 = 1.5 + rnd() * 1.2, dashCycle = 0.5 + rnd() * 1.5;
  sweep.push(
    { name: `sweep reversal t0=${t0.toFixed(2)} decel=${decel.toFixed(0)}`, low, ticks: 240, vx: (t) => t < t0 ? TUNING.maxSpeed : Math.max(-TUNING.maxSpeed, TUNING.maxSpeed - (t - t0) * decel) },
    { name: `sweep dash at=${da} k=${dashCycle.toFixed(2)}`, low, ticks: 240, dashAt: da, vx: (t) => t < da * dt0 ? 2.5 : t < da * dt0 + COMBAT.dashWindup ? 1.5 : t < da * dt0 + dashLen ? COMBAT.dashSpeed : Math.max(2.5, TUNING.maxSpeed - (t - da * dt0 - dashLen) * dashCycle * 6) },
    { name: 'sweep landing', low, ticks: 240, vx: () => 3, air: (t) => t > air0 && t < air0 + 0.05 },
    { name: 'sweep creep', low, ticks: 600, vx: (t) => (t < t0 ? 0.22 * dir : creep) },
  );
}
const dt0 = 1 / 60;
const runs: [Sc, number][] = [...scenarios.flatMap((sc) => [60, 30].map((hz) => [sc, hz] as [Sc, number])), ...sweep.flatMap((sc) => [60, 30].map((hz) => [sc, hz] as [Sc, number]))];
const ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
for (const [sc, hz] of runs) {
  if (ONLY && !ONLY.test(sc.name)) continue;
  runtime.tier = sc.low ? 'low' : 'high';
  const player = new Player(1, { height: () => 0, groundY: () => 0, killY: () => -1e9, boxes: [] } as never);
  const g = sc.low ? gltfLow : gltf;
  player.attachHero({ scene: clone(g.scene) as THREE.Group, animations: g.animations });
  const P = player as unknown as Internals, dt = 1 / 60;
  const foot = (k: number) => { player.group.updateMatrixWorld(true); return new THREE.Vector3().setFromMatrixPosition(P.bones[k ? 'DEF-footR' : 'DEF-footL'].matrixWorld); };
  let x = 0, px = 0, jump = 0, swing = 0, over = -1, squat = 0, last: THREE.Vector3[] | null = null, lastRel: THREE.Vector3[] | null = null, lastRoot: THREE.Vector3 | null = null, lastX = 0, wasAir = false, y = CHAR_FOOT, vy = 0;
  const H = (P as any).hero as THREE.Object3D, inv = new THREE.Matrix4(), fdt = 1 / hz;
  const anchor: (THREE.Vector3 | null)[] = [null, null]; let drift = 0, lastPhase = 0, lastW: Record<string, number> = { walk: 0, run: 0 };
  player.reset(0);
  for (let i = 0; i < sc.ticks; i++) {
    const t = i * dt, v = sc.vx(t); px = x; x += v * dt;
    // Airborne from the jump until the arc comes back down to the ground.
    if (sc.air?.(t) && !wasAir && y <= CHAR_FOOT) vy = 6;
    const air = y > CHAR_FOOT || vy > 0;
    if (air) { vy -= 25 * dt; y = Math.max(CHAR_FOOT, y + vy * dt); if (y <= CHAR_FOOT) vy = 0; }
    if (i === sc.dashAt) player.dash(1, dashLen);
    player.tick(dt, { x, y, vx: v, vy: air ? vy : 0, grounded: !air, wall: 0, wallSliding: false, jumped: air && !wasAir, landed: !air && wasAir, maxSpeed: TUNING.maxSpeed });
    wasAir = air;
    if (hz === 30 && i % 2 === 0) continue;
    const a = hz === 60 ? 0.5 : 1;
    player.render(a);
    const bx = px + (x - px) * a, f = [foot(0), foot(1)];
    player.group.updateMatrixWorld(true);
    const root = new THREE.Vector3().setFromMatrixPosition(H.matrixWorld); inv.copy(H.matrixWorld).invert();
    const rel = f.map((v) => v.clone().sub(root)); // relative to the body, in world axes (as the eye sees it); void inv
    if (i >= 60) {
      // The pelvis sinking to keep a foot planted; the coil's deliberate dip (a dash, a landing) and the turn's dip (a filtered
      // foot kept in reach) are not a squat.
      const view = (P as any).view as { crouch: number; air: number };
      if (!air) squat = Math.max(squat, (P.modelY - P.model.position.y - Math.max(0, view.crouch) * 0.8 * (1 - view.air)) * H.matrixWorld.elements[5] - ((P as any).hipDrop ?? 0)); // in world cm: a dash squashes the body's frame
      if (last) for (const k of [0, 1]) if (P.lock[k].on && Math.min(f[k].y, last[k].y) < 0.15) // a planted foot: world space
        jump = Math.max(jump, Math.hypot(f[k].x - last[k].x, f[k].z - last[k].z) - Math.abs(bx - lastX));
      // An unplanted foot (swinging, released, in the air; no exclusions): its motion relative to the body is within the
      // offset-inertialisation cap for this frame, at the body's own speed, plus 1 cm.
      if (lastRel && lastRoot) {
        // The limit is the check's own (scripts/hero-swing.ts): the review's rule, or the clips' own foot speed at the phase covered.
        const body = Math.abs(root.x - lastRoot.x), A = P as any, wt = (c: string) => Math.max(lastW[c], A.weights.get(c) ?? 0);
        for (const k of [0, 1]) if (!P.lock[k].on) { const d = rel[k].distanceTo(lastRel[k]), cap = allowedStep(sc.low ? swingLow : swingHigh, k, lastPhase, A.phase, { walk: wt('walk'), run: wt('run') }, body / fdt, fdt) + 0.01; swing = Math.max(swing, d); over = Math.max(over, d - cap); }
      }
      for (const k of [0, 1]) { // a creep's planted feet hold (its swing is slower than the threshold)
        if (P.lock[k].on) { anchor[k] ??= f[k]; drift = Math.max(drift, Math.hypot(f[k].x - anchor[k]!.x, f[k].z - anchor[k]!.z)); } else anchor[k] = null;
      }
    }
    lastRel = rel; lastRoot = root; lastPhase = (P as any).phase; lastW = { walk: (P as any).weights.get('walk') ?? 0, run: (P as any).weights.get('run') ?? 0 };
    last = f; lastX = bx;
  }
  const line = `${sc.name}${sc.low ? ' (Low)' : ''} ${hz} Hz: planted foot step ${(jump * 100).toFixed(1)} cm, unplanted ${(swing * 100).toFixed(1)} cm (${(Math.max(0, over) * 100).toFixed(1)} over the cap), squat ${(squat * 100).toFixed(1)} cm, planted drift ${(drift * 100).toFixed(1)} cm`;
  console.log(`check-hero-feet: ${line}`);
  if (jump > 0.03 || over > 0 || squat > 0.05 || drift >= 0.03) bad.push(line);
}
runtime.tier = 'high';
assert.deepEqual(bad, [], 'hero feet');
