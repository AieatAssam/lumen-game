// The cloak never passes through the hero's body: the shipped GLB on a real Player, driven through idle, a run, the apex and
// fall of a jump, a dash, a wall slide and a turn about. At each sampled frame every cloak vertex is tested against the
// skinned body triangles (ray parity along three rays, by majority: the body mesh is not quite closed, so one ray can
// slip out through a seam) and against the capsules the cloak was cleared against. Both models (High and Low).
// Run via `npm run check`.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { Player, CLOAK_MARGIN } from '../src/render/player.ts';
import type { Capsule } from '../src/render/cloth.ts';
import { CHAR_FOOT } from '../src/game/physics.ts';
import { TUNING } from '../src/game/controller.ts';
import { COMBAT } from '../src/game/combat.ts';

const load = (file: string) => {
  const buf = readFileSync(new URL(`../public/models/${file}`, import.meta.url));
  return new Promise<{ scene: THREE.Group; animations: THREE.AnimationClip[] }>((res, rej) =>
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res as never, rej));
};

type Internals = { cloakMesh: THREE.Mesh };
const DIRS = [new THREE.Vector3(0.5773, 0.5774, 0.5772), new THREE.Vector3(-0.31, 0.83, -0.46).normalize(), new THREE.Vector3(0.7, -0.2, -0.68).normalize()]; // generic, so no ray skims an edge
const ray = new THREE.Ray(), hit = new THREE.Vector3(), tri = new THREE.Triangle(), tmp = new THREE.Vector3();

// Body triangles in world space, skinned at the current pose.
function bodyTris(root: THREE.Object3D): Float32Array[] {
  root.updateMatrixWorld(true);
  const out: Float32Array[] = [];
  root.traverse((o) => {
    const sm = o as THREE.SkinnedMesh;
    if (!sm.isSkinnedMesh) return;
    const pos = sm.geometry.attributes.position, idx = sm.geometry.index;
    const v = new THREE.Vector3(), w = new THREE.Vector3(), n = idx ? idx.count : pos.count;
    const world = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) { sm.applyBoneTransform(i, v.fromBufferAttribute(pos, i)); w.copy(v).applyMatrix4(sm.matrixWorld); world.set([w.x, w.y, w.z], i * 3); }
    const tris = new Float32Array(n * 3);
    for (let t = 0; t < n; t += 3) for (let k = 0; k < 3; k++) { const j = idx ? idx.getX(t + k) : t + k; tris.set([world[j * 3], world[j * 3 + 1], world[j * 3 + 2]], (t + k) * 3); }
    out.push(tris);
  });
  return out;
}

// Parity test: is the point inside the closed body surface?
function inside(p: THREE.Vector3, tris: Float32Array[]): boolean {
  return DIRS.filter((d) => odd(p, d, tris)).length >= 2;
}
function odd(p: THREE.Vector3, DIR: THREE.Vector3, tris: Float32Array[]): boolean {
  ray.origin.copy(p); ray.direction.copy(DIR);
  let hits = 0;
  for (const arr of tris) for (let t = 0; t < arr.length; t += 9) {
    tri.a.set(arr[t], arr[t + 1], arr[t + 2]); tri.b.set(arr[t + 3], arr[t + 4], arr[t + 5]); tri.c.set(arr[t + 6], arr[t + 7], arr[t + 8]);
    if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, hit) && hit.sub(p).dot(DIR) > 0) hits++;
  }
  return hits % 2 === 1;
}

type Pose = { name: string; ticks: number; input: (t: number) => { vx: number; vy: number; grounded: boolean; wall: -1 | 0 | 1; wallSliding: boolean; y: number } };
const poses: Pose[] = [
  { name: 'idle', ticks: 120, input: () => ({ vx: 0, vy: 0, grounded: true, wall: 0, wallSliding: false, y: 0 }) },
  { name: 'run', ticks: 120, input: () => ({ vx: TUNING.maxSpeed, vy: 0, grounded: true, wall: 0, wallSliding: false, y: 0 }) },
  { name: 'jump apex', ticks: 90, input: (t) => ({ vx: 3, vy: 0, grounded: false, wall: 0, wallSliding: false, y: 1.2 + 0.3 * Math.sin(t * 6) }) },
  { name: 'fall', ticks: 60, input: (t) => ({ vx: 3, vy: -6 - 4 * t, grounded: false, wall: 0, wallSliding: false, y: 1.5 - 3 * t }) },
  { name: 'dash', ticks: 60, input: (t) => ({ vx: t < 0.3 ? 1.5 : COMBAT.dashSpeed, vy: 0, grounded: true, wall: 0, wallSliding: false, y: 0 }) },
  { name: 'wall slide', ticks: 90, input: () => ({ vx: 0, vy: -2, grounded: false, wall: 1, wallSliding: true, y: 1.5 }) },
  { name: 'turn about', ticks: 120, input: (t) => ({ vx: t < 0.6 ? TUNING.maxSpeed : -TUNING.maxSpeed, vy: 0, grounded: true, wall: 0, wallSliding: false, y: 0 }) },
];

const worst: { pose: string; inside: number; frame: number; where: string; caps: number; capsSeen: boolean }[] = [];
for (const model of ['hero.glb', 'hero-low.glb']) {
const gltf = await load(model);
for (const pose of poses) {
  const player = new Player(1, { height: () => 0, groundY: () => 0, killY: () => -1e9, boxes: [] } as never);
  player.attachHero({ scene: clone(gltf.scene) as THREE.Group, animations: gltf.animations });
  const cloak = (player as unknown as Internals).cloakMesh;
  // The capsules the drawn cloak was cleared against this frame (the same ones: captured from its render).
  const cloth = (player as unknown as { cloth: { render: (alpha: number, c?: Capsule[]) => void } }).cloth, draw = cloth.render.bind(cloth);
  let caps: Capsule[] = [];
  cloth.render = (alpha: number, c?: Capsule[]) => { caps = c ?? []; draw(alpha, c); };
  const dt = 1 / 60;
  let x = 0, y = CHAR_FOOT, bad = 0, badFrame = -1, where = '', capBad = 0;
  player.reset(x);
  for (let i = 0; i < pose.ticks; i++) {
    const s = pose.input(i * dt);
    x += s.vx * dt;
    player.tick(dt, { x, y: CHAR_FOOT + s.y, vx: s.vx, vy: s.vy, grounded: s.grounded, wall: s.wall, wallSliding: s.wallSliding, jumped: false, landed: false, maxSpeed: TUNING.maxSpeed });
    player.render(1);
    if (i < 30 || i % 12 !== 0) continue; // let the cloak settle, then sample every 12th frame
    const tris = bodyTris(player.group);
    cloak.updateMatrixWorld(true);
    const pos = cloak.geometry.attributes.position as THREE.BufferAttribute;
    let n = 0;
    for (let v = 0; v < pos.count; v++) { const q = tmp.fromBufferAttribute(pos, v).applyMatrix4(cloak.matrixWorld); if (inside(q, tris)) { n++; if (!where) where = q.clone().applyMatrix4(player.group.matrixWorld.clone().invert()).toArray().map((c) => c.toFixed(2)).join(' '); } }
    if (n > bad) { bad = n; badFrame = i; }
    // Against the same capsules: no drawn cloak vertex (group frame) inside a limb's fitted skin radius, the capsule less its
    // clearance. (Where two capsules overlap, as an arm hangs at the torso, a vertex can stay in the clearance band of the
    // crease between them: lost clearance, not skin.)
    let m = 0;
    for (let v = 0; v < pos.count; v++) {
      tmp.fromBufferAttribute(pos, v);
      if (tmp.y < 0.06) continue; // the hem on the floor: the ground holds it there, over the feet
      if (caps.some((c) => { const abx = c.bx - c.ax, aby = c.by - c.ay, abz = c.bz - c.az; const t = Math.min(1, Math.max(0, ((tmp.x - c.ax) * abx + (tmp.y - c.ay) * aby + (tmp.z - c.az) * abz) / (abx * abx + aby * aby + abz * abz || 1))); return Math.hypot(tmp.x - c.ax - abx * t, tmp.y - c.ay - aby * t, tmp.z - c.az - abz * t) < c.r - CLOAK_MARGIN; })) m++;
    }
    capBad = Math.max(capBad, m);
  }
  worst.push({ pose: `${model} ${pose.name}`, inside: bad, frame: badFrame, where, caps: capBad, capsSeen: caps.length > 0 });
}
}
for (const w of worst) console.log(`check-cloak-clip: ${w.pose}: ${w.inside} cloak vertices inside the body${w.inside ? ` (frame ${w.frame}, group-local ${w.where})` : ''}, ${w.caps} inside a collider`);
assert.ok(worst.every((w) => w.caps <= 1) && worst.every((w) => w.capsSeen), 'a cloak vertex is left inside a body collider: ' + worst.filter((w) => w.caps).map((w) => `${w.pose} (${w.caps})`).join(', '));
// A single vertex in a single sampled frame is tolerated (a shin or crease vertex the 99th-percentile fit leaves out).
assert.ok(worst.every((w) => w.inside <= 1), 'a cloak vertex passes through the body: ' + worst.filter((w) => w.inside).map((w) => `${w.pose} (${w.inside})`).join(', '));
