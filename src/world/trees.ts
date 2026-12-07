import * as THREE from 'three';
import { type Rng, range } from '../rng';

// Burnt trees from a small stochastic L-system: a wandering trunk that throws off a few
// sparse limbs, snapped tops, flared roots. Output is one merged tube mesh per variant.

interface Builder { pos: number[]; nrm: number[]; idx: number[] }
const RADIAL = 9;
const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

function ring(b: Builder, c: THREE.Vector3, dir: THREE.Vector3, r: number, rng: Rng): void {
  _q.setFromUnitVectors(UP, dir);
  for (let i = 0; i <= RADIAL; i++) {
    const a = ((i % RADIAL) / RADIAL) * Math.PI * 2;
    // Irregular cross-section: charred wood splits and fissures.
    const rr = r * (1 + 0.12 * Math.sin(a * 3 + c.y * 0.7) + 0.06 * (rng() - 0.5));
    _v.set(Math.cos(a), 0, Math.sin(a)).applyQuaternion(_q);
    b.nrm.push(_v.x, _v.y, _v.z);
    b.pos.push(c.x + _v.x * rr, c.y + _v.y * rr, c.z + _v.z * rr);
  }
}

function tube(b: Builder, pts: THREE.Vector3[], radii: number[], rng: Rng): void {
  const base = b.pos.length / 3;
  for (let i = 0; i < pts.length; i++) {
    const d = (i < pts.length - 1 ? _v.subVectors(pts[i + 1], pts[i]) : _v.subVectors(pts[i], pts[i - 1])).clone().normalize();
    ring(b, pts[i], d, radii[i], rng);
  }
  const w = RADIAL + 1;
  for (let s = 0; s < pts.length - 1; s++)
    for (let i = 0; i < RADIAL; i++) {
      const a = base + s * w + i, c = a + w;
      b.idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
}

function limb(b: Builder, rng: Rng, start: THREE.Vector3, dir: THREE.Vector3, len: number, r0: number, depth: number, branchP: number): void {
  const steps = depth === 0 ? 14 : 6;
  const pts = [start.clone()], radii = [r0];
  const p = start.clone(), d = dir.clone();
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    d.x += (rng() - 0.5) * 0.18; d.z += (rng() - 0.5) * 0.18;
    d.y += depth === 0 ? 0.05 : 0.02; // phototropism keeps trunks upright
    d.normalize();
    p.addScaledVector(d, len / steps);
    pts.push(p.clone());
    radii.push(r0 * (1 - 0.72 * t) * (depth === 0 && i === 1 ? 1.2 : 1));
    if (depth < 2 && t > 0.3 && t < 0.92 && rng() < (depth === 0 ? branchP : 0.3)) {
      const side = new THREE.Vector3(rng() - 0.5, 0, rng() - 0.5).normalize();
      const cd = d.clone().multiplyScalar(0.55).addScaledVector(side, 0.85).normalize();
      limb(b, rng, p, cd, len * range(rng, 0.22, 0.4) * (1 - t * 0.5), radii[i] * 0.55, depth + 1, branchP);
    }
  }
  // Snapped end: a short narrow stub rather than a tapering point.
  radii[radii.length - 1] *= 0.6;
  tube(b, pts, radii, rng);
}

export function treeGeometry(rng: Rng, height: number, radius: number, branchP = 0.38): THREE.BufferGeometry {
  const b: Builder = { pos: [], nrm: [], idx: [] };
  limb(b, rng, new THREE.Vector3(0, -1.0, 0), new THREE.Vector3(rng() * 0.1 - 0.05, 1, rng() * 0.1 - 0.05).normalize(), height, radius, 0, branchP);
  // Root flares.
  const roots = 3 + Math.floor(rng() * 3);
  for (let i = 0; i < roots; i++) {
    const a = (i / roots) * Math.PI * 2 + rng();
    const pts: THREE.Vector3[] = [], radii: number[] = [];
    for (let s = 0; s <= 4; s++) {
      const t = s / 4;
      const out = radius * (0.4 + t * 2.0), y = radius * 0.9 * (1 - t) * (1 - t) - 0.2 * t;
      pts.push(new THREE.Vector3(Math.cos(a) * out, y, Math.sin(a) * out));
      radii.push(radius * 0.55 * (1 - t * 0.85));
    }
    tube(b, pts, radii, rng);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nrm, 3));
  g.setIndex(b.idx);
  return g;
}
