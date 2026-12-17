// The hero's foot checks' own limit, computed here and never read from the player: the review's rule (2.5 m/s plus the
// body's speed up to a run) or, if higher, 1.15 x the walk and run clips' own foot speed at the phase they are at. The
// clips' speeds come from the model's animations alone, sampled against phase, so no turn, IK, pose layer or filter
// can raise the limit.
import { TUNING } from '../src/game/controller.ts';
import * as THREE from 'three';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';

const N = 240, HERO_H = 1.98;
export type SwingTable = Record<'walk' | 'run', number[][]>; // per clip, per foot: |d position / d phase| (m per cycle)

export function swingTable(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }): SwingTable {
  const scene = clone(gltf.scene) as THREE.Group, box = new THREE.Box3().setFromObject(scene);
  scene.scale.setScalar(HERO_H / (box.max.y - box.min.y));
  const mixer = new THREE.AnimationMixer(scene), bones: Record<string, THREE.Object3D> = {};
  scene.traverse((o) => { bones[o.name] = o; });
  const out = {} as SwingTable;
  for (const c of ['walk', 'run'] as const) {
    const clip = gltf.animations.find((a) => a.name === c)!, a = mixer.clipAction(clip);
    a.play(); a.setEffectiveWeight(1);
    const pos: THREE.Vector3[][] = [[], []];
    for (let i = 0; i <= N; i++) {
      a.time = (i / N) * clip.duration; mixer.update(0); scene.updateMatrixWorld(true);
      ['DEF-footL', 'DEF-footR'].forEach((b, k) => pos[k].push(new THREE.Vector3().setFromMatrixPosition(bones[b].matrixWorld)));
    }
    a.stop();
    out[c] = pos.map((p) => p.slice(0, N).map((v, i) => v.distanceTo(p[i + 1]) * N));
  }
  return out;
}

/** The most a foot may move against the body this frame. `p0`, `p1`: the locomotion phase at the last frame and now;
 *  `w`: the walk and run weights. The clips' speed is the highest over the phase covered. */
export function allowedStep(t: SwingTable, k: number, p0: number, p1: number, w: { walk: number; run: number }, body: number, dt: number): number {
  const rule = (2.5 + Math.min(body, TUNING.maxSpeed)) * dt;
  const dp = ((p1 - p0) % 1 + 1) % 1;
  if (dp > 0.5) return rule; // not advancing (a reset or a jump back)
  let peak = 0;
  const i0 = Math.floor(((p0 % 1) + 1) % 1 * N), n = Math.ceil(dp * N) + 1; // every table entry the frame covers
  for (let j = 0; j <= n; j++) { const i = (i0 + j) % N; peak = Math.max(peak, w.walk * t.walk[k][i] + w.run * t.run[k][i]); }
  return Math.max(rule, 1.15 * peak * dp);
}
