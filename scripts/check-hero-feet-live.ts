// Hero feet, measured as a player sees them: the real Game (controller, Rapier, combat) drives the shipped rig on the
// seed-1 forest, and every rendered frame reads each ankle bone's final world position against the body's. No exclusions:
//   unplanted - an ankle not held by a lock moves relative to the body no more than the foot filter's cap for that frame
//               (FOOT_CAP + FOOT_CAP_K x the body's ground speed up to a run, times the frame's dt) plus 1 cm;
//   drift     - a planted ankle stays within 3 cm of where it planted (world x, z);
// over a randomized sweep of transition timings per case (run reversal, ground dash, jump and landing, creep either way),
// on both heroes, at 60 and 30 Hz displays. Run via `npm run check`; SWEEP=n sets the timings per case (default 200).
import { TUNING } from '../src/game/controller.ts';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { initRapier } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { Game } from '../src/game/game.ts';
import type { RawInput } from '../src/game/input.ts';
import { LevelStream } from '../src/world/stream.ts';
import { forestDressing, type StreamAssets } from '../src/world/forestDressing.ts';
import { runtime } from '../src/render/quality.ts';
import { swingTable, allowedStep } from './hero-swing.ts';

const mod = await import(process.env.PLAYER_FILE ? `../src/render/${process.env.PLAYER_FILE}` : '../src/render/player.ts');
const { Player } = mod;
const load = (file: string) => { const buf = readFileSync(new URL(`../public/models/${file}`, import.meta.url));
  return new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((res, rej) =>
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res as never, rej)); };
const gltf = { high: await load('hero.glb'), low: await load('hero-low.glb') };
const swing = { high: swingTable(gltf.high), low: swingTable(gltf.low) };
await initRapier();

const SWEEP = Number(process.env.SWEEP ?? 200), ONLY = process.env.ONLY ? new RegExp(process.env.ONLY) : null;
let seed = 7; const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const N: RawInput = { move: 0, jump: false, attack: false, dash: false };
type Case = { name: string; secs: number; input: (t: number) => Partial<RawInput> };
const cases = (): Case[] => {
  const t0 = 0.8 + rnd() * 1.2, hold = 1 + Math.floor(rnd() * 12) / 60, dir = rnd() < 0.5 ? 1 : -1, creep = 0.05 + rnd() * 0.3, jm = [0, 1, 1][Math.floor(rnd() * 3)];
  return [
    { name: 'reversal', secs: t0 + 1.4, input: (t) => ({ move: t < t0 ? 1 : -1 }) },
    { name: 'dash', secs: t0 + 1.6, input: (t) => ({ move: rnd() < 0 ? 0 : 1, dash: t >= t0 && t < t0 + 1 / 60 }) },
    { name: 'dash from rest', secs: t0 + 1.6, input: (t) => ({ move: t < t0 ? 0 : 1, dash: t >= t0 && t < t0 + 1 / 60 }) },
    { name: 'landing', secs: t0 + 1.8, input: (t) => ({ move: jm, jump: t >= t0 && t < t0 + hold }) },
    { name: 'steady run', secs: 4.5, input: () => ({ move: dir }) },
    { name: 'creep', secs: Math.max(t0, 1.5) + 2, input: (t) => ({ move: (t < t0 ? 1 : creep) * dir }) },
  ];
};

const bad: string[] = [];
for (const tier of ['high', 'low'] as const) for (const hz of [60, 30]) {
  runtime.tier = tier;
  const level = new LevelData(1), ground = makeGround(level);
  const player = new Player(1, ground);
  player.attachHero({ scene: clone(gltf[tier].scene) as THREE.Group, animations: gltf[tier].animations });
  const g = new Game(ground, player, new THREE.PerspectiveCamera(), START_X);
  const gm = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshBasicMaterial();
  const a: StreamAssets = { ash: m, bark: m, rock: m, blockRock: m, trees: [gm, gm, gm, gm], rocks: [gm], stump: gm, emberTree: gm, brazier: gm, lamp: gm };
  const stream = new LevelStream(level, ground, g.phys, forestDressing(a)); stream.update(START_X); stream.flush();
  g.dashUnlocked = true;
  const P = player as unknown as { bones: Record<string, THREE.Object3D>; hero: THREE.Object3D; lock: { on: boolean; wait: boolean }[]; phase: number; weights: Map<string, number>; foff?: THREE.Vector3[]; cur: { turn: number } };
  const worst = new Map<string, { over: number; d: number; drift: number; line: string }>();
  for (let n = 0; n < SWEEP; n++) for (const c of cases()) {
    if (ONLY && !ONLY.test(c.name)) continue;
    g.respawn(START_X + 2);
    for (let i = 0; i < 30; i++) g.render(g.advance(1 / hz, () => N)); // settle, standing
    let prevW = { walk: P.weights.get('walk') ?? 0, run: P.weights.get('run') ?? 0 }, prevPhase = P.phase, foffSum = 0, foffMax = 0, planted = 0, frames = 0, driftAt = '', t = 0, prevRel: THREE.Vector3[] | null = null, prevRoot: THREE.Vector3 | null = null, over = -1, dmax = 0, drift = 0, at = '';
    const anchor: (THREE.Vector3 | null)[] = [null, null], wasOn = [false, false];
    const start = g.simTime;
    while (g.simTime - start < c.secs) {
      const alpha = g.advance(1 / hz, (time) => ({ ...N, ...c.input(time - start) })); g.render(alpha);
      player.group.updateMatrixWorld(true);
      const root = new THREE.Vector3().setFromMatrixPosition(P.hero.matrixWorld);
      const ank = [0, 1].map((k) => new THREE.Vector3().setFromMatrixPosition(P.bones[k ? 'DEF-footR' : 'DEF-footL'].matrixWorld));
      const rel = ank.map((v) => v.clone().sub(root));
      if (prevRel && prevRoot) {
        const fdt = 1 / hz, w = { walk: Math.max(prevW.walk, P.weights.get('walk') ?? 0), run: Math.max(prevW.run, P.weights.get('run') ?? 0) }; // the weights over the frame's ticks
        for (const k of [0, 1]) {
          const on = P.lock[k].on;
          if (!on) { const d = rel[k].distanceTo(prevRel[k]), cap = allowedStep(swing[tier], k, prevPhase, P.phase, w, Math.abs(root.x - prevRoot.x) / fdt, fdt) + 0.01; dmax = Math.max(dmax, d); if (d - cap > over) { over = d - cap; at = `t=${t.toFixed(3)} ${k ? 'R' : 'L'} ${(d * 100).toFixed(1)} cm vs cap ${(cap * 100).toFixed(1)}, body ${((root.x - prevRoot.x) * 100).toFixed(1)} cm, ankle ${((ank[k].x - (prevRel[k].x + prevRoot.x)) * 100).toFixed(1)} cm x, y ${(ank[k].y * 100).toFixed(0)}, was ${wasOn[k] ? 'planted' : 'free'}${P.lock[k].wait ? ' wait' : ''}, off ${((P.foff?.[k].length() ?? 0) * 100).toFixed(1)} cm, turn ${P.cur.turn.toFixed(2)}`; } }
          if (on) { if (!wasOn[k]) anchor[k] = ank[k].clone(); const dr = Math.hypot(ank[k].x - anchor[k]!.x, ank[k].z - anchor[k]!.z); if (dr > drift) { drift = dr; driftAt = `t=${t.toFixed(3)} ${k ? 'R' : 'L'} turn ${P.cur.turn.toFixed(2)}`; } }
          wasOn[k] = on;
        }
      }
      if (t > 1.5 && Math.abs(g.move.vx) > TUNING.maxSpeed * 0.9) { frames += 2; planted += +P.lock[0].on + +P.lock[1].on; }
      if (process.env.FOFF && t > 1.5 && c.name === 'steady run') for (const k of [0, 1]) { const o = P.foff?.[k].length() ?? 0; foffSum += o; foffMax = Math.max(foffMax, o); }
      prevRel = rel; prevRoot = root; prevPhase = P.phase; prevW = { walk: P.weights.get('walk') ?? 0, run: P.weights.get('run') ?? 0 }; t += 1 / hz;
    }
    const key = c.name, w = worst.get(key);
    const line = `${c.name} ${tier} ${hz} Hz: worst unplanted ankle ${(dmax * 100).toFixed(1)} cm/frame, ${(Math.max(0, over) * 100).toFixed(1)} cm over the cap (${at}), planted drift ${(drift * 100).toFixed(1)} cm${drift >= 0.03 ? ` (${driftAt})` : ''}`;
    if (!w || over > w.over || drift > w.drift) worst.set(key, { over: Math.max(over, w?.over ?? -1), d: dmax, drift: Math.max(drift, w?.drift ?? 0), line });
    if (over > 0 || drift >= 0.03) bad.push(line);
    if (c.name === 'steady run' && process.env.FOFF) console.log('foff', tier, hz, 'mean', (100 * foffSum / frames).toFixed(1), 'max', (100 * foffMax).toFixed(1), 'cm');
    if (c.name === 'steady run' && process.env.DUTY) console.log('duty', tier, hz, (100 * planted / frames).toFixed(1));
    if (c.name === 'steady run' && planted / frames <= 0.2) bad.push(`steady run ${tier} ${hz} Hz: planted duty while running ${(100 * planted / frames).toFixed(0)}%, wants above 20%`);
  }
  for (const w of worst.values()) console.log(`check-hero-feet-live: ${w.line}`);
}
console.log(`check-hero-feet-live: ${bad.length} failing runs`);
assert.deepEqual(bad.slice(0, 12), [], 'hero feet in live play');
