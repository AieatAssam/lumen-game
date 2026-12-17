// Draws the level's moving and coming-and-going solids outside the core (which has its own lifts): charred boughs that
// glow along their cracks before they give, the city's rafts and sinking debris, the caverns' crystal platforms (ghosts
// until their crystal is struck) and those crystals. Two instanced meshes per kind: the body, and its light (an HDR
// seam whose brightness is the solid's state). Only solids near the camera are placed.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { MOVER, type MoverKind } from '../world/levelgen';
import type { Key, Mover } from '../game/movers';
import { mulberry32 } from '../rng';

const NEAR = 26; // m either side of the camera
const CAP = 24;

const plain = (g: THREE.BufferGeometry) => { g.deleteAttribute('uv'); return g.index ? g.toNonIndexed() : g; };
const slab = (x: number, y: number, z: number, w: number, h: number, d: number, rz = 0) => { const g = new THREE.BoxGeometry(w, h, d); g.rotateZ(rz); g.translate(x, y, z); return plain(g); };
/** Unit-length bodies (x -0.5..0.5, top at 0), stretched to each solid's width. */
function body(kind: MoverKind): THREE.BufferGeometry {
  const r = mulberry32(kind.length * 97);
  if (kind === 'bough') { // a fallen limb: one thick stem, thinner ones beside it, broken stubs
    const limb = (y: number, z: number, rad: number, len: number) => { const g = new THREE.CylinderGeometry(rad * 0.85, rad, len, 9, 6); const p = g.attributes.position; for (let i = 0; i < p.count; i++) { const k = 0.86 + 0.2 * r(); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); } g.rotateZ(Math.PI / 2); g.translate((r() - 0.5) * 0.04, y - rad, z); g.computeVertexNormals(); return plain(g); };
    return mergeGeometries([limb(0, 0, 0.2, 1), limb(-0.03, -0.42, 0.16, 0.94), limb(-0.02, 0.36, 0.13, 0.9), limb(-0.16, -0.75, 0.2, 1.08)])!;
  }
  if (kind === 'raft') { // planks lashed over drums
    const parts = Array.from({ length: 6 }, (_, i) => slab(-0.42 + i * 0.168, -0.06, -0.15, 0.15, 0.12, 1.9 + r() * 0.2));
    for (const z of [-0.75, 0.45]) { const g = new THREE.CylinderGeometry(0.2, 0.2, 0.96, 10); g.rotateZ(Math.PI / 2); g.translate(0, -0.3, z); parts.push(plain(g)); }
    return mergeGeometries(parts)!;
  }
  if (kind === 'debris') return mergeGeometries([slab(0, -0.11, -0.1, 1, 0.22, 1.7), slab(-0.22, -0.3, -0.4, 0.4, 0.3, 0.9, 0.12), slab(0.3, -0.26, 0.2, 0.25, 0.26, 0.7, -0.2)])!;
  const parts: THREE.BufferGeometry[] = []; // crystal blades laid side by side
  for (let i = 0; i < 4; i++) { const g = new THREE.CylinderGeometry(0.17, 0.17, 0.96 - 0.1 * (i % 2), 6); g.scale(1, 1, 1.3); g.rotateZ(Math.PI / 2); g.translate(0, -0.16, -0.7 + i * 0.42); parts.push(plain(g)); }
  return mergeGeometries(parts)!;
}
const KINDS: MoverKind[] = ['bough', 'raft', 'debris', 'lume'];
const SEAM = new THREE.Color(), BLACK = new THREE.Color(0, 0, 0);

export class MoverView {
  private readonly sets = new Map<MoverKind, { mesh: THREE.InstancedMesh; seam: THREE.InstancedMesh }>();
  private readonly crystals?: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4(); private readonly q = new THREE.Quaternion(); private readonly e = new THREE.Euler(); private readonly p = new THREE.Vector3(); private readonly s = new THREE.Vector3();

  constructor(scene: THREE.Scene, private readonly movers: readonly Mover[], private readonly keys: readonly Key[], mats: Partial<Record<MoverKind, THREE.Material>>) {
    const glow = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const add = (g: THREE.BufferGeometry, m: THREE.Material, shadow = false) => { const i = new THREE.InstancedMesh(g, m, CAP); i.frustumCulled = false; i.count = 0; i.receiveShadow = shadow; i.setColorAt(0, BLACK); scene.add(i); return i; };
    for (const k of KINDS) {
      if (!movers.some((m) => m.l.kind === k)) continue;
      const mat = mats[k] ?? new THREE.MeshStandardMaterial({ color: 0x0d1a20, roughness: 0.25, metalness: 0.1 });
      const seam = k === 'bough' ? mergeGeometries([slab(0, -0.02, 0.13, 1, 0.05, 0.07) /* its walkable edge, an ember rim read with no light at all */, slab(-0.2, -0.17, 0.24, 0.42, 0.028, 0.03, 0.12), slab(0.22, -0.22, 0.24, 0.4, 0.028, 0.03, -0.16), slab(0.02, -0.3, 0.2, 0.3, 0.02, 0.03)])! : slab(0, -0.03, k === 'lume' ? 0.72 : 0.82, 0.98, 0.035, 0.035);
      const mesh = add(body(k), mat, true); mesh.instanceColor = null; // the body keeps its material's own colour
      this.sets.set(k, { mesh, seam: add(seam, glow) });
    }
    if (keys.length) {
      const spike = (x: number, z: number, h: number, r: number, tilt: number) => { const g = new THREE.ConeGeometry(r, h, 6); g.translate(0, h / 2, 0); g.rotateZ(tilt); g.translate(x, -0.1, z); return plain(g); };
      const crystal = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.2, emissive: 0xffffff, emissiveIntensity: 0.7 });
      crystal.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n  totalEmissiveRadiance *= vColor.rgb;'); }; // each crystal glows by its own state
      this.crystals = add(mergeGeometries([spike(0, -0.5, 1.7, 0.2, 0), spike(-0.25, -0.55, 1.1, 0.15, 0.35), spike(0.27, -0.45, 1.2, 0.15, -0.32), spike(0.1, -0.35, 0.6, 0.1, -0.7)])!, crystal);
    }
  }

  /** alpha: the render interpolation between ticks; t: seconds, for flickers. */
  update(camX: number, alpha: number, t: number): void {
    const { m, q, e, p, s } = this;
    for (const [k, { mesh, seam }] of this.sets) {
      let n = 0;
      for (const M of this.movers) {
        if (M.l.kind !== k || n >= CAP || Math.abs(M.l.cx - camX) > NEAR) continue;
        if (!M.on && k !== 'lume') continue; // a fallen bough is gone until it regrows
        let y = M.on ? M.prevTop + (M.top - M.prevTop) * alpha : M.l.y1, x = M.l.cx, rz = 0, thin = 1;
        if (k === 'bough') {
          const u = Math.min(1, M.t / MOVER.hold); // cracked: it shudders harder and burns brighter until it goes
          if (M.t > 0) { x += Math.sin(t * 70) * 0.03 * u; y -= 0.06 * u; rz = Math.sin(t * 43) * 0.025 * u; }
          SEAM.setRGB(1, 0.28, 0.05).multiplyScalar(2.6 + 13 * u * u);
        } else if (k === 'lume') {
          const left = this.keys.find((c) => c.k.group === M.l.group)?.lit ?? 0, fade = left < 1.8 ? 0.45 + 0.55 * Math.sin(left * 18) ** 2 : 1; // it stammers before it goes
          if (M.on) SEAM.setRGB(0.25, 0.85, 1).multiplyScalar(6 * fade); else { SEAM.setRGB(0.1, 0.35, 0.45).multiplyScalar(0.35 + 0.1 * Math.sin(t * 1.6 + x)); thin = 0; }
        } else if (k === 'raft') { rz = Math.sin(t * 0.8 + x) * 0.015; SEAM.setRGB(1, 0.6, 0.2).multiplyScalar(0.9); }
        else { rz = Math.sin(t * 1.1 + x) * 0.02; SEAM.setRGB(0.5, 0.8, 0.85).multiplyScalar(0.3 + 2.5 * Math.min(1, M.t)); } // awash: its edge brightens as it goes under
        q.setFromEuler(e.set(0, 0, rz)); p.set(x, y, 0);
        seam.setMatrixAt(n, m.compose(p, q, s.set(M.l.hx * 2, 1, 1))); seam.setColorAt(n, SEAM);
        mesh.setMatrixAt(n++, thin ? m : m.makeScale(0, 0, 0)); // an unlit platform is an outline only
      }
      mesh.count = seam.count = n;
      mesh.instanceMatrix.needsUpdate = seam.instanceMatrix.needsUpdate = true; if (seam.instanceColor) seam.instanceColor.needsUpdate = true;
    }
    const C = this.crystals;
    if (C) {
      let n = 0;
      for (const c of this.keys) {
        if (n >= CAP || Math.abs(c.k.x - camX) > NEAR) continue;
        const k = c.lit / MOVER.lit; // it drains as its light runs out
        SEAM.setRGB(0.2, 0.75, 1).multiplyScalar(c.lit > 0 ? 1.2 + 5 * k : 0.3 + 0.3 * (0.5 + 0.5 * Math.sin(t * 2.2)));
        C.setMatrixAt(n, m.makeTranslation(c.k.x, c.k.y, 0)); C.setColorAt(n++, SEAM);
      }
      C.count = n; C.instanceMatrix.needsUpdate = true; C.instanceColor!.needsUpdate = true;
    }
  }
}
