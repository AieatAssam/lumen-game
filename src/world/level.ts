import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, valueNoise2D } from '../rng.ts';
import { LevelData, LEVEL_CHUNKS, type Box } from './levelgen';
import { shapeOf } from './shapes.ts';
import type { Biome } from './levelgen.ts';
import type { Ground } from './terrain';
export type { Box };

/** The footing under a figure at (x, y): the terrain, or the highest generated block top (a bridge deck, a ledge) or
 * lift at x at or below y + 0.4. Read from the level itself, so it holds wherever the streamed colliders stand. */
export function footing(level: LevelData, x: number, y: number, lifts?: readonly { l: { cx: number; hx: number }; top: number }[]): number {
  let h = level.height(x);
  const i = LevelData.indexAt(x);
  for (let j = Math.max(0, i - 1); j <= Math.min(LEVEL_CHUNKS - 1, i + 1); j++) for (const b of level.chunk(j).boxes) {
    const top = b.cy + b.hy;
    if (Math.abs(x - b.cx) <= b.hx && top <= y + 0.4 && top > h) h = top;
  }
  if (lifts) for (const L of lifts) if (Math.abs(x - L.l.cx) <= L.l.hx && L.top <= y + 0.4 && L.top > h) h = L.top;
  return h;
}
/** Height feet stand on at x: the terrain, or the top of a loaded block whose top is at or below feetY + 0.4. */
export function surfaceAt(ground: Ground, x: number, feetY: number): number {
  let h = ground.height(x);
  for (const b of ground.boxes) {
    const top = b.cy + b.hy;
    if (Math.abs(x - b.cx) <= b.hx && top <= feetY + 0.4 && top > h) h = top;
  }
  if (ground.lifts) for (const L of ground.lifts) if (Math.abs(x - L.l.cx) <= L.l.hx && L.top <= feetY + 0.4 && L.top > h) h = L.top;
  return h;
}

// Level blocks are drawn as natural structure shaped around their collision boxes: rounded, noise-displaced rock
// (cracked strata or charred-trunk grooves), deeper parts free to bulge, with rubble and ash at their feet, roots under
// cave roofs and a leaning trunk under each overhang. The faces the player uses stay honest: a standing top within
// 5 cm, a grabbed side within 8-10 cm, an underside dipping at most 15 cm at the front. Everything behind the front
// edge may wander further; it is seen in perspective but cannot be touched. One merged geometry per chunk.

const FRONT = -0.6;
/** The blocks' front faces (z): the play plane's near side, nothing drawn in front of it may hide the hero. */
export const FRONT_Z = FRONT;
/** How far behind the front face a rock on a block's top must stay (the walkable edge and its lip read clean). */
export const TOP_CLEAR = 1.0;

/** Welds coincident vertices (position only) with a numeric key: several times faster than three's string-keyed
 * mergeVertices, which cost 5 ms on a large block and stalled streaming. Local positions within 1 mm and ±32 m. */
const weldMap = new Map<number, number>();
function weld(geo: THREE.BufferGeometry): THREE.BufferGeometry {
  const src = geo.attributes.position.array as Float32Array, n = src.length / 3;
  const idx = geo.index ? geo.index.array : undefined;
  const map = weldMap, remap = new Uint32Array(n), out = new Float32Array(n * 3);
  map.clear();
  let m = 0;
  for (let i = 0; i < n; i++) {
    const x = src[i * 3], y = src[i * 3 + 1], z = src[i * 3 + 2];
    const k = (Math.round(x * 1000) + 32768) * 4294967296 + (Math.round(y * 1000) + 32768) * 65536 + Math.round(z * 1000) + 32768;
    let j = map.get(k);
    if (j === undefined) { j = m++; map.set(k, j); out[j * 3] = x; out[j * 3 + 1] = y; out[j * 3 + 2] = z; }
    remap[i] = j;
  }
  map.clear();
  const ni = new Uint32Array(idx ? idx.length : n);
  for (let i = 0; i < ni.length; i++) ni[i] = remap[idx ? idx[i] : i];
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(out.slice(0, m * 3), 3));
  g.setIndex(new THREE.BufferAttribute(ni, 1));
  geo.dispose();
  return g;
}

function depthOf(b: Box): number { return b.kind === 'ceiling' ? 4.5 : b.kind === 'overhang' ? 4 : b.kind === 'end' ? 6 : 2.8; }

/** Rock mass for one box, in world space (position and normal only). */
function* blockGeometry(b: Box, seed: number, front = FRONT, depthOver?: number): Generator<void, THREE.BufferGeometry> {
  const depth = depthOver ?? depthOf(b), hz = depth / 2, roof = b.kind === 'ceiling' || b.kind === 'overhang';
  const seg = (len: number) => Math.max(3, Math.min(40, Math.ceil(len / 0.28)));
  let geo: THREE.BufferGeometry = new THREE.BoxGeometry(b.hx * 2, b.hy * 2, depth, seg(b.hx * 2), seg(b.hy * 2), seg(depth));
  geo.deleteAttribute('uv'); geo.deleteAttribute('normal');
  geo = weld(geo); // shared edges, so displacement (a function of position alone) never opens seams
  yield;
  const n = valueNoise2D(seed), pos = geo.attributes.position as THREE.BufferAttribute;
  const rng = mulberry32(seed);
  const trunk = b.kind === 'wall' && rng() < 0.5; // shaft walls: a cracked rock face or a giant charred trunk
  const free = b.kind === 'end'; // no face the player uses: rounder, tapered, wandering
  const r = free ? new THREE.Vector3(Math.min(1.2, b.hx * 0.6), Math.min(1.2, b.hy * 0.4), Math.min(1.2, hz * 0.6)) : new THREE.Vector3(0.22, 0.22, 0.55);
  const h = new THREE.Vector3(b.hx, b.hy, hz);
  const p = new THREE.Vector3(), q = new THREE.Vector3(), e = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    p.fromBufferAttribute(pos, i);
    // Round the box: clamp to the inner box, push back out by the radius along the direction away from it.
    q.set(THREE.MathUtils.clamp(p.x, -h.x + r.x, h.x - r.x), THREE.MathUtils.clamp(p.y, -h.y + r.y, h.y - r.y), THREE.MathUtils.clamp(p.z, -h.z + r.z, h.z - r.z));
    e.set((p.x - q.x) / r.x, (p.y - q.y) / r.y, (p.z - q.z) / r.z);
    const len = e.length() || 1;
    e.divideScalar(len);
    p.set(q.x + e.x * r.x, q.y + e.y * r.y, q.z + e.z * r.z);
    const wx = p.x + b.cx, wy = p.y + b.cy;
    const behind = THREE.MathUtils.clamp((hz - p.z) / depth, 0, 1); // 0 at the front face, 1 at the back
    const f = fbm2(n, wx * 0.55 + p.z * 0.4, wy * 0.55 - p.z * 0.3, 4);
    const fine = fbm2(n, wx * 2.1 + 9, wy * 2.1 + p.z * 1.3, 3);
    // Cracks: horizontal strata in rock, vertical grooves in a trunk.
    const crackArg = trunk ? wx * 7 + f * 3 + p.z * 2 : wy * 2.3 + f * 2.5;
    const crack = THREE.MathUtils.smoothstep(Math.abs(Math.sin(crackArg)), 0.93, 1) * (trunk ? 0.12 : 0.1);
    const w = (c: number) => c * c; // face weights from the rounded normal: continuous across the edges
    let dx = 0, dy = 0, dz = 0;
    // Front: broad bulges and hollows, never towards the figure by more than 0.2 m.
    dz += w(Math.max(e.z, 0)) * THREE.MathUtils.clamp(0.45 * f + 0.12 * fine - crack, -0.6, 0.2);
    // Sides: grabbed faces stay within 8 cm at the front; the hidden depth bulges up to 0.7 m.
    const sideAmp = free ? 1.1 : 0.08 + 1.0 * behind ** 1.5;
    dx += Math.sign(e.x) * w(e.x) * (sideAmp * (0.5 + 0.5 * f) - crack * 0.5);
    // Top: a standing surface within 5 cm at the front; behind it rises into a broken crest.
    if (e.y > 0) dy += w(e.y) * (free || b.kind === 'overhang' ? 1.3 * Math.max(0, f + 0.6) + 0.15 * fine : 0.05 * fine + 1.4 * behind ** 2 * Math.max(0, f + 0.6));
    // Underside: roofs sag unevenly (15 cm at the front edge, up to 0.7 m behind); buried bottoms stay put.
    else if (roof) dy -= w(e.y) * (0.05 + 0.3 * fine + 0.2 * f + 1.1 * behind ** 1.5 * Math.abs(f)); // front edge within -0.15..+0.3
    // Scallops up into the roof along its length, so a long overhang's edge is not one straight line. Deep only behind
    // the play plane: at the front, where a jumping head meets it, they stay within 5 cm of the collider's underside
    // (35 cm there showed headroom that was not there).
    if (roof && e.y < 0) dy += w(e.y) * Math.min(0.35, b.hy * 0.3) * (0.14 + 0.86 * behind) * THREE.MathUtils.smoothstep(fbm2(n, wx * 0.95 + 3.3, 11.7, 2), -0.2, 0.3);
    // Back: free to wander.
    dz -= w(Math.min(e.z, 0)) * 0.5 * Math.abs(f);
    if (free) dx += p.x * 0.18 * (-p.y / h.y) + 0.6 * fbm2(n, wy * 0.25 + 31, p.z * 0.2, 2); // wider foot, leaning crest
    pos.setXYZ(i, p.x + dx + b.cx, p.y + dy + b.cy, p.z + dz + front - hz);
    if (i % 1500 === 1499) yield;
  }
  yield;
  geo.computeVertexNormals();
  yield;
  return geo;
}

/** A tapered, bent strand from a to b: roots, or a leaning trunk. */
function strand(ax: number, ay: number, az: number, bx: number, by: number, bz: number, r0: number, r1: number, sway: number, seed: number): THREE.BufferGeometry {
  const a = new THREE.Vector3(ax, ay, az), d = new THREE.Vector3(bx - ax, by - ay, bz - az);
  const L = d.length(), rings = Math.max(3, Math.ceil(L / 0.35));
  let g: THREE.BufferGeometry = new THREE.CylinderGeometry(r1, r0, L, 6, rings, true);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = weld(g);
  const n = valueNoise2D(seed), pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) { // bend along a curve, roughen the bark
    const y = pos.getY(i), t = y / L + 0.5, bend = Math.sin(t * Math.PI) * sway;
    const k = 1 + 0.25 * n(t * 6, Math.atan2(pos.getZ(i), pos.getX(i)) * 2);
    pos.setXYZ(i, pos.getX(i) * k + bend, y, pos.getZ(i) * k + bend * 0.4);
  }
  g.computeVertexNormals();
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  g.translate(a.x + d.x / 2, a.y + d.y / 2, a.z + d.z / 2);
  return g;
}

/** A lump of rubble or (flattened) piled ash, sunk into the ground at (x, z). */
function lump(x: number, y: number, z: number, s: number, flat: number, seed: number): THREE.BufferGeometry {
  let g: THREE.BufferGeometry = new THREE.IcosahedronGeometry(1, 1);
  g.deleteAttribute('uv'); g.deleteAttribute('normal');
  g = weld(g);
  const rng = mulberry32(seed), pos = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < pos.count; i++) { const k = 0.75 + 0.5 * rng(); pos.setXYZ(i, pos.getX(i) * k * s, pos.getY(i) * k * s * flat, pos.getZ(i) * k * s); }
  g.computeVertexNormals();
  g.rotateY(rng() * 6.28);
  g.translate(x, y - s * flat * 0.35, z);
  return g;
}

/** A rock of a boulder heap: lump(x, y, z, s, flat); it reaches 1.25 s across and 1.25 s flat up from its centre. */
export interface Rock { x: number; y: number; z: number; s: number; flat: number; k: number }
const rockCentreY = (r: Rock) => r.y - r.s * r.flat * 0.35;
/** The forest's boulder dressing for a tall block: stones at the foot and one flank, rubble and a slab on the top.
 * Every rock sits wholly behind the blocks' front faces (nothing between the camera and the play plane can hide the
 * hero or a ledge), and none straddles a ledge lip it reaches across, the host's own top only from above it. */
export function boulderRocks(b: Box, boxes: Box[], feet: (x: number, z: number) => number, rng: () => number): Rock[] {
  const top = b.cy + b.hy, x0 = b.cx - b.hx, x1 = b.cx + b.hx, y0 = b.cy - b.hy, flank = rng() < 0.5 ? -1 : 1, out: Rock[] = [];
  const add = (x: number, y: number, z: number, s: number, flat: number, k: number, onTop = false) => {
    // Wholly behind the front faces; a rock on the host's top wholly behind its walkable edge (TOP_CLEAR), so nothing
    // drawn near the lip blurs it.
    const r = { x, y, z: Math.min(z, FRONT - (onTop ? TOP_CLEAR : 0.2) - 1.25 * s), s, flat, k }, R = 1.25 * s, lo = rockCentreY(r) - R * flat, hi = rockCentreY(r) + R * flat;
    for (const o of boxes) {
      if (o.kind === 'ceiling' || o.kind === 'overhang' || x + R < o.cx - o.hx - 0.2 || x - R > o.cx + o.hx + 0.2) continue;
      const lip = o.cy + o.hy, inside = o === b && x - R >= x0 && x + R <= x1;
      if (inside ? rockCentreY(r) < lip - 0.1 : lo < lip + 0.3 && hi > lip - 0.3) return; // straddles a lip (a rock on the host's top sits on it, its centre above)
    }
    out.push(r);
  };
  for (let j = 0; j < 3; j++) {
    const side = j === 2 ? flank : j ? 1 : -1, s = 0.5 + rng() * 0.45 + 0.1 * b.hy;
    const x = (side < 0 ? x0 : x1) + side * s * 0.45, z = -1.4 - rng() * 1.6;
    if (feet(x, z) > y0 - 0.5) add(x, feet(x, z) + s * 0.35 + (j === 2 ? Math.min(b.hy, 1.2) : 0), z, s, 0.85, 60 + j);
  }
  for (let j = 0; j < 3; j++) { const s = 0.5 + rng() * 0.5; add(x0 + 1.25 * s + rng() * Math.max(0, b.hx * 2 - 2.5 * s), top + 0.25, -2.0 - rng() * 1.2, s, 0.8, 70 + j, true); }
  const s = Math.min(1.6, 0.7 + b.hx * 0.5, b.hx * 0.8);
  add(b.cx + (rng() - 0.5) * Math.max(0, b.hx * 2 - 2.5 * s), top + 0.3, -2.6, s, 0.45, 80, true); // a slab lying on the back of the top
  return out;
}

/** Every block of a chunk, with its dressing, as one geometry. groundY: the ground surface at (x, z). */
export function* chunkBlocksGeometry(boxes: Box[], groundY: (x: number, z: number) => number, chunkSeed: number, boulders = false, onRock?: (host: Box, g: THREE.BufferGeometry) => void, biome: Biome = 'forest'): Generator<void, THREE.BufferGeometry | undefined> {
  if (!boxes.length) return undefined;
  const parts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < boxes.length; k++) {
    const b = boxes[k];
    const seed = (chunkSeed * 131 + k * 7919 + Math.round(b.cx * 10)) >>> 0, rng = mulberry32(seed ^ 0xbeef);
    const own = shapeOf(b, biome, groundY, seed); // the area's own shape, or its rock
    if (own) { parts.push(...own); yield; } else parts.push(yield* blockGeometry(b, seed));
    const x0 = b.cx - b.hx, x1 = b.cx + b.hx, y0 = b.cy - b.hy;
    const feet = (x: number, z: number) => groundY(x, z);
    if (b.kind === 'wall' || b.kind === 'step' || b.kind === 'end') {
      // Debris and piled ash at the foot of both faces, all behind the figure.
      for (const side of [-1, 1]) {
        const ex = side < 0 ? x0 : x1;
        for (let j = 0; j < 3; j++) {
          const x = ex + side * (0.15 + rng() * 0.6), z = -0.9 - rng() * 2.2;
          if (feet(x, z) < y0 - 0.5) continue; // over a pit or below the block's buried foot
          parts.push(lump(x, feet(x, z), z, 0.12 + rng() * 0.3, 0.8, seed + j * 3 + side));
        }
        const x = ex + side * 0.3, z = -1.2 - rng();
        if (feet(x, z) > y0 - 0.5) parts.push(lump(x, feet(x, z), z, 0.7 + rng() * 0.5, 0.28, seed + 17 + side)); // ash drift
      }
      // Boulders (the forest): smaller stones leaning on the foot and one flank, a rubble pile and a slab on top set back
      // behind the walkable edge, so the block reads as a boulder heap against the sky, not a cube. None collide; the
      // collider and the front corners are untouched.
      if (boulders && !own && b.hy > 0.9) {
        for (const r of boulderRocks(b, boxes, feet, rng)) { const g = lump(r.x, r.y, r.z, r.s, r.flat, seed + r.k); onRock?.(b, g); parts.push(g); } // onRock: checks see the built rocks
      }
    }
    if (b.kind === 'perch' && !own) { // a ledge on a bent trunk of rock or wood, standing behind the play plane
      const px = b.cx + (rng() - 0.5) * b.hx * 0.6, pz = -2.3;
      parts.push(strand(px + (rng() - 0.5) * 0.8, feet(px, pz) - 0.6, pz - 0.2, px, y0 + 0.15, pz, 0.34, 0.2, (rng() - 0.5) * 0.4, seed + 5));
    }
    if (b.kind === 'ceiling' || b.kind === 'overhang') {
      // Roots hanging from the underside, behind the figure's plane.
      const under = y0 - 0.05, nr = Math.round(b.hx * 2 * (b.kind === 'ceiling' ? 1.4 : 0.9));
      for (let j = 0; j < nr; j++) {
        const x = x0 + 0.3 + rng() * (b.hx * 2 - 0.6), z = -0.9 - rng() * 2.8, l = 0.35 + rng() * (0.4 + 0.5 * (-z - 0.9) / 2.8);
        parts.push(strand(x, under + 0.1, z, x + (rng() - 0.5) * 0.3, under - l, z + (rng() - 0.5) * 0.2, 0.035, 0.006, (rng() - 0.5) * 0.15, seed + j));
      }
      // Rubble where a cave roof comes down to the ground at its mouths.
      if (b.kind === 'ceiling') for (const ex of [x0, x1]) for (let j = 0; j < 2; j++) {
        const x = ex + (rng() - 0.5) * 1.2, z = -1 - rng() * 2.5;
        parts.push(lump(x, feet(x, z), z, 0.2 + rng() * 0.35, 0.7, seed + 40 + j + ex));
      }
    }
    if (b.kind === 'ceiling' || b.kind === 'overhang') {
      // The rock the roof grows from: a cliff mass behind the play plane, from the ground up into the roof. An
      // overhang keeps clear of the shaft side (its right face is a wall-jump face); a cave gets its back wall.
      const bx0 = b.kind === 'overhang' ? x0 - 1.5 : x0 + 0.4, bx1 = b.kind === 'overhang' ? x1 - 1.2 : x1 - 0.4;
      const gy = Math.min(feet(bx0, -3), feet((bx0 + bx1) / 2, -3), feet(bx1, -3)) - 1;
      const top = b.cy + b.hy + 0.5;
      if (bx1 - bx0 > 1) parts.push(yield* blockGeometry({ cx: (bx0 + bx1) / 2, cy: (gy + top) / 2, hx: (bx1 - bx0) / 2, hy: (top - gy) / 2, kind: 'end' }, seed + 77, -2.7, 4));
      if (b.kind === 'overhang') {
        const fx = x0 - 0.8 - rng() * 0.6, fz = -1.6 - rng() * 0.4; // a charred trunk fallen against the cliff's foot
        parts.push(strand(fx, feet(fx, fz) + 0.15, fz, fx + 3.2, feet(fx + 3.2, fz - 0.6) + 0.5, fz - 0.6, 0.24, 0.16, 0.12, seed + 99));
        parts.push(lump(fx + 0.2, feet(fx, fz), fz, 0.6, 0.3, seed + 98)); // ash heaped against it
      }
    }
    yield;
  }
  yield;
  const g = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return g;
}
