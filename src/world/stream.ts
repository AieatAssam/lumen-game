import * as THREE from 'three';
import type RAPIER from '@dimforge/rapier2d-compat';
import { mulberry32, range, type Rng } from '../rng';
import type { Physics } from '../game/physics';
import { CHUNK, chunkRng, LevelData, LEVEL_X0, SAMPLES, STEP, type ChunkData, type Landmark } from './levelgen';
import { chunkBlocksGeometry } from './level';
import { groundRows, PATCH_Z_FAR, type Ground } from './terrain';

// Streams the level around the camera, chunk by chunk, in two windows:
//  - near: play-plane ground patch, blocks, colliders, foreground and near props, landmarks (about ±60 m);
//  - mid: tree lines and cliffs into the fog (about ±140 m; the farthest trees are visible ±110 m from the camera).
// Colliders and the blocks list are made at once when a chunk enters (cheap, and the player must never outrun them);
// geometry is built by time-sliced jobs, a slice per frame, and shows only when complete. Ground patches come from a
// fixed pool of preallocated buffers; dressing goes into pooled instanced meshes refilled when the chunk set changes.
// Nothing compiles mid-play: every mesh kind exists from the first frame (see compileAll).

export const NEAR_BEHIND = 56, NEAR_AHEAD = 72, MID_BEHIND = 130, MID_AHEAD = 150;
const BUDGET_MS = 1.0;
const CAST_TREES = 4;

interface Placement { x: number; y: number; z: number; s: number; ry: number; tilt?: number; lie?: number }

/** One instanced mesh fed by many chunks: each chunk's instance matrices are kept and concatenated on change. */
class Band {
  readonly mesh: THREE.InstancedMesh;
  private readonly parts = new Map<number, Float32Array>();
  dirty = false;
  constructor(geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) {
    this.mesh = new THREE.InstancedMesh(geo, mat, cap);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = shadows;
    this.mesh.receiveShadow = true;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  }
  set(chunk: number, m: Float32Array | undefined): void {
    if (m && m.length) this.parts.set(chunk, m); else if (!this.parts.delete(chunk)) return;
    this.dirty = true;
  }
  refresh(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const arr = this.mesh.instanceMatrix.array as Float32Array, cap = arr.length / 16;
    let n = 0;
    for (const m of this.parts.values()) { const k = Math.min(m.length / 16, cap - n); arr.set(m.subarray(0, k * 16), n * 16); n += k; }
    this.mesh.count = n;
    this.mesh.visible = n > 0; // an empty instanced mesh still costs a draw per pass
    this.mesh.instanceMatrix.clearUpdateRanges();
    this.mesh.instanceMatrix.addUpdateRange(0, n * 16);
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}

const _o = new THREE.Object3D();
const _q = new THREE.Quaternion();
const _z = new THREE.Vector3(0, 0, 1);
function matrices(list: Placement[]): Float32Array {
  const out = new Float32Array(list.length * 16);
  list.forEach((p, i) => {
    _o.position.set(p.x, p.y, p.z);
    _o.rotation.set(p.tilt ?? 0, p.ry, (p.tilt ?? 0) * 0.5);
    if (p.lie) _o.quaternion.multiply(_q.setFromAxisAngle(_z, p.lie)); // fallen: the trunk lies along the ground
    _o.scale.setScalar(p.s);
    _o.updateMatrix();
    _o.matrix.toArray(out, i * 16);
  });
  return out;
}

/** Ground patch for one chunk: x0..x1 at 0.25 m, z from 14 to PATCH_Z_FAR; normals from neighbouring samples so
 * patches meet without a crease. Buffers are preallocated; the index is shared by every patch. */
class Patch {
  readonly mesh: THREE.Mesh;
  readonly pos: Float32Array; readonly nrm: Float32Array;
  chunk = -1;
  static readonly zs = groundRows(14, PATCH_Z_FAR);
  static readonly cols = SAMPLES + 1;
  static index?: THREE.BufferAttribute;
  constructor(mat: THREE.Material) {
    const { zs, cols } = Patch;
    const n = zs.length * cols;
    this.pos = new Float32Array(n * 3); this.nrm = new Float32Array(n * 3);
    if (!Patch.index) {
      const idx = new Uint32Array((zs.length - 1) * (cols - 1) * 6);
      let o = 0;
      for (let r = 0; r < zs.length - 1; r++) for (let i = 0; i < cols - 1; i++) {
        const a = r * cols + i, b = a + 1, c = a + cols, d = c + 1;
        idx[o++] = a; idx[o++] = b; idx[o++] = c; idx[o++] = b; idx[o++] = d; idx[o++] = c;
      }
      Patch.index = new THREE.BufferAttribute(idx, 1);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('normal', new THREE.BufferAttribute(this.nrm, 3).setUsage(THREE.DynamicDrawUsage));
    g.setIndex(Patch.index);
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.receiveShadow = true;
    this.mesh.castShadow = false; // receives only: its own shadow is invisible from this camera
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }
  /** Fills the buffers for chunk c, a few rows per slice. */
  *build(c: ChunkData, ground: Ground): Generator<void> {
    const { zs, cols } = Patch, R = zs.length;
    // Heights with a one-sample ring on every side, for central-difference normals.
    const gx = (i: number) => c.x0 + (i - 1) * STEP;
    const gz = (r: number) => (r === 0 ? zs[0] + 0.25 : r === R + 1 ? zs[R - 1] - 0.5 : zs[r - 1]);
    const W = cols + 2, Hh = new Float32Array((R + 2) * W);
    for (let r = 0; r < R + 2; r++) {
      const z = gz(r);
      for (let i = 0; i < W; i++) Hh[r * W + i] = ground.groundY(gx(i), z);
      if (r % 6 === 5) yield;
    }
    for (let r = 0; r < R; r++) {
      const z = zs[r], zUp = gz(r), zDn = gz(r + 2);
      for (let i = 0; i < cols; i++) {
        const o = (r * cols + i) * 3, h = Hh[(r + 1) * W + i + 1];
        this.pos[o] = c.x0 + i * STEP; this.pos[o + 1] = h; this.pos[o + 2] = z;
        // Normal = cross(d/dz, d/dx) of the surface, from neighbouring samples.
        const dhx = (Hh[(r + 1) * W + i + 2] - Hh[(r + 1) * W + i]) / (2 * STEP);
        const dhz = (Hh[r * W + i + 1] - Hh[(r + 2) * W + i + 1]) / (zUp - zDn);
        const l = Math.hypot(dhx, 1, dhz);
        this.nrm[o] = -dhx / l; this.nrm[o + 1] = 1 / l; this.nrm[o + 2] = -dhz / l;
      }
      if (r % 20 === 19) yield;
    }
    const g = this.mesh.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.normal as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** Shared assets the stream instantiates. */
export interface StreamAssets {
  ash: THREE.Material; bark: THREE.Material; rock: THREE.Material; blockRock: THREE.Material;
  trees: THREE.BufferGeometry[]; rocks: THREE.BufferGeometry[]; stump: THREE.BufferGeometry;
  emberTree: THREE.BufferGeometry; brazier: THREE.BufferGeometry; lamp: THREE.BufferGeometry;
}

interface NearChunk { data: ChunkData; colliders: RAPIER.Collider[]; patch?: Patch; blocks?: THREE.Mesh; job?: Generator<void>; ready: boolean; stumps: THREE.Vector3[]; embers: THREE.Vector3[] }
interface MidChunk { job?: Generator<void>; ready: boolean }

export class LevelStream {
  readonly group = new THREE.Group();
  readonly near = new Map<number, NearChunk>();
  readonly mid = new Map<number, MidChunk>();
  /** Landmarks of the loaded chunks, by stable id. 4b relights these. */
  readonly landmarks = new Map<string, Landmark>();
  /** Called when a landmark's chunk loads (true) or unloads (false). Inert props until 4b gives them light. */
  onLandmark?: (l: Landmark, loaded: boolean) => void;
  /** Burning stumps and ember trees of the loaded chunks, for the particle pool (ashForestFx). */
  readonly stumps: THREE.Vector3[] = [];
  readonly emberSpots: THREE.Vector3[] = [];
  /** Ember pits of the loaded chunks: x span and rim height. */
  readonly emberPits: { x0: number; x1: number; y: number }[] = [];
  private readonly pool: Patch[] = [];
  private readonly bands = new Map<string, Band>();
  private jobs = 0;
  /** Last update's camera x and the window it implies. */
  camX = 0;

  constructor(private readonly level: LevelData, private readonly ground: Ground, private readonly phys: Physics, private readonly a: StreamAssets) {
    const span = (b: number, f: number) => Math.ceil((b + f) / CHUNK) + 2;
    for (let i = 0; i < span(NEAR_BEHIND, NEAR_AHEAD); i++) { const p = new Patch(a.ash); this.pool.push(p); this.group.add(p.mesh); }
    const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) => {
      const b = new Band(geo, mat, cap, shadows); this.bands.set(key, b); this.group.add(b.mesh);
    };
    // Shadow casters cost a draw per shadow pass (the moon, and six for the figure's cube map), so few kinds cast:
    // trees near the plane in CAST_TREES shapes, props and blocks. Rocks, foreground and far trees only receive.
    a.trees.forEach((g, i) => { if (i < CAST_TREES) band(`tree${i}`, g, a.bark, 96, true); band(`treeFar${i}`, g, a.bark, 256, false); });
    a.rocks.forEach((g, i) => band(`rockFar${i}`, g, a.rock, 420, false));
    band('stump', a.stump, a.bark, 16, true);
    band('emberTree', a.emberTree, a.bark, 16, true);
    band('brazier', a.brazier, a.rock, 16, true);
    band('lamp', a.lamp, a.rock, 32, true);
  }

  get liveNear(): number { return [...this.near.values()].filter((c) => c.ready).length; }
  get liveMid(): number { return [...this.mid.values()].filter((c) => c.ready).length; }
  get pending(): number { return this.jobs; }

  /** Brings the chunk sets in line with the camera. Colliders and blocks follow at once; geometry is queued. */
  update(camX: number): void {
    this.camX = camX;
    const want = (behind: number, ahead: number) => {
      const s = new Set<number>();
      for (let i = LevelData.indexAt(camX - behind); i <= LevelData.indexAt(camX + ahead); i++) s.add(i);
      return s;
    };
    const wn = want(NEAR_BEHIND, NEAR_AHEAD), wm = want(MID_BEHIND, MID_AHEAD);
    let changed = false;
    for (const i of [...this.near.keys()]) if (!wn.has(i)) { this.dropNear(i); changed = true; }
    for (const i of [...this.mid.keys()]) if (!wm.has(i)) this.dropMid(i);
    for (const i of wn) if (!this.near.has(i)) { this.addNear(i); changed = true; }
    for (const i of wm) if (!this.mid.has(i)) this.mid.set(i, { job: this.midJob(i), ready: false });
    if (changed) {
      this.ground.boxes.length = 0;
      const ks = [...this.near.keys()].sort((p, q) => p - q);
      for (const k of ks) this.ground.boxes.push(...this.near.get(k)!.data.boxes);
    }
  }

  /** Runs queued jobs, nearest chunk first, for up to budget ms (Infinity: all of them). */
  work(budget = BUDGET_MS): void {
    const t0 = performance.now();
    const order = (m: Map<number, { job?: Generator<void> }>) => [...m.entries()].filter(([, c]) => c.job).sort((p, q) => Math.abs(this.centre(p[0]) - this.camX) - Math.abs(this.centre(q[0]) - this.camX));
    let left = 0;
    for (const list of [order(this.near), order(this.mid)]) for (const [, c] of list) {
      while (c.job && performance.now() - t0 < budget) if (c.job.next().done) c.job = undefined;
      if (c.job) left++;
    }
    this.jobs = left;
    for (const b of this.bands.values()) b.refresh();
  }

  private centre(i: number): number { return LEVEL_X0 + (i + 0.5) * CHUNK; }

  private addNear(i: number): void {
    const data = this.level.chunk(i);
    const colliders = [this.phys.addTerrain(data.x0, STEP, data.heights), ...data.boxes.map((b) => this.phys.addBox(b.cx, b.cy, b.hx, b.hy))];
    const c: NearChunk = { data, colliders, ready: false, stumps: [], embers: [] };
    c.job = this.nearJob(c);
    this.near.set(i, c);
  }

  private dropNear(i: number): void {
    const c = this.near.get(i)!;
    for (const col of c.colliders) this.phys.remove(col);
    if (c.patch) { c.patch.mesh.visible = false; c.patch.chunk = -1; this.pool.push(c.patch); }
    if (c.blocks) { this.group.remove(c.blocks); c.blocks.geometry.dispose(); }
    for (const b of this.bands.values()) b.set(i, undefined);
    if (c.ready) for (const l of c.data.landmarks) { const m = this.landmarks.get(l.id)!; this.landmarks.delete(l.id); this.onLandmark?.(m, false); }
    this.near.delete(i);
    this.collectSpots();
  }

  private dropMid(i: number): void {
    for (const b of this.bands.values()) b.set(-1 - i, undefined);
    this.mid.delete(i);
  }

  private collectSpots(): void {
    this.stumps.length = 0; this.emberSpots.length = 0; this.emberPits.length = 0;
    for (const c of this.near.values()) if (c.ready) {
      this.stumps.push(...c.stumps); this.emberSpots.push(...c.embers);
      for (const p of c.data.pits) if (p.ember) this.emberPits.push({ x0: p.x0, x1: p.x1, y: p.floor + 14 });
    }
  }

  /** Near dressing and geometry for one chunk, in slices. */
  private *nearJob(c: NearChunk): Generator<void> {
    const d = c.data, i = d.index, g = this.ground, rng = chunkRng(this.level.seed, i, 2);
    const blocked = (x: number, z: number, pad: number) => z > -8 && (d.pits.some((p) => x > p.x0 - pad && x < p.x1 + pad) || g.boxes.some((b) => Math.abs(x - b.cx) < b.hx + pad && z > -7));
    const lists = new Map<string, Placement[]>();
    const put = (key: string, p: Placement) => { let l = lists.get(key); if (!l) lists.set(key, l = []); l.push(p); };
    const nT = this.a.trees.length, nR = this.a.rocks.length;
    // Composition: clearings, open forest or dense stands, decided per chunk.
    const r = rng(), mood = r < 0.22 ? 0.25 : r < 0.5 ? 2.2 : 1;
    // Foreground, out of focus, framing the shot.
    for (let x = d.x0 + rng() * 18; x < d.x1; x += range(rng, 14, 22)) {
      const z = range(rng, 4, 6);
      if (mood < 0.5 && rng() < 0.5) continue;
      put(`treeFar${Math.floor(rng() * nT)}`, { x, y: g.groundY(x, z), z, s: range(rng, 0.8, 0.95), ry: rng() * 6.28 });
    }
    // Near trees (shadow casters, kept few).
    const nNear = Math.round(4.5 * mood * range(rng, 0.7, 1.3));
    for (let k = 0; k < nNear; k++) {
      const z = range(rng, -2.6, -30), x = range(rng, d.x0, d.x1);
      if (blocked(x, z, 1.5)) continue;
      put(`tree${Math.floor(rng() * CAST_TREES)}`, { x, y: g.groundY(x, z), z, s: range(rng, 0.8, 1.25), ry: rng() * 6.28 });
    }
    yield;
    // Rocks: a few casting near the plane, many more as dressing.
    for (let k = 0; k < 44; k++) {
      const z = range(rng, 4, -32), x = range(rng, d.x0, d.x1);
      if ((z > -2.5 && z < 2) || blocked(x, z, 0.5)) continue;
      const s = range(rng, 0.15, 0.9) * (z < -10 ? 1.8 : 1);
      put(`rockFar${k % nR}`, { x, y: g.groundY(x, z) - s * 0.3, z, s, ry: rng() * 6.28, tilt: range(rng, -0.3, 0.3) });
    }
    // Burning stump: the strip's own at x 2.3; elsewhere about one chunk in three.
    const stump = (x: number, z: number) => {
      put('stump', { x, y: g.groundY(x, z), z, s: 1, ry: rng() * 6.28 });
      c.stumps.push(new THREE.Vector3(x, g.groundY(x, z) + 1.6, z));
    };
    if (d.x0 <= 2.3 && d.x1 > 2.3) stump(2.3, -0.9);
    else if (rng() < 0.33) { const x = range(rng, d.x0 + 3, d.x1 - 3), z = -range(rng, 1.0, 1.8); if (!blocked(x, z, 2.5)) stump(x, z); }
    // Fallen trunks lying in the near background.
    if (rng() < 0.4) {
      const z = -range(rng, 3.5, 14), x = range(rng, d.x0, d.x1);
      if (!blocked(x, z, 3)) put(`tree${Math.floor(rng() * CAST_TREES)}`, { x, y: g.groundY(x, z) + 0.25, z, s: range(rng, 0.45, 0.7), ry: range(rng, -0.6, 0.6), lie: Math.PI / 2 * (rng() < 0.5 ? 1 : -1) * range(rng, 0.92, 1) });
    }
    // Landmarks (inert until relit).
    const marks: Landmark[] = [];
    for (const l of d.landmarks) {
      const y = g.groundY(l.x, l.z);
      marks.push({ ...l, y }); // y: the ground under it (the chunk data holds the play-plane height)
      put(l.kind, { x: l.x, y, z: l.z, s: 1, ry: mulberry32(i * 31 + l.x)() * 6.28 });
      if (l.kind === 'emberTree') c.embers.push(new THREE.Vector3(l.x, y + 2.2, l.z));
    }
    yield;
    // Blocks.
    // Blocks, merged: one mesh per chunk.
    const bg = yield* chunkBlocksGeometry(d.boxes, g.groundY, this.level.seed * 977 + i);
    if (bg) { c.blocks = new THREE.Mesh(bg, this.a.blockRock); c.blocks.castShadow = c.blocks.receiveShadow = true; }
    // Ground patch.
    const patch = this.pool.pop()!;
    patch.chunk = i; c.patch = patch;
    yield* patch.build(d, g);
    // Show it all at once.
    patch.mesh.visible = true;
    if (c.blocks) this.group.add(c.blocks);
    for (const [k, l] of lists) this.bands.get(k)!.set(i, matrices(l));
    c.ready = true;
    for (const l of marks) { this.landmarks.set(l.id, l); this.onLandmark?.(l, true); }
    this.collectSpots();
  }

  /** Mid-background tree lines and cliffs for one chunk. Keys are -1 - i so they never collide with near parts. */
  private *midJob(i: number): Generator<void> {
    const d = this.level.chunk(i), g = this.ground, rng: Rng = chunkRng(this.level.seed, i, 3);
    const lists = new Map<string, Placement[]>();
    const put = (key: string, p: Placement) => { let l = lists.get(key); if (!l) lists.set(key, l = []); l.push(p); };
    const nT = this.a.trees.length, nR = this.a.rocks.length;
    // Stands thicken and thin over a few hundred metres.
    const dens = 0.45 + 1.3 * (0.5 + 0.5 * Math.sin(d.x0 * 0.011 + this.level.seed) * Math.sin(d.x0 * 0.0037 + 2));
    const n = Math.round(15 * dens);
    for (let k = 0; k < n; k++) {
      const z = -30 - Math.pow(rng(), 1.2) * 330, x = range(rng, d.x0, d.x1);
      put(`treeFar${Math.floor(rng() * nT)}`, { x, y: g.groundY(x, z), z, s: range(rng, 0.7, 1.2), ry: rng() * 6.28 });
      if (k % 5 === 4) yield;
    }
    // Cliffs far behind, about one chunk in two: low enough that the moonlit sky, the ridges and the fog shafts stay
    // open above them (the approved look is lit from behind; big near cliffs turned whole sections black).
    if (rng() < 0.5) {
      const z = range(rng, -160, -300), x = range(rng, d.x0, d.x1), s = range(rng, 14, 28);
      put(`rockFar${Math.floor(rng() * nR)}`, { x, y: g.groundY(x, z) - s * 0.35, z, s, ry: rng() * 6.28 });
    }
    for (const [k, l] of lists) this.bands.get(k)!.set(-1 - i, matrices(l));
    const m = this.mid.get(i);
    if (m) m.ready = true;
  }

  /** Builds everything queued at once (load, respawn far away). */
  flush(): void { this.work(Infinity); }

  /** First and last chunk of the level whose crawlers may wake: those inside the near window, with margin. */
  activeRange(): [number, number] { return [this.camX - NEAR_BEHIND + 12, this.camX + NEAR_AHEAD - 20]; }
}
