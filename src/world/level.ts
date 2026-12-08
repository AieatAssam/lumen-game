import * as THREE from 'three';
import { fbm2, valueNoise2D } from '../rng';
import type { Box } from './levelgen';
import type { Ground } from './terrain';
export type { Box };

/** Height feet stand on at x: the terrain, or the top of a loaded block whose top is at or below feetY + 0.4. */
export function surfaceAt(ground: Ground, x: number, feetY: number): number {
  let h = ground.height(x);
  for (const b of ground.boxes) {
    const top = b.cy + b.hy;
    if (Math.abs(x - b.cx) <= b.hx && top <= feetY + 0.4 && top > h) h = top;
  }
  return h;
}

/** Rock block for a level box. Front face at z = -0.6: behind the cloak (radius 0.46), so the figure stands in front
 * of the rock and lights it. Roofs (overhangs, caves) run deeper so they read as rock masses. */
export function boxMesh(b: Box, mat: THREE.Material): THREE.Mesh {
  const depth = b.kind === 'ceiling' || b.kind === 'overhang' ? 11 : 2.6; // juts out of the rock behind
  const geo = new THREE.BoxGeometry(b.hx * 2, b.hy * 2, depth, Math.max(2, Math.ceil(b.hx * 2 * 2)), Math.min(64, Math.ceil(b.hy * 2 * 4)), 4);
  relief(geo, b, depth, 0x51ed ^ Math.round(b.cx * 10));
  const m = new THREE.Mesh(geo, mat);
  m.position.set(b.cx, b.cy, -0.6 - depth / 2);
  m.castShadow = m.receiveShadow = true;
  return m;
}

/** Displaces the block's vertices with noise so the faces carry relief and the top edge is broken, not ruled. */
function relief(geo: THREE.BufferGeometry, b: Box, depth: number, seed: number): void {
  const n = valueNoise2D(seed), pos = geo.attributes.position as THREE.BufferAttribute;
  const hz = depth / 2;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const wy = y + b.cy;
    if (wy < b.cy - b.hy + 1e-3 && b.kind !== 'ceiling' && b.kind !== 'overhang') continue; // bottom sits in the terrain
    const f = fbm2(n, x * 0.8 + b.cx, wy * 0.8, 4);
    const onFront = Math.abs(z + hz) < 1e-3 || Math.abs(z - hz) < 1e-3;
    if (Math.abs(x) >= b.hx - 1e-3) x += Math.sign(x) * 0.12 * f;     // side faces
    else if (onFront) z += 0.12 * f;                                     // front and back faces
    if (Math.abs(y - b.hy) < 1e-3) y += 0.15 * fbm2(n, x * 2 + b.cx, z * 2 + 7, 3); // broken top edge
    if (Math.abs(y + b.hy) < 1e-3) y -= 0.2 * Math.abs(fbm2(n, x * 1.5 + b.cx, z * 1.5 + 3, 3)); // ragged underside
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
}
