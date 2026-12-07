import * as THREE from 'three';
import { proceduralMaterial } from '../render/materials';
import { LEVEL, type Ground } from './terrain';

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

export function buildLevelMeshes(ground: Ground): THREE.Group {
  const g = new THREE.Group();
  const mat = proceduralMaterial('rock', 0.03);
  for (const b of levelBoxes(ground)) {
    if (b.hy > 30) continue; // end walls are off-screen
    const m = new THREE.Mesh(new THREE.BoxGeometry(b.hx * 2, b.hy * 2, 2.6), mat);
    m.position.set(b.cx, b.cy, -1.0);
    m.castShadow = m.receiveShadow = true;
    g.add(m);
  }
  return g;
}
