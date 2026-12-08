import * as THREE from 'three';
import { twoBone, type V2 } from './player';

// Procedural legged rig for creatures. The body pose (x, y, pitch, facing) is set by the owner each tick; the rig
// plants each foot on the ground and steps it, in alternating groups, once the body has carried it too far from
// its rest spot (gait driven by distance travelled, so planted feet never slide). Two-bone IK per leg.
// A layout is a list of limbs, so other creatures reuse this with different limbs; all legs of all creatures
// draw as one InstancedMesh of tapered segments (two per leg).

export interface LimbSpec {
  /** Hip anchor in the body frame (facing +x), metres. */
  ax: number; ay: number;
  /** Hip depth and foot depth (out of the play plane): legs splay sideways. */
  z: number; footZ: number;
  /** Upper and lower segment lengths, and their radii at the hip. */
  l1: number; l2: number; r: number;
  /** Foot rest position ahead of the anchor along the facing, metres. */
  rest: number;
  /** Step group: groups take turns, so the body is always supported. */
  group: number;
  /** Knee bend direction: +1 forward/up for legs reaching forward, -1 for legs reaching back. */
  bend: number;
}

interface Foot { x: number; y: number; sx: number; sy: number; t: number } // planted at (x, y); t < 0 planted, else swing 0..1

const Y = new THREE.Vector3(0, 1, 0);
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _d = new THREE.Vector3();
const lerp = THREE.MathUtils.lerp;

export class LimbRig {
  /** Body pose this tick and last tick (render interpolates). pitch: nose up for positive values, in the facing frame. */
  x = 0; y = 0; pitch = 0; face = 1;
  private px = 0; private py = 0; private pp = 0;
  private readonly feet: Foot[];
  private readonly prevFeet: Foot[];
  /** Leg thickness multiplier (death shrinks the legs away). */
  legScale = 1;
  private hip: V2 = { x: 0, y: 0 }; private knee: V2 = { x: 0, y: 0 }; private foot: V2 = { x: 0, y: 0 };

  constructor(readonly limbs: LimbSpec[], private readonly surface: (x: number, nearY: number) => number) {
    const f = () => ({ x: 0, y: 0, sx: 0, sy: 0, t: -1 });
    this.feet = limbs.map(f); this.prevFeet = limbs.map(f);
  }

  /** Hip anchor of limb i in world space for a body pose. */
  private anchor(i: number, x: number, y: number, pitch: number, face: number, out: V2): V2 {
    const l = this.limbs[i], a = pitch * (Math.sign(face) || 1), c = Math.cos(a), s = Math.sin(a);
    const lx = face * l.ax, ly = l.ay;
    out.x = x + lx * c - ly * s; out.y = y + lx * s + ly * c;
    return out;
  }

  /** Puts the body at a pose with every foot planted at rest. */
  place(x: number, y: number, face: number): void {
    this.x = this.px = x; this.y = this.py = y; this.pitch = this.pp = 0; this.face = face;
    this.limbs.forEach((l, i) => {
      const fx = x + face * (l.ax + l.rest);
      Object.assign(this.feet[i], { x: fx, y: this.surface(fx, y), t: -1 });
      Object.assign(this.prevFeet[i], this.feet[i]);
    });
  }

  /** Call before changing the body pose for a new tick. */
  begin(): void {
    this.px = this.x; this.py = this.y; this.pp = this.pitch;
    for (let i = 0; i < this.feet.length; i++) Object.assign(this.prevFeet[i], this.feet[i]);
  }

  /**
   * Steps the feet after the body pose is set. vx: body speed (feet lead into the motion); stepTime: seconds per
   * swing; lift: swing height; reach: how far a foot may lag its rest spot before it steps.
   */
  stepFeet(dt: number, vx: number, stepTime: number, lift: number, reach: number): void {
    const swinging = [0, 0, 0, 0];
    for (let i = 0; i < this.feet.length; i++) if (this.feet[i].t >= 0) swinging[this.limbs[i].group]++;
    for (let i = 0; i < this.feet.length; i++) {
      const l = this.limbs[i], f = this.feet[i];
      const tx = this.x + this.face * (l.ax + l.rest) + vx * stepTime * 0.9;
      if (f.t < 0) {
        const err = Math.abs(f.x - tx);
        const othersBusy = swinging.some((n, g) => g !== l.group && n > 0);
        if (err > reach && (!othersBusy || err > reach * 3)) { f.sx = f.x; f.sy = f.y; f.t = 0; swinging[l.group]++; }
        continue;
      }
      f.t = Math.min(1, f.t + dt / stepTime);
      const e = f.t * f.t * (3 - 2 * f.t);
      const ty = this.surface(tx, this.y);
      f.x = lerp(f.sx, tx, e);
      f.y = lerp(f.sy, ty, e) + lift * Math.sin(Math.PI * Math.pow(f.t, 0.8));
      if (f.t >= 1) { f.x = tx; f.y = ty; f.t = -1; }
    }
  }

  /** Drives a limb's end directly (arms reaching for a target, not planted feet). Call after begin(). */
  pin(i: number, x: number, y: number): void { const f = this.feet[i]; f.x = x; f.y = y; f.t = -1; }

  lerpX(alpha: number): number { return lerp(this.px, this.x, alpha); }
  lerpPitch(alpha: number): number { return lerp(this.pp, this.pitch, alpha); }

  /** Mean planted foot height under the body, for the owner's ride height. */
  groundUnder(): number {
    let s = 0, n = 0;
    for (const f of this.feet) if (f.t < 0) { s += f.y; n++; }
    return n ? s / n : this.surface(this.x, this.y);
  }

  /** Writes this rig's leg segments into an InstancedMesh from index `base` (2 per limb), interpolated by alpha. */
  writeInstances(mesh: THREE.InstancedMesh, base: number, alpha: number): void {
    const x = lerp(this.px, this.x, alpha), y = lerp(this.py, this.y, alpha), p = lerp(this.pp, this.pitch, alpha);
    for (let i = 0; i < this.limbs.length; i++) {
      const l = this.limbs[i], a = this.prevFeet[i], b = this.feet[i];
      this.anchor(i, x, y, p, this.face, this.hip);
      this.foot.x = lerp(a.x, b.x, alpha); this.foot.y = lerp(a.y, b.y, alpha);
      twoBone(this.hip, this.foot, l.l1, l.l2, this.knee, l.bend * (Math.sign(this.face) || 1));
      const kz = l.z + (l.footZ - l.z) * 0.6;
      this.segment(mesh, base + 2 * i, this.hip.x, this.hip.y, l.z, this.knee.x, this.knee.y, kz, l.r * this.legScale);
      this.segment(mesh, base + 2 * i + 1, this.knee.x, this.knee.y, kz, this.foot.x, this.foot.y - 0.03, l.footZ, l.r * 0.62 * this.legScale);
    }
  }

  private segment(mesh: THREE.InstancedMesh, i: number, ax: number, ay: number, az: number, bx: number, by: number, bz: number, r: number): void {
    _d.set(bx - ax, by - ay, bz - az);
    const len = _d.length() || 1e-4;
    _q.setFromUnitVectors(Y, _d.multiplyScalar(1 / len));
    _m.compose(_p.set(ax, ay, az), _q, _s.set(Math.max(r, 1e-4), len, Math.max(r, 1e-4)));
    mesh.setMatrixAt(i, _m);
  }
}

/** A tapered limb segment along +y from 0 to 1, radius 1 at the root narrowing to 0.55, ends slightly rounded. */
export function segmentGeometry(): THREE.BufferGeometry {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 4; i++) { const a = (i / 4) * Math.PI / 2; pts.push(new THREE.Vector2(Math.sin(a), -0.08 * Math.cos(a))); } // shallow: y is scaled by the segment length
  for (let i = 1; i <= 6; i++) { const t = i / 6; pts.push(new THREE.Vector2(1 - 0.45 * t + 0.08 * Math.sin(t * Math.PI), t)); }
  pts.push(new THREE.Vector2(0.4, 1.03), new THREE.Vector2(0, 1.05));
  return new THREE.LatheGeometry(pts, 8);
}
