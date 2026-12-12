import * as THREE from 'three';
import type { Ground } from '../world/terrain';
import type { Box } from '../world/level';

// Heavy cloth cloak: a position-based (Verlet) particle grid simulated at the fixed 60 Hz tick.
// The cloak is nine panels around the body, open at the front. Panels are stitched together above the
// waist and hang free below it, so slits open as the cloth moves and the core's light leaks through.
// Particles live in the figure's local frame (feet origin, +x forward, +z towards the camera). The root's
// world motion is fed back as inertia, so the cloth behaves as if simulated in world space: it trails a run,
// lifts on a fall and swings after a stop, while staying exact under the body's own pose.

const PROFILE: [number, number][] = [[0.44, 0.16], [0.39, 0.34], [0.32, 0.6], [0.27, 0.95], [0.27, 1.3], [0.25, 1.42], [0.17, 1.53], [0.21, 1.66], [0.22, 1.78], [0.18, 1.9], [0.08, 1.98]];
const OPENING = 1.0; // radians of the front opening below the waist, centred on +z
const OPENING_CHEST = 0.4; // ...and round the chest and shoulders
const FACE = 1.9; // the hood's opening round the face, wider than the cloak's front
const PANELS = 9, U = 4; // cells across a panel
const ROWS = 19;
const PIN_Y = 1.36; // rest height from which the cloak is pinned to the shoulders and hood
const HIP_REST = 0.82;
const ITER = 10;
// The game's gravity is a stylised 36 m/s² rising and 58 falling. Cloth under real gravity would float up
// against a body falling that fast, so it uses a weight between the two: it hangs while the body rises and
// lifts a little in a fall.
const GRAVITY = 44, GRAVITY_FALL = 54, FALL_LIFT = 0.4;
// Share of the body's own motion the cloth resists by inertia. Heavy wool lined against the body is dragged
// along by it more than a free sheet would be; this keeps a wall jump from throwing the skirt into folds.
const INERTIA = 0.65;
const K_REL = 0.955; // damping of motion relative to the body (settles a swing within about a second)
const K_AIR = 0.985, K_AIR_Y = 0.998;
// Air flowing past the moving body pushes the free cloth against the motion, more the further down the cloak (per
// tick, as a share of the body's own displacement): it streams back on a run, sags behind a rise and lifts in a fall.
const FLOW = 0.35; // air drag on world motion: how far the cloak trails a run, how much it lifts in a fall

export interface Capsule { ax: number; ay: number; az: number; bx: number; by: number; bz: number; r: number; /** Head, neck or upper arm: the only ones the pinned hood and collar are pushed out of (the torso's would flare the collar off the shoulders). */ head?: boolean }
/** Body pose the cloak hangs from, in the figure's local frame. */
export interface ClothBody { hipX: number; hipY: number; lean: number; head: number; colliders: Capsule[]; /** Scales the drape memory (raised in the air so the skirt does not bunch up). */ shapeK: number; /** Hip-to-shoulder length over the drape's own (a longer torso lifts the shoulders and hood). */ torsoK?: number }
/** World placement of the local frame: origin, and facing (+1 or -1). The local frame is turned by `turn` about y. */
export interface ClothFrame { ox: number; oy: number; facing: number; turn: number }

/** Capsules laid out for pushOutOfCapsules, once per step: per capsule A, B - A, 1 / |B - A|², r (8 numbers). */
function packCapsules(colliders: Capsule[], out: Float64Array): Float64Array {
  if (out.length < colliders.length * 8) out = new Float64Array(colliders.length * 8);
  colliders.forEach((c, k) => {
    const abx = c.bx - c.ax, aby = c.by - c.ay, abz = c.bz - c.az, l2 = abx * abx + aby * aby + abz * abz;
    out.set([c.ax, c.ay, c.az, abx, aby, abz, l2 > 1e-12 ? 1 / l2 : 0, c.r], k * 8);
  });
  return out;
}

/** Pushes a point out of the capsules it is inside, onto their surface. The pushes from every capsule are summed and applied
 *  together (up to six rounds), so in the crease between two (an arm hanging against the torso) the opposing parts cancel
 *  and the point leaves outward instead of bouncing from one into the other. */
function pushOutOfCapsules(X: Float32Array, o: number, C: Float64Array, n: number): void {
  for (let pass = 0; pass < 6; pass++) {
    let sx = 0, sy = 0, sz = 0, hit = false;
    const x = X[o], y = X[o + 1], z = X[o + 2];
    for (let c = 0; c < n * 8; c += 8) {
      const px = x - C[c], py = y - C[c + 1], pz = z - C[c + 2], r = C[c + 7];
      let t = (px * C[c + 3] + py * C[c + 4] + pz * C[c + 5]) * C[c + 6];
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = px - C[c + 3] * t, qy = py - C[c + 4] * t, qz = pz - C[c + 5] * t, d2 = qx * qx + qy * qy + qz * qz;
      if (d2 >= r * r) continue;
      const d = Math.sqrt(d2);
      if (d > 1e-6) { const k = r / d - 1; sx += qx * k; sy += qy * k; sz += qz * k; } else sy += r;
      hit = true;
    }
    if (!hit) return;
    X[o] = x + sx; X[o + 1] = y + sy; X[o + 2] = z + sz;
  }
}

export class Cloth {
  private caps: Float64Array = new Float64Array(0);
  private headCaps: Float64Array = new Float64Array(0);
  readonly n: number;
  readonly geometry = new THREE.BufferGeometry();
  private readonly x: Float32Array; private readonly p: Float32Array; // current and previous, xyz interleaved
  private readonly rest: Float32Array;
  private readonly pinned: Uint8Array;
  private readonly shape: Float32Array; // per-particle pull back towards the rest drape, per tick
  private readonly hang: Float32Array; // 0 at the pins, 1 at the hem: how freely the air moves it
  private readonly mirror: Int32Array; // particle at the mirrored angle, for turning around
  private readonly ca: Int32Array; private readonly cb: Int32Array; private readonly cl: Float32Array; private readonly ck: Float32Array;
  /** Tick snapshots for render interpolation. */
  private readonly snapPrev: Float32Array; private readonly snapCur: Float32Array;
  private readonly pos: THREE.BufferAttribute;
  private dPrev = new THREE.Vector3();
  private lastOx = 0; private lastOy = 0;

  constructor(rng: () => number) {
    const prof = new THREE.SplineCurve(PROFILE.map(([r, y]) => new THREE.Vector2(r, y))).getSpacedPoints(ROWS - 1);
    const cols = U + 1, perPanel = cols * ROWS;
    this.n = PANELS * perPanel;
    const rest = new Float32Array(this.n * 3);
    const id = (k: number, r: number, c: number) => k * perPanel + r * cols + c;
    for (let k = 0; k < PANELS; k++) {
      const hemLift = rng() * 0.12, phase = rng() * 6.28;
      for (let r = 0; r < ROWS; r++) {
        const { x: r0, y: y0 } = prof[r];
        const low = Math.max(0, 1 - y0 / 1.3);
        const gap = 0.1 * Math.pow(low, 1.4) - 0.01 * (1 - low);
        // Wrapped close round the chest and shoulders, open wider below the waist and round the face.
        const open = OPENING_CHEST + (OPENING - OPENING_CHEST) * (1 - THREE.MathUtils.smoothstep(y0, 0.8, 1.05)) + (FACE - OPENING_CHEST) * THREE.MathUtils.smoothstep(y0, 1.5, 1.66), sp = (Math.PI * 2 - open) / PANELS;
        const a0 = open / 2 + k * sp + gap / 2, a1 = open / 2 + (k + 1) * sp - gap / 2;
        for (let c = 0; c < cols; c++) {
          const t = c / U, phi = a0 + (a1 - a0) * t;
          const bow = 1 + 0.06 * Math.sin(Math.PI * t) * low;
          const y = (r === 0 ? y0 + hemLift + 0.04 * Math.sin(t * 7 + phase) : y0 + hemLift * Math.max(0, 1 - y0 / 0.4)) + 0.03;
          const i = id(k, r, c) * 3;
          rest[i] = Math.sin(phi) * r0 * bow; rest[i + 1] = y; rest[i + 2] = Math.cos(phi) * r0 * bow;
        }
      }
    }
    this.rest = rest;
    this.x = Float32Array.from(rest); this.p = Float32Array.from(rest);
    this.snapPrev = Float32Array.from(rest); this.snapCur = Float32Array.from(rest);
    this.pinned = new Uint8Array(this.n); this.shape = new Float32Array(this.n); this.hang = new Float32Array(this.n); this.mirror = new Int32Array(this.n);
    for (let k = 0; k < PANELS; k++) for (let r = 0; r < ROWS; r++) for (let c = 0; c < cols; c++) {
      const i = id(k, r, c), y = rest[i * 3 + 1];
      this.pinned[i] = y >= PIN_Y ? 1 : 0;
      // A weak memory of the drape: firm near the shoulders, nearly free at the hem.
      this.shape[i] = 0.01 + 0.05 * THREE.MathUtils.smoothstep(y, 0.3, PIN_Y);
      this.hang[i] = THREE.MathUtils.clamp(1 - y / PIN_Y, 0, 1);
      this.mirror[i] = id(PANELS - 1 - k, r, U - c);
    }

    const a: number[] = [], b: number[] = [], kk: number[] = [];
    const link = (i: number, j: number, k: number) => { if (!(this.pinned[i] && this.pinned[j])) { a.push(i); b.push(j); kk.push(k); } };
    for (let k = 0; k < PANELS; k++) for (let r = 0; r < ROWS; r++) for (let c = 0; c < cols; c++) {
      const i = id(k, r, c);
      if (c < U) link(i, id(k, r, c + 1), 1);
      if (r < ROWS - 1) link(i, id(k, r + 1, c), 1);
      if (c < U && r < ROWS - 1) { link(i, id(k, r + 1, c + 1), 0.7); link(id(k, r, c + 1), id(k, r + 1, c), 0.7); }
      if (r < ROWS - 2) link(i, id(k, r + 2, c), 0.8); // bending: heavy cloth folds softly, never creases
      if (c < U - 1) link(i, id(k, r, c + 2), 0.35);
    }
    // Seams between panels: stitched firmly above the waist, softly below, with a little cross-bracing.
    for (let k = 0; k < PANELS - 1; k++) for (let r = 0; r < ROWS; r++) {
      const i = id(k, r, U), j = id(k + 1, r, 0), y = rest[i * 3 + 1];
      link(i, j, y > 0.85 ? 1 : 0.5); // the slits below open a little as the cloth moves, never into separate flaps
      if (r < ROWS - 1 && y < 0.85) link(id(k, r, U - 1), id(k + 1, r + 1, 1), 0.3);
    }
    this.ca = Int32Array.from(a); this.cb = Int32Array.from(b); this.ck = Float32Array.from(kk);
    this.cl = new Float32Array(a.length);
    for (let c = 0; c < a.length; c++) {
      const i = a[c] * 3, j = b[c] * 3;
      this.cl[c] = Math.hypot(rest[i] - rest[j], rest[i + 1] - rest[j + 1], rest[i + 2] - rest[j + 2]);
    }

    const idx: number[] = [];
    for (let k = 0; k < PANELS; k++) for (let r = 0; r < ROWS - 1; r++) for (let c = 0; c < U; c++) {
      const v00 = id(k, r, c), v01 = id(k, r, c + 1), v11 = id(k, r + 1, c + 1), v10 = id(k, r + 1, c);
      idx.push(v00, v01, v10, v01, v11, v10);
    }
    this.pos = new THREE.BufferAttribute(Float32Array.from(rest), 3);
    this.pos.setUsage(THREE.DynamicDrawUsage);
    this.geometry.setAttribute('position', this.pos);
    this.geometry.setIndex(idx);
    this.geometry.computeVertexNormals();
  }

  /** Rest drape posed on the body: rotated by the lean about the hip (hood also by the head), moved with the hip. */
  private target(i: number, body: ClothBody, out: THREE.Vector3): THREE.Vector3 {
    const rx = this.rest[i * 3], ry0 = this.rest[i * 3 + 1] - HIP_REST, ry = ry0 > 0 ? ry0 * (body.torsoK ?? 1) : ry0, rz = this.rest[i * 3 + 2];
    const a = body.lean + (ry0 > 0.62 ? body.head * 0.6 : 0);
    const c = Math.cos(a), s = Math.sin(a);
    return out.set(body.hipX + rx * c + ry * s, HIP_REST + (body.hipY - HIP_REST) + -rx * s + ry * c, rz);
  }

  /** Places the cloak at rest on the body. */
  reset(body: ClothBody, frame: ClothFrame): void {
    const v = new THREE.Vector3();
    for (let i = 0; i < this.n; i++) {
      this.target(i, body, v);
      this.x[i * 3] = this.p[i * 3] = v.x; this.x[i * 3 + 1] = this.p[i * 3 + 1] = v.y; this.x[i * 3 + 2] = this.p[i * 3 + 2] = v.z;
      if (this.pinned[i]) { const hs = body.colliders.filter((c) => c.head); pushOutOfCapsules(this.x, i * 3, this.headCaps = packCapsules(hs, this.headCaps), hs.length); } this.p[i * 3] = this.x[i * 3]; this.p[i * 3 + 1] = this.x[i * 3 + 1]; this.p[i * 3 + 2] = this.x[i * 3 + 2];
    }
    this.dPrev.set(0, 0, 0); this.lastOx = frame.ox; this.lastOy = frame.oy;
    this.snapCur.set(this.x); this.snapPrev.set(this.x);
  }

  /** Mirrors the cloth across the figure's plane when the figure turns around, so it keeps its world shape. */
  flip(): void {
    for (const arr of [this.x, this.p, this.snapPrev, this.snapCur]) {
      const tmp = Float32Array.from(arr);
      for (let i = 0; i < this.n; i++) {
        const j = this.mirror[i] * 3;
        arr[i * 3] = -tmp[j]; arr[i * 3 + 1] = tmp[j + 1]; arr[i * 3 + 2] = tmp[j + 2];
      }
    }
    this.dPrev.x = -this.dPrev.x;
  }

  /** World-space wind acceleration along x (m/s²); 0: still air. */
  wind = 0;
  private windPhase = 0;
  step(dt: number, body: ClothBody, frame: ClothFrame, ground: Ground, boxes: Box[]): void {
    this.snapPrev.set(this.snapCur);
    const f = frame.facing, cT = Math.cos(frame.turn), sT = Math.sin(frame.turn);
    // Root displacement this tick, in the local frame (world x maps to local x and z through the turn).
    const dx = frame.ox - this.lastOx, dy = frame.oy - this.lastOy;
    this.lastOx = frame.ox; this.lastOy = frame.oy;
    const dCur = new THREE.Vector3(f * dx * cT, dy, f * dx * sT).multiplyScalar(INERTIA);
    // In a fall the cloth weighs nearly what the body does and the air lifts it less, so it flutters up at the hem
    // instead of billowing over the head.
    const falling = dy < 0, g = (falling ? GRAVITY_FALL : GRAVITY) * dt * dt, flowY = falling ? FALL_LIFT : 1;
    const X = this.x, P = this.p, v = new THREE.Vector3();
    const heads = body.colliders.filter((c) => c.head), H = (this.headCaps = packCapsules(heads, this.headCaps)), nh = heads.length;
    for (let i = 0; i < this.n; i++) {
      const o = i * 3;
      if (this.pinned[i]) {
        this.target(i, body, v);
        X[o] = v.x; X[o + 1] = v.y; X[o + 2] = v.z;
        // The hood and collar follow the bones, so a pitching head would carry them into the skin: push them out too.
        pushOutOfCapsules(X, o, H, nh);
        P[o] = X[o]; P[o + 1] = X[o + 1]; P[o + 2] = X[o + 2];
        continue;
      }
      // Verlet in a moving frame: relative motion damps (K_REL), world motion feels air drag (K_AIR).
      const vx = (X[o] - P[o]) * K_REL + this.dPrev.x * K_AIR - dCur.x;
      const vy = (X[o + 1] - P[o + 1]) * K_REL + this.dPrev.y * K_AIR_Y - dCur.y - g;
      const vz = (X[o + 2] - P[o + 2]) * K_REL + this.dPrev.z * K_AIR - dCur.z;
      P[o] = X[o]; P[o + 1] = X[o + 1]; P[o + 2] = X[o + 2];
      const h = this.hang[i] * FLOW / INERTIA; // dCur is the scaled displacement
      X[o] += vx - dCur.x * h; X[o + 1] += vy - dCur.y * h * flowY; X[o + 2] += vz - dCur.z * h;
      const k = Math.min(0.5, this.shape[i] * body.shapeK);
      if (k > 0) {
        this.target(i, body, v);
        X[o] += (v.x - X[o]) * k; X[o + 1] += (v.y - X[o + 1]) * k; X[o + 2] += (v.z - X[o + 2]) * k;
      }
    }
    this.dPrev.copy(dCur);
    // Wind (the storm peaks): a world-space push along x, fluttering along the cloth and in time, in the local frame.
    if (this.wind !== 0) {
      this.windPhase += dt;
      for (let i = 0; i < this.n; i++) {
        if (this.pinned[i]) continue;
        const o = i * 3, w = this.wind * dt * dt * (0.65 + 0.35 * Math.sin(this.windPhase * 6.3 + i * 0.41) * Math.sin(this.windPhase * 2.1 + i * 0.13));
        X[o] += f * cT * w; X[o + 2] += f * sT * w; X[o + 1] += Math.abs(w) * 0.25;
      }
    }

    const { ca, cb, cl, ck } = this;
    for (let it = 0; it < ITER; it++) {
      for (let c = 0; c < ca.length; c++) {
        const i = ca[c], j = cb[c], oi = i * 3, oj = j * 3;
        const ex = X[oj] - X[oi], ey = X[oj + 1] - X[oi + 1], ez = X[oj + 2] - X[oi + 2];
        const d = Math.sqrt(ex * ex + ey * ey + ez * ez) || 1e-6;
        const wi = this.pinned[i] ? 0 : 1, wj = this.pinned[j] ? 0 : 1, w = wi + wj;
        if (w === 0) continue;
        const corr = ((d - cl[c]) / d) * ck[c] / w;
        X[oi] += ex * corr * wi; X[oi + 1] += ey * corr * wi; X[oi + 2] += ez * corr * wi;
        X[oj] -= ex * corr * wj; X[oj + 1] -= ey * corr * wj; X[oj + 2] -= ez * corr * wj;
      }
      if (it % 2 === 1 || it === ITER - 1) this.collide(body, frame, ground, boxes, f, cT, sT);
    }
    this.snapCur.set(X);
  }

  private collide(body: ClothBody, frame: ClothFrame, ground: Ground, boxes: Box[], f: number, cT: number, sT: number): void {
    const X = this.x, P = this.p, C = (this.caps = packCapsules(body.colliders, this.caps)), nc = body.colliders.length;
    for (let i = 0; i < this.n; i++) {
      if (this.pinned[i]) continue;
      const o = i * 3;
      // Body: push out of each capsule.
      pushOutOfCapsules(X, o, C, nc);
      // Ground and level boxes, in world x/y.
      const wx = frame.ox + f * (X[o] * cT + X[o + 2] * sT);
      const gy = ground.height(wx) - frame.oy + 0.025;
      if (X[o + 1] < gy) {
        X[o + 1] = gy;
        P[o] += (X[o] - P[o]) * 0.6; P[o + 2] += (X[o + 2] - P[o + 2]) * 0.6; // friction
      }
      for (const b of boxes) {
        const px = wx - b.cx, py = X[o + 1] + frame.oy - b.cy;
        const ox = b.hx + 0.04 - Math.abs(px), oy = b.hy + 0.04 - Math.abs(py);
        if (ox > 0 && oy > 0) {
          if (ox < oy) X[o] += (Math.sign(px || 1) * ox) / (f * cT);
          else X[o + 1] += Math.sign(py || 1) * oy;
        }
      }
    }
  }

  /** Writes the interpolated cloth into the mesh, out of the given capsules (the body as drawn) when there are any. */
  render(alpha: number, colliders?: Capsule[]): void {
    const out = this.pos.array as Float32Array, a = this.snapPrev, b = this.snapCur;
    for (let i = 0; i < out.length; i++) out[i] = a[i] + (b[i] - a[i]) * alpha;
    // The body as drawn this frame (between ticks, feet filtered) can stand where the tick's did not: clear it again.
    if (colliders) { const C = (this.caps = packCapsules(colliders, this.caps)); for (let o = 0; o < out.length; o += 3) pushOutOfCapsules(out, o, C, colliders.length); }
    this.pos.needsUpdate = true;
    this.geometry.computeVertexNormals();
    this.geometry.computeBoundingSphere();
  }
}
