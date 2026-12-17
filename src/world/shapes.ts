// Each area's own look for the blocks and side-path shelves it is climbed by, drawn around their collision boxes: forest
// trunks, stumps and root arches; city cars, balconies, fire escapes and awnings; cavern crystal columns and flowstone;
// peak cornices and spurs; the core's basalt columns and broken rings. The faces the player uses stay honest: tops and
// near sides exact, undersides at most 15 cm low at the front. Indexed geometry with position and normal only.
import * as THREE from 'three';
import { mulberry32 } from '../rng.ts';
import type { Biome, Box } from './levelgen.ts';

type Feet = (x: number, z: number) => number;
const FRONT = -0.6; // as level.ts: the blocks' near faces

const bare = (g: THREE.BufferGeometry): THREE.BufferGeometry => { g.deleteAttribute('uv'); if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i)); return g; };
const flat = (g: THREE.BufferGeometry): THREE.BufferGeometry => { const f = g.index ? g.toNonIndexed() : g; f.computeVertexNormals(); return bare(f); };
const bx = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): THREE.BufferGeometry => { const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0); g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); return bare(g); };
/** A straight bar from a to b. */
const bar = (ax: number, ay: number, az: number, bx_: number, by: number, bz: number, r0: number, r1 = r0, seg = 5): THREE.BufferGeometry => {
  const a = new THREE.Vector3(ax, ay, az), d = new THREE.Vector3(bx_, by, bz).sub(a), g = new THREE.CylinderGeometry(r1, r0, d.length(), seg);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize())); g.translate(a.x + d.x / 2, a.y + d.y / 2, a.z + d.z / 2); return bare(g);
};
/** A lying trunk from x0 to x1, its top at y: knotted bark, its ends cut. */
const log = (x0: number, x1: number, y: number, z: number, r: number, rnd: () => number): THREE.BufferGeometry => {
  const g = new THREE.CylinderGeometry(r * 0.92, r, x1 - x0, 11, 8), p = g.attributes.position, ph = rnd() * 6;
  for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)), k = 0.95 + 0.05 * Math.sin(a * 5 + p.getY(i) * 3 + ph); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
  g.rotateZ(Math.PI / 2); g.translate((x0 + x1) / 2, y - r, z); g.computeVertexNormals(); return bare(g);
};
/** A standing column with n sides, its flat top at y1. */
const column = (x: number, z: number, r: number, y0: number, y1: number, n: number, ry: number, lean = 0): THREE.BufferGeometry => { const g = new THREE.CylinderGeometry(r, r * 1.04, y1 - y0, n); g.rotateY(ry); if (lean) { g.translate(0, (y0 - y1) / 2, 0); g.rotateZ(lean); g.translate(x, y1, z); } else g.translate(x, (y0 + y1) / 2, z); return flat(g); };
/** A limb bending from a to b, its middle pushed out by (mx, my). */
const limb = (a: [number, number, number], b: [number, number, number], mx: number, my: number, r0: number, r1: number): THREE.BufferGeometry => {
  const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), M = A.clone().add(B).multiplyScalar(0.5); M.x += mx; M.y += my;
  const g = new THREE.TubeGeometry(new THREE.QuadraticBezierCurve3(A, M, B), 12, 1, 7), p = g.attributes.position, c = new THREE.Vector3(), curve = new THREE.QuadraticBezierCurve3(A, M, B);
  for (let i = 0; i < p.count; i++) { const t = Math.floor(i / 8) / 12; curve.getPointAt(Math.min(1, t), c); const r = r0 + (r1 - r0) * t; p.setXYZ(i, c.x + (p.getX(i) - c.x) * r, c.y + (p.getY(i) - c.y) * r, c.z + (p.getZ(i) - c.z) * r); }
  g.computeVertexNormals(); return bare(g);
};
/** A mass shaped to the box's top and near sides, a rounded square in plan, spreading towards its foot. */
const stump = (b: Box, y0: number, flare: number, rnd: () => number): THREE.BufferGeometry => {
  const y1 = b.cy + b.hy, H = y1 - y0, rows = Math.max(4, Math.min(16, Math.ceil(H / 0.4))), g = new THREE.CylinderGeometry(1, 1, H, 28, rows), p = g.attributes.position, hz = 1.3, ph = rnd() * 6;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i)), q = Math.hypot(p.getX(i), p.getZ(i)), d = H / 2 - p.getY(i), c = Math.cos(a), s = Math.sin(a), sq = (v: number) => Math.sign(v) * Math.abs(v) ** 0.45;
    const k = q * (1 + flare * Math.min(1, d / H) ** 3 * (0.6 + 0.4 * Math.sin(a * 5 + ph)) - (d > 0.1 && q > 0.5 ? 0.035 * (1 + Math.sin(a * 17 + ph)) : 0));
    p.setXYZ(i, b.cx + sq(c) * b.hx * k, y1 - d, FRONT - hz + sq(s) * hz * k);
  }
  g.computeVertexNormals(); return bare(g);
};
/** An arc of a ring standing in the play plane's background, its crown's top at (x, y). */
const ring = (x: number, y: number, z: number, R: number, half: number, w: number, d: number): THREE.BufferGeometry => {
  const g = new THREE.TorusGeometry(R, 1, 4, 22, half * 2); const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getY(i), p.getX(i)), q = Math.hypot(p.getX(i), p.getY(i)) - R, rr = R + Math.sign(q || 1) * (Math.abs(q) > 0.3 ? w : 0); p.setXYZ(i, Math.cos(a) * rr, Math.sin(a) * rr, Math.sign(p.getZ(i)) * (Math.abs(p.getZ(i)) > 0.3 ? d : 0)); }
  g.rotateZ(Math.PI / 2 - half); g.translate(x, y - R - w, z); return flat(g);
};

/** A rock face cut to an outline in the play plane, z0 to z1 deep, its back drawn in a little. */
const face = (pts: [number, number][], z0: number, z1: number, hole?: [number, number][]): THREE.BufferGeometry => {
  const v = (q: [number, number][]) => q.map(([x, y]) => new THREE.Vector2(x, y)), s = new THREE.Shape(v(pts)); if (hole) s.holes.push(new THREE.Path(v(hole)));
  const g = new THREE.ExtrudeGeometry(s, { depth: z1 - z0, bevelEnabled: false, steps: 1 }); g.translate(0, 0, z0); return flat(g);
};

/** Snow banked along the back of a walkable top, so the top reads from the side. */
const bank = (x0: number, x1: number, y: number): THREE.BufferGeometry => { const g = bx(x0, x1, y - 0.1, y + 0.34, -2.35, -1.25), p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > y && p.getZ(i) > -2) p.setY(i, y - 0.02); return flat(g); };

/** The area's shape for a block or a shelf, or null where its rock (or building) does: big masses, walls, roofs. */
export function shapeOf(b: Box, biome: Biome, feet: Feet, seed: number): THREE.BufferGeometry[] | null {
  if (b.kind !== 'step' && b.kind !== 'perch') return null;
  const r = mulberry32(seed ^ 0x5a17), x0 = b.cx - b.hx, x1 = b.cx + b.hx, y1 = b.cy + b.hy, y0 = b.cy - b.hy, w = x1 - x0, out: THREE.BufferGeometry[] = [];
  if (b.kind === 'step' && w > 6) return null;
  const ground = Math.min(feet(x0 + 0.1, -1.6), feet(x1 - 0.1, -1.6)), high = y1 - ground, over = high > 6; // over: a pillar out of a pit
  const base = Math.max(y0, ground - 0.4);
  if (b.kind === 'step') switch (biome) {
    case 'forest': {
      const pick = r();
      if (!over && pick < 0.45) { // trunks stacked where they fell
        const R = 0.36; for (let y = y1, k = 0; y > base + 0.1; y -= R * 1.8, k++) for (let z = FRONT - R; z > -3; z -= R * 1.95) out.push(log(x0 + (k ? -0.04 - 0.3 * r() : 0), x1 + (k ? 0.04 + 0.3 * r() : 0), y - (z < -1.4 ? 0.06 * r() : 0), z, R, r));
        out.push(bar(x0 + 0.3, y1 - 0.3, -2.4, x0 - 0.5, y1 + 0.8, -2.9, 0.12, 0.03));
        return out;
      }
      if (over || pick < 0.8) { // a giant's stump, its roots spread
        out.push(stump(b, over ? Math.max(y0, y1 - 12) : base, over ? 0.25 : 0.12, r));
        if (!over) for (let i = 0; i < 4; i++) { const s = i % 2 ? 1 : -1, x = s > 0 ? x1 - 0.2 : x0 + 0.2, z = -1.4 - i * 0.45, e = x + s * (0.9 + r()); out.push(limb([x, ground + Math.min(0.9, high * 0.6), z], [e, feet(e, z) - 0.1, z - 0.3 * r()], s * 0.25, 0.1, 0.26, 0.06)); }
        for (let i = 0; i < 5; i++) { const x = x0 + 0.2 + (w - 0.4) * r(); out.push(bar(x, y1 - 0.2, -2.6, x + 0.2 * (r() - 0.5), y1 + 0.3 + 0.9 * r(), -2.75, 0.17, 0.02, 4)); } // splinters, at the back
        return out;
      }
      return null; // boulders
    }
    case 'city': {
      if (over || high > 1.7 || w < 1.6) return null; // a building's end
      if (w < 2.1) { out.push(bx(x0, x1, base, y1, -2.5, 0.35), bx(x0 - 0.06, x1 + 0.06, y1 - 0.16, y1 - 0.05, -2.55, 0.4)); for (let x = x0 + 0.25; x < x1 - 0.1; x += 0.34) out.push(bx(x - 0.04, x + 0.04, base + 0.15, y1 - 0.24, 0.35, 0.41)); return out; } // a skip, ribbed
      // A van or a bus by its length: body, cabin glass set in, wheels, a bumper each end.
      const sill = ground + Math.min(0.38, high * 0.3);
      out.push(bx(x0, x1, sill, y1 - high * 0.42, -1.9, 0.42), bx(x0, x1, y1 - 0.14, y1, -1.85, 0.36), bx(x0 + 0.06, x1 - 0.06, y1 - high * 0.42, y1 - 0.14, -1.75, 0.26));
      for (let x = x0; x <= x1 - 0.08; x += (w - 0.1) / Math.max(2, Math.round(w / 0.9))) out.push(bx(x, x + 0.1, y1 - high * 0.42, y1 - 0.14, -1.85, 0.36));
      for (const x of [x0 + 0.48, x1 - 0.48]) for (const z of [0.3, -1.75]) { const g = new THREE.CylinderGeometry(0.34, 0.34, 0.26, 14); g.rotateX(Math.PI / 2); g.translate(x, ground + 0.3, z); out.push(bare(g)); }
      for (const [a, c] of [[x0 - 0.1, x0 + 0.05], [x1 - 0.05, x1 + 0.1]]) out.push(bx(a, c, sill + 0.02, sill + 0.2, -1.8, 0.36));
      return out;
    }
    case 'caverns': { // crystal columns, cut level where they are walked, taller behind
      const n = Math.max(2, Math.round(w / 0.72)), R = w / n / 2 / 0.93;
      for (let row = 0; row < 4; row++) for (let i = 0; i < n + (row % 2 ? -1 : 0); i++) {
        const x = x0 + (i + 0.5 + (row % 2 ? 0.5 : 0)) * (w / n), z = FRONT - R - row * R * 1.75, top = y1 + (row < 2 ? (row ? -0.02 : 0) : (0.1 + 0.25 * r()) * (row - 1));
        out.push(column(x, z, R * (row ? 1.05 : 1), over ? Math.max(y0, y1 - 12) : base, top, 6, Math.PI / 6 + (row > 1 ? r() : 0)));
      }
      for (const s of [-1, 1]) { const x = (s > 0 ? x1 : x0) + s * 0.15; if (!over) out.push(column(x, -2.2, 0.2, feet(x, -2.2) - 0.3, ground + high * (0.5 + 0.5 * r()), 6, r(), -s * 0.22)); }
      return out;
    }
    case 'peaks': { // its slate boulder (null), a stack of shale plates, or a split block with a horn behind it
      const pick = Math.floor(b.cx / 5) % 3; if (over || pick === 0) return null;
      if (pick === 1) for (let y = y1, i = 0; y > base; i++) { const t = 0.24 + 0.2 * r(), a = i ? 0.22 * r() : 0, c = i ? 0.22 * r() : 0; out.push(face([[x0 + a, y], [x1 - c, y], [x1 - c - 0.1, Math.max(base, y - t)], [x0 + a + 0.12, Math.max(base, y - t)]], -2.9 + 0.4 * r(), FRONT - (i ? 0.15 * r() : 0))); y -= t; }
      else {
        const m = x0 + w * (0.35 + 0.3 * r()), s = r() < 0.5 ? -1 : 1, hx = b.cx + s * b.hx * 0.5, top = y1 + 0.9 + 0.8 * r();
        out.push(face([[x0, y1], [m - 0.04, y1], [m + 0.05, base], [x0 - 0.12, base]], -2.2, FRONT), face([[m + 0.04, y1], [x1, y1], [x1 + 0.15, base], [m + 0.13, base]], -2.4, FRONT - 0.05), bx(x0 + 0.05, x1 - 0.05, y1 - 0.3, y1 - 0.01, -2.2, FRONT - 0.1));
        out.push(face([[hx - 0.9, base], [hx - 0.45, y1 + 0.2], [hx + s * 0.5, top], [hx + 0.6, y1 - 0.1], [hx + 1, base]], -3.4, -2.3));
      }
      out.push(bank(x0 + 0.08, x1 - 0.08, y1));
      return out;
    }
    case 'core': { // basalt: wide columns, broken off at every height but the one walked
      const n = Math.max(1, Math.round(w / 1.05)), R = w / n / 2 / 0.93;
      for (let row = 0; row < 3; row++) for (let i = 0; i < n + (row === 1 ? 1 : 0); i++) {
        const x = x0 + (i + (row === 1 ? 0 : 0.5)) * (w / n), z = FRONT - R * 0.9 - row * R * 1.6, top = row ? y1 + (row === 1 ? -0.5 - 0.9 * r() : 0.15 + 0.4 * r()) : y1;
        if (row === 1 && (i === 0 || i === n)) { out.push(column(x, z, R * 0.8, over ? Math.max(y0, y1 - 12) : base, top, 6, Math.PI / 6)); continue; }
        out.push(column(x, z, R, over ? Math.max(y0, y1 - 12) : base, row === 1 ? y1 : top, 6, Math.PI / 6));
      }
      return out;
    }
  }
  // Shelves.
  switch (biome) {
    case 'forest': { // a fallen trunk caught in a root arch
      out.push(log(x0, x1, y1, FRONT - 0.25, 0.25, r), log(x0 + 0.1, x1 - 0.15, y1 - 0.02, FRONT - 0.78, 0.3, r), log(x0 - 0.5 * r(), x1 + 0.6 * r(), y1 + 0.02, FRONT - 1.4, 0.36, r));
      const z = -2.2, up = y1 - 0.45;
      for (const s of [-1, 1]) { const x = s < 0 ? x0 + 0.1 : x1 - 0.1, e = x + s * (0.7 + 0.8 * r()), g = feet(e, z - 0.5); out.push(limb([e, Math.max(g, y1 - 9) - 0.3, z - 0.5], [b.cx - s * 0.2, up, z], s * (0.9 + 0.5 * r()), Math.min(2, (up - g) * 0.35), 0.34, 0.2)); }
      for (let i = 0; i < 3; i++) { const x = x0 + 0.3 + (w - 0.6) * r(); out.push(bar(x, y1 - 0.2, -2, x + 0.6 * (r() - 0.5), y1 + 0.5 + 0.7 * r(), -2.5, 0.08, 0.015, 4)); } // broken branches
      return out;
    }
    case 'city': {
      // The wall it hangs from, a slice of a house end, and one of: a balcony, a fire escape, an awning over a shop.
      const z = -2.1, pick = Math.floor(r() * 3), top = y1 + 2.5 + r();
      out.push(bx(x0 - 0.35, x1 + 0.35, Math.max(ground, y1 - 14) - 0.5, top, z - 1.3, z), bx(x0 - 0.45, x1 + 0.45, top - 0.2, top + 0.05, z - 1.4, z + 0.12), bx(b.cx - 0.5, b.cx + 0.5, y1, y1 + 2, z, z + 0.06));
      const rail = (x: number) => { out.push(bar(x, y1, z, x, y1 + 0.95, z, 0.025), bar(x, y1 + 0.95, z, x, y1 + 0.95, -0.9, 0.022), bar(x, y1 + 0.5, z, x, y1 + 0.5, -0.9, 0.016)); };
      if (pick === 0) { // balcony
        out.push(bx(x0, x1, y0 + 0.08, y1, z, 0.3)); for (const x of [x0 + 0.25, x1 - 0.25]) out.push(bar(x, y0 + 0.1, -0.7, x, y0 - 0.75, z, 0.07, 0.1, 4)); // corbels
        for (let x = x0 + 0.1; x < x1; x += 0.22) out.push(bar(x, y1, z + 0.12, x, y1 + 0.9, z + 0.12, 0.016, 0.016, 4)); out.push(bar(x0, y1 + 0.9, z + 0.12, x1, y1 + 0.9, z + 0.12, 0.03));
      } else if (pick === 1) { // fire escape: a grating, its ladder down, rails at its ends
        for (let q = z; q < 0.25; q += 0.24) out.push(bx(x0, x1, y1 - 0.07, y1, q, q + 0.12));
        for (const x of [x0 + 0.05, b.cx, x1 - 0.05]) out.push(bx(x - 0.04, x + 0.04, y1 - 0.2, y1 - 0.06, z, 0.3)); rail(x0 + 0.05); rail(x1 - 0.05);
        const s = r() < 0.5 ? -1 : 1, lx = b.cx + s * (b.hx - 0.3), drop = Math.min(3.2, y1 - ground); for (const o of [0, 0.42]) out.push(bar(lx - s * o, y1, z + 0.18, lx - s * (o + drop * 0.3), y1 - drop, z + 0.18, 0.03)); for (let q = 0.3; q < drop; q += 0.32) out.push(bar(lx - s * q * 0.3, y1 - q, z + 0.18, lx - s * (0.42 + q * 0.3), y1 - q, z + 0.18, 0.02));
      } else { // awning: a ribbed hood sloping back up to the wall, its front bar the edge
        const g = new THREE.BoxGeometry(w, 0.07, 2.3, Math.max(4, Math.round(w / 0.25)), 1, 1), p = g.attributes.position; for (let i = 0; i < p.count; i++) { const back = p.getZ(i) < 0 ? 1 : 0; p.setY(i, p.getY(i) + back * 0.75); } g.translate(b.cx, y1 - 0.06, -1.05); out.push(flat(g));
        out.push(bx(x0, x1, y0 + 0.02, y1, 0.02, 0.12)); for (const x of [x0 + 0.06, x1 - 0.06]) out.push(bar(x, y1 - 0.15, 0.05, x, y0 - 0.5, z, 0.035)); for (let x = x0; x < x1 - 0.1; x += 0.3) out.push(bx(x + 0.02, x + 0.26, y0 - 0.1, y0 + 0.05, 0.04, 0.09)); // scalloped hem
      }
      return out;
    }
    case 'caverns': { // a flowstone shelf: a lip, the drip frozen under it, grown from its column
      const g = new THREE.CylinderGeometry(1, 0.22, 1, 22, 7), p = g.attributes.position, deep = 1.15 + 0.6 * r(), ph = r() * 6;
      for (let i = 0; i < p.count; i++) { const a = Math.atan2(p.getZ(i), p.getX(i)), q = Math.min(1, Math.hypot(p.getX(i), p.getZ(i))), d = 0.5 - p.getY(i), sq = (v: number) => Math.sign(v) * Math.abs(v) ** 0.6, k = q * (d > 0 ? Math.max(0.2, (1 - d) ** 0.6) : 1) / (d > 0 && d < 1 ? 1 - 0.78 * d : d >= 1 ? 0.22 : 1) * (d > 0.05 ? 1 + 0.09 * Math.sin(a * 9 + ph) : 1);
        p.setXYZ(i, b.cx + sq(Math.cos(a)) * b.hx * Math.min(1, k) * (q > 0.01 ? 1 : 0), y1 - (d < 0.2 ? d * 1.75 : 0.35 + (d - 0.2) * deep), FRONT - 1 + sq(Math.sin(a)) * Math.min(1, k) * (q > 0.01 ? 1 : 0)); }
      g.computeVertexNormals(); out.push(bare(g));
      const gz = -2.4, gy = Math.max(feet(b.cx, gz), y1 - 12); out.push(limb([b.cx + (r() - 0.5), gy - 0.4, gz], [b.cx, y1 - 0.25, -1.9], 0.3 * (r() - 0.5), 0, 0.62, 0.42));
      for (let i = 0; i < 6; i++) { const x = x0 + 0.2 + (w - 0.4) * r(), z = -1.3 - 0.6 * r(); out.push(bar(x, y1 - 0.4, z, x, y1 - 0.8 - 0.8 * r(), z, 0.08, 0.008, 6)); }
      return out;
    }
    case 'peaks': { // a wind-cut cornice: a thin lip, the snow's weight curling under it back to a spur
      const pick = Math.floor(b.cx / 3.75) % 4, sd = r() < 0.5 ? -1 : 1, X = (t: number) => b.cx + sd * t, foot = (x: number) => Math.max(Math.min(feet(x, -2.2), y1 - 1.2), y1 - 12) - 0.3;
      const cw = (q: [number, number][]) => sd > 0 ? q : q.reverse();
      if (pick) out.push(face(cw([[X(-b.hx), y1], [X(b.hx), y1], [X(b.hx - 0.05), y1 - 0.45], [X(0.2 * b.hx), y1 - 0.6], [X(-b.hx + 0.1), y1 - 0.28]]), -2.2, FRONT), bank(x0 + 0.05, x1 - 0.05, y1)); // the ledge itself
      if (pick === 1) { // a ledge on a crag that stands on up behind it
        const g = foot(X(0)); out.push(face(cw([[X(-b.hx - 0.7), g], [X(-b.hx + 0.1), y1 - 0.4], [X(-0.3 * b.hx), y1 + 0.7], [X(0.3 * b.hx), y1 + 1.9 + r()], [X(0.8 * b.hx), y1 + 1.1], [X(b.hx + 0.35), y1 - 1], [X(b.hx + 1), g]]), -3.6, -2.15)); return out;
      }
      if (pick === 2) { // a horn leaning in from one side, the ledge its tip
        const a = X(b.hx + 1.3), g = foot(a); out.push(face(cw([[X(-0.5 * b.hx), y1 - 0.35], [X(b.hx), y1 - 0.05], [X(b.hx + 0.8), y1 - 1.1], [X(b.hx + 2.1), g], [X(b.hx + 0.5), g], [X(0.6 * b.hx), y1 - 1.5]]), -2.9, -1.3)); return out;
      }
      if (pick === 3 && y1 - ground > 2.2) { // a stone arch, worn through
        const g = Math.max(foot(x0), foot(x1)), H = y1 - 0.3 - g, o = 0.5; const hole: [number, number][] = [[-0.5, 0.02], [-0.62, 0.45], [-0.3, 0.7], [0.15, 0.76], [0.55, 0.5], [0.6, 0.02]].map(([x, y]) => [b.cx + x * b.hx * 1.15, g + y * H]);
        out.push(face([[x0 - o, g], [x0 - 0.15, y1 - 0.9], [x0 + 0.2, y1 - 0.1], [x1 - 0.1, y1 - 0.1], [x1 + 0.2, y1 - 1.1], [x1 + o, g]], -2.8, -1.2, hole)); return out;
      }
      out.length = 0;
      const prof: [number, number][] = [[FRONT, 0], [FRONT + 0.06, -0.14], [FRONT - 0.12, -0.36], [-1.2, -0.5], [-1.8, -0.8], [-2.4, -1.3], [-3.2, -1.7], [-3.4, 0.45], [-2.4, 0.16], [-1.6, 0]];
      const s = new THREE.Shape(prof.map(([z, y]) => new THREE.Vector2(-z, y))), g = new THREE.ExtrudeGeometry(s, { depth: w, bevelEnabled: false, steps: 8 }), p = g.attributes.position, ph = r() * 6;
      g.rotateY(Math.PI / 2); for (let i = 0; i < p.count; i++) { const x = p.getX(i), y = p.getY(i), z = p.getZ(i), dip = Math.max(0, Math.min(1, (FRONT - 0.3 - z) / 1.4)); const side = Math.sign(ph - 3), k = 1 - 0.62 * Math.min(1, Math.max(0, -y - 0.2) / 1.5); p.setXYZ(i, b.cx + (x - b.hx) * k + side * b.hx * (1 - k) * 0.5, y1 + y * (y < -0.2 ? 1 + 0.3 * dip * Math.sin(x * 2.3 + ph) : 1), z); } // it narrows as it goes under, to one side
      out.push(flat(g));
      const lean = (r() - 0.5) * 1.4, gz = -2.9, gy = Math.max(Math.min(feet(b.cx + lean, gz), y1 - 1), y1 - 12); // the spur that carries it
      { const c = new THREE.CylinderGeometry(b.hx * 0.55, b.hx * 0.95, y1 - 1 - gy + 0.6, 7, 4), q = c.attributes.position; for (let i = 0; i < q.count; i++) { const t = 0.5 - q.getY(i) / (y1 - 0.4 - gy), j = 1 + 0.16 * Math.sin(i * 2.4 + ph); q.setXYZ(i, q.getX(i) * j + b.cx + lean * t, q.getY(i) + (y1 - 1 + gy - 0.6) / 2 + 0.3, q.getZ(i) * 0.7 * j + gz); } out.push(flat(c)); }
      return out;
    }
    case 'core': { // a piece of a broken ring, hanging where it stopped: its crown is the way
      const R = b.hx * (1.5 + 0.7 * r());
      out.push(bx(x0, x1, y0 + 0.05, y1, -2.1, FRONT), bx(x0 + 0.1, x1 - 0.1, y1 - 0.05, y1 + 0.12, -2.3, -2.05), ring(b.cx, y1 - 0.12, -1.5, R, 0.9 + 0.5 * r(), 0.22, 0.42), ring(b.cx, y1 - 0.62, -1.5, R * 0.82, 0.5 + 0.5 * r(), 0.07, 0.3));
      for (const s of [-1, 1]) out.push(bx(b.cx + s * b.hx * 0.6 - 0.08, b.cx + s * b.hx * 0.6 + 0.08, y0 - 0.35, y0 + 0.1, -1.9, -1.0)); // the tread's brackets on it
      return out;
    }
  }
}
