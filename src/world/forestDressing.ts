// The ash forest's stream dressing: trees, rocks, burning stumps, fallen trunks, braziers, lamps and ember trees,
// and rock blocks. Moved out of stream.ts unchanged when the drowned city got its own dressing.
import * as THREE from 'three';
import { range } from '../rng.ts';
import { chunkBlocksGeometry } from './level.ts';
import type { Dressing } from './stream.ts';

const CAST_TREES = 4;

/** Shared assets the forest instances. */
export interface StreamAssets {
  ash: THREE.Material; bark: THREE.Material; rock: THREE.Material; blockRock: THREE.Material;
  trees: THREE.BufferGeometry[]; rocks: THREE.BufferGeometry[]; stump: THREE.BufferGeometry;
  emberTree: THREE.BufferGeometry; brazier: THREE.BufferGeometry; lamp: THREE.BufferGeometry;
}

export function forestDressing(a: StreamAssets): Dressing {
  const bands: Dressing['bands'] = [];
  const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) => bands.push({ key, geo, mat, cap, shadows });
  // Shadow casters cost a draw per shadow pass (the moon, and six for the figure's cube map), so few kinds cast:
  // trees near the plane in CAST_TREES shapes, props and blocks. Rocks, foreground and far trees only receive.
  a.trees.forEach((g, i) => { if (i < CAST_TREES) band(`tree${i}`, g, a.bark, 96, true); band(`treeFar${i}`, g, a.bark, 256, false); });
  a.rocks.forEach((g, i) => band(`rockFar${i}`, g, a.rock, 420, false));
  band('stump', a.stump, a.bark, 16, true);
  band('emberTree', a.emberTree, a.bark, 16, true);
  band('brazier', a.brazier, a.rock, 16, true);
  band('lamp', a.lamp, a.rock, 32, true);
  const nT = a.trees.length, nR = a.rocks.length;
  const d: Dressing = {
    ground: a.ash, blocks: a.blockRock, bands, boulders: true,
    blockGeometry: (boxes, groundY, seed) => chunkBlocksGeometry(boxes, groundY, seed, d.boulders),
    *near(d, { rng, ground: g, put, blocked, stumps }) {
      // Composition: clearings, open forest or dense stands, decided per chunk.
      const r = rng(), mood = r < 0.22 ? 0.25 : r < 0.5 ? 2.2 : 1;
      // Foreground, out of focus, framing the shot.
      for (let x = d.x0 + rng() * 18; x < d.x1; x += range(rng, 14, 22)) {
        const z = range(rng, 4, 6);
        if (mood < 0.5 && rng() < 0.5) continue;
        put(`treeFar${Math.floor(rng() * nT)}`, { x, y: g.groundY(x, z), z, s: range(rng, 0.8, 0.95), ry: rng() * 6.28 });
      }
      // Foreground ground cover: the near ground between the lens and the path was a bare grey slab filling the bottom
      // of the frame. Half-sunk rock clusters and fallen limbs break it into dark, out-of-focus shapes.
      for (let x = d.x0 + rng() * 4; x < d.x1; x += range(rng, 3, 7)) {
        const z = range(rng, 9, 15), n = 1 + Math.floor(rng() * 3); // the frame's lower edge is the ground at z 10-17
        for (let k = 0; k < n; k++) {
          const xk = x + range(rng, -0.9, 0.9), zk = z + range(rng, -0.5, 0.5), s = range(rng, 0.5, 1.3) * (k === 0 ? 1 : 0.55);
          put(`rockFar${Math.floor(rng() * nR)}`, { x: xk, y: g.groundY(xk, zk) - s * 0.45, z: zk, s, ry: rng() * 6.28, tilt: range(rng, -0.4, 0.4) });
        }
      }
      for (let x = d.x0 + rng() * 12; x < d.x1; x += range(rng, 10, 20)) {
        const z = range(rng, 9, 14);
        put(`treeFar${Math.floor(rng() * nT)}`, { x, y: g.groundY(x, z) + 0.1, z, s: range(rng, 0.25, 0.4), ry: range(rng, -0.5, 0.5), lie: Math.PI / 2 * (rng() < 0.5 ? 1 : -1) * range(rng, 0.9, 1) });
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
        stumps.push(new THREE.Vector3(x, g.groundY(x, z) + 1.6, z));
      };
      if (d.x0 <= 2.3 && d.x1 > 2.3) stump(2.3, -0.9);
      else if (rng() < 0.33) { const x = range(rng, d.x0 + 3, d.x1 - 3), z = -range(rng, 1.0, 1.8); if (!blocked(x, z, 2.5)) stump(x, z); }
      // Fallen trunks lying in the near background.
      if (rng() < 0.4) {
        const z = -range(rng, 3.5, 14), x = range(rng, d.x0, d.x1);
        if (!blocked(x, z, 3)) put(`tree${Math.floor(rng() * CAST_TREES)}`, { x, y: g.groundY(x, z) + 0.25, z, s: range(rng, 0.45, 0.7), ry: range(rng, -0.6, 0.6), lie: Math.PI / 2 * (rng() < 0.5 ? 1 : -1) * range(rng, 0.92, 1) });
      }
    },
    *mid(d, { rng, ground: g, seed, put }) {
      // Stands thicken and thin over a few hundred metres.
      const dens = 0.45 + 1.3 * (0.5 + 0.5 * Math.sin(d.x0 * 0.011 + seed) * Math.sin(d.x0 * 0.0037 + 2));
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
    },
  };
  return d;
}
