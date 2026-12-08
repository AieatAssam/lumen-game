import * as THREE from 'three';
import { proceduralMaterial } from '../render/materials';
import { LEVEL, type Ground } from './terrain';
import { fbm2, valueNoise2D } from '../rng';

// Level dressing shared by physics and rendering: a wall to wall-jump and a ledge to jump onto.
// Boxes are axis-aligned in the play plane: centre (cx, cy), half extents (hx, hy).
export interface Box { cx: number; cy: number; hx: number; hy: number }

export function levelBoxes(ground: Ground): Box[] {
  const boxes: Box[] = [];
  // End walls keep the character on the strip.
  boxes.push({ cx: LEVEL.x0 - 40.5, cy: 0, hx: 0.5, hy: 60 }, { cx: LEVEL.x1 + 40.5, cy: 0, hx: 0.5, hy: 60 });
  // Wall: rises from the terrain and must be wall-jumped or run around.
  const wh = ground.height(LEVEL.wallX), hw = (LEVEL.wallH + 1) / 2;
  boxes.push({ cx: LEVEL.wallX, cy: wh - 1 + hw, hx: 0.5, hy: hw });
  // Ledge: a flat-topped block rising out of the terrain.
  const mid = (LEVEL.ledgeX0 + LEVEL.ledgeX1) / 2;
  const top = Math.max(ground.height(LEVEL.ledgeX0), ground.height(mid), ground.height(LEVEL.ledgeX1)) + LEVEL.ledgeH;
  boxes.push({ cx: mid, cy: (top - 12) / 2, hx: (LEVEL.ledgeX1 - LEVEL.ledgeX0) / 2, hy: (top + 12) / 2 });
  return boxes;
}

/** Height feet stand on at x: the terrain, or the top of a box whose top is at or below feetY + 0.4. */
export function surfaceAt(ground: Ground, boxes: Box[], x: number, feetY: number): number {
  let h = ground.height(x);
  for (const b of boxes) {
    const top = b.cy + b.hy;
    if (Math.abs(x - b.cx) <= b.hx && top <= feetY + 0.4 && top > h) h = top;
  }
  return h;
}

export function buildLevelMeshes(ground: Ground): THREE.Group {
  const g = new THREE.Group();
  const mat = proceduralMaterial('rock', 0.08);
  for (const b of levelBoxes(ground)) {
    if (b.hy > 30) continue; // end walls are off-screen
    // Front face at z = -0.6: behind the cloak (radius 0.46), so the figure stands in front of the rock and lights it.
    const depth = 2.6;
    const geo = new THREE.BoxGeometry(b.hx * 2, b.hy * 2, depth, 6, Math.ceil(b.hy * 2 * 4), 4);
    relief(geo, b, depth, 0x51ed ^ Math.round(b.cx * 10));
    const m = new THREE.Mesh(geo, mat);
    m.position.set(b.cx, b.cy, -0.6 - depth / 2);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  }
  return g;
}

/** Displaces the block's vertices with noise so the faces carry relief and the top edge is broken, not ruled. */
function relief(geo: THREE.BufferGeometry, b: Box, depth: number, seed: number): void {
  const n = valueNoise2D(seed), pos = geo.attributes.position as THREE.BufferAttribute;
  const hz = depth / 2;
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const wy = y + b.cy;
    if (wy < b.cy - b.hy + 1e-3) { pos.setXYZ(i, x, y, z); continue; } // keep the bottom face flat, it sits in the terrain
    const f = fbm2(n, x * 0.8 + b.cx, wy * 0.8, 4);
    const onFront = Math.abs(z + hz) < 1e-3 || Math.abs(z - hz) < 1e-3;
    if (Math.abs(x) >= b.hx - 1e-3) x += Math.sign(x) * 0.12 * f;     // side faces
    else if (onFront) z += 0.12 * f;                                     // front and back faces
    if (Math.abs(y - b.hy) < 1e-3) y += 0.15 * fbm2(n, x * 2 + b.cx, z * 2 + 7, 3); // broken top edge
    pos.setXYZ(i, x, y, z);
  }
  geo.computeVertexNormals();
}
