// Light motes: small glowing lights that drift, are drawn to the player at short range and are collected on contact.
// Each live mote is an HDR core (instanced, shadowless) with a sparkle emitter. Pooled: no allocation per frame.
import * as THREE from 'three';
import type { Particles, Emitter } from './particles';
import { spawnParams } from './particles';

const POOL = 32;
const ATTRACT = 2.4; // m: pulled toward the player inside this
const COLLECT = 0.45; // m: collected inside this

interface Slot { live: boolean; id: string | null; x: number; y: number; vx: number; vy: number; age: number; phase: number; emitter: Emitter }

export class Motes {
  private readonly slots: Slot[] = [];
  private readonly core: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();
  private readonly s = new THREE.Vector3();

  constructor(fx: Particles, scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(0.045, 8, 6);
    // HDR white core: bloom picks it up; the sparkle emitter supplies the glow around it.
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 4.2, 2.6) });
    this.core = new THREE.InstancedMesh(geo, mat, POOL);
    this.core.frustumCulled = false;
    this.core.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.core);
    for (let i = 0; i < POOL; i++) { // each emitter owns its params: it moves them per frame
      const emitter = fx.emitter('mote', spawnParams({ bx: 0.02, by: 0.02, bz: 0.02, velSpread: 0.25, temperature: 4200, brightness: 14, life: 0.9, size: 0.012 }), 0, 1);
      this.slots.push({ live: false, id: null, x: 0, y: 0, vx: 0, vy: 0, age: 0, phase: i * 1.7, emitter });
    }
  }

  /** Puts a level mote (stable id) at x, y if a slot is free and the id is not already live. */
  spawnLevel(id: string, x: number, y: number): boolean {
    if (this.has(id)) return true;
    const s = this.free();
    if (!s) return false;
    Object.assign(s, { live: true, id, x, y, vx: 0, vy: 0, age: 0 });
    return true;
  }

  /** Drops n motes at x, y that fly up and out, then drift to the player. */
  spawnDrop(x: number, y: number, n: number): void {
    for (let i = 0; i < n; i++) {
      const s = this.free();
      if (!s) return;
      const a = Math.PI * (0.25 + 0.5 * Math.random());
      Object.assign(s, { live: true, id: null, x, y: y + 0.3, vx: Math.cos(a) * 2.2 * (i % 2 ? -1 : 1), vy: Math.sin(a) * 3.5, age: 0 });
    }
  }

  /** Motes live now with level ids. */
  has(id: string): boolean { return this.slots.some((s) => s.live && s.id === id); }

  /** Live level motes sitting at x-range: used to despawn those far away. */
  despawnFar(x: number, range: number): void {
    for (const s of this.slots) if (s.live && s.id !== null && Math.abs(s.x - x) > range) s.live = false;
  }

  private free(): Slot | undefined { return this.slots.find((s) => !s.live); }

  /**
   * Advances the motes by dt. (px, py): the player's body. onCollect(id) runs for each mote collected this step
   * (id null for a drop). Positions are base positions; draw adds a slow sway.
   */
  update(dt: number, t: number, px: number, py: number, onCollect: (id: string | null) => void): void {
    for (let i = 0; i < POOL; i++) {
      const s = this.slots[i];
      if (!s.live) { this.m.makeScale(0, 0, 0); this.core.setMatrixAt(i, this.m); s.emitter.rate = 0; continue; }
      s.age += dt;
      const cy = py + 0.6;
      const dx = px - s.x, dy = cy - s.y, d = Math.hypot(dx, dy);
      if (d < COLLECT) { s.live = false; onCollect(s.id); continue; }
      if (d < ATTRACT) {
        const sp = 3 + 9 * (1 - d / ATTRACT); // pulled harder as it closes
        s.x += (dx / d) * sp * dt; s.y += (dy / d) * sp * dt;
        s.vx = 0; s.vy = 0;
      } else {
        const damp = Math.exp(-2.2 * dt);
        s.vx *= damp; s.vy = s.vy * damp - 2.5 * dt; // drops fall back after their launch
        s.x += s.vx * dt; s.y += s.vy * dt;
      }
      const sway = Math.sin(t * 0.9 + s.phase), bob = Math.sin(t * 1.7 + s.phase * 1.3);
      const x = s.x + sway * 0.2, y = s.y + bob * 0.07;
      s.emitter.p.x = x; s.emitter.p.y = y; s.emitter.p.z = 0;
      s.emitter.rate = 9;
      this.m.compose(new THREE.Vector3(x, y, 0.05), new THREE.Quaternion(), this.s.setScalar(1));
      this.core.setMatrixAt(i, this.m);
    }
    this.core.instanceMatrix.needsUpdate = true;
  }
}
