// Light motes: small glowing lights that drift, are drawn to the player at short range and are collected on contact.
// Each live mote is an HDR core (instanced, shadowless) with a sparkle emitter. Pooled: no allocation per frame.
import * as THREE from 'three';
import type { Particles, Emitter } from './particles';
import { spawnParams } from './particles';

const POOL = 32;
const ATTRACT = 2.4; // m: pulled toward the player inside this
const ATTRACT_SIDE = 1.2;
const COLLECT = 0.45; // m: collected inside this

interface Slot { live: boolean; id: string | null; x: number; y: number; vx: number; vy: number; age: number; phase: number; emitter: Emitter; /** On a side path: pulled in only from close by, never from the path below it. */ side?: boolean }

export class Motes {
  private readonly slots: Slot[] = [];
  private readonly core: THREE.InstancedMesh;
  /** A soft additive halo behind each core: at 28 m a 9 cm core alone is a few pixels; the halo makes it a lantern. */
  private readonly halo: THREE.InstancedMesh;
  private readonly m = new THREE.Matrix4();

  constructor(fx: Particles, scene: THREE.Scene) {
    const geo = new THREE.SphereGeometry(0.065, 10, 8);
    // HDR white core: bloom picks it up; the sparkle emitter supplies the glow around it.
    const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 4.2, 2.6) });
    this.core = new THREE.InstancedMesh(geo, mat, POOL);
    this.core.frustumCulled = false;
    this.core.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.core);
    const haloMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false,
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv * 2.0 - 1.0; gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0); }`,
      // A bright inner glow and a wide, faint skirt: reads as a light in the fog, not a disc.
      fragmentShader: /* glsl */ `varying vec2 vUv; void main() { float r = length(vUv); if (r > 1.0) discard;
        float g = exp(-r * r * 9.0) * 2.4 + exp(-r * r * 2.2) * 0.35; gl_FragColor = vec4(vec3(1.0, 0.72, 0.36) * g * (1.0 - r), 1.0); }`,
    });
    this.halo = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), haloMat, POOL);
    this.halo.frustumCulled = false;
    this.halo.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.halo.renderOrder = 2;
    scene.add(this.halo);
    for (let i = 0; i < POOL; i++) { // each emitter owns its params: it moves them per frame
      const emitter = fx.emitter('mote', spawnParams({ bx: 0.02, by: 0.02, bz: 0.02, velSpread: 0.25, temperature: 4200, brightness: 14, life: 0.9, size: 0.012 }), 0, 1);
      this.slots.push({ live: false, id: null, x: 0, y: 0, vx: 0, vy: 0, age: 0, phase: i * 1.7, emitter });
    }
  }

  /** Puts a level mote (stable id) at x, y if a slot is free and the id is not already live. */
  spawnLevel(id: string, x: number, y: number, side = false): boolean {
    if (this.has(id)) return true;
    const s = this.free();
    if (!s) return false;
    Object.assign(s, { live: true, id, x, y, vx: 0, vy: 0, age: 0, side });
    return true;
  }

  /** Drops n motes at x, y that fly up and out, then drift to the player. Returns how many found no free slot (the
   * caller banks them: a reward is never lost to a full pool). */
  spawnDrop(x: number, y: number, n: number): number {
    for (let i = 0; i < n; i++) {
      const s = this.free();
      if (!s) return n - i;
      const a = Math.PI * (0.25 + 0.5 * Math.random());
      Object.assign(s, { live: true, id: null, side: false, x, y: y + 0.3, vx: Math.cos(a) * 2.2 * (i % 2 ? -1 : 1), vy: Math.sin(a) * 3.5, age: 0 });
    }
    return 0;
  }

  /** Motes live now with level ids. */
  has(id: string): boolean { return this.slots.some((s) => s.live && s.id === id); }

  /** Live level motes sitting at x-range: used to despawn those far away. */
  /** Frees motes far from x: level motes come back when near again; dropped ones (earned) are returned as a count to
   * bank, so missed drops never hold slots forever. */
  despawnFar(x: number, range: number): number {
    let banked = 0;
    for (const s of this.slots) if (s.live && Math.abs(s.x - x) > range) { s.live = false; if (s.id === null) banked++; }
    return banked;
  }

  /** Earned drops still in flight (a save banks them: quitting before they arrive must not lose them). */
  pending(): number { let n = 0; for (const s of this.slots) if (s.live && s.id === null) n++; return n; }

  /** Live motes as 'x,y' (debug probes). */
  debug(): string { return this.slots.filter((s) => s.live).map((s) => `${s.x.toFixed(1)},${s.y.toFixed(1)}`).join(' '); }

  private free(): Slot | undefined { return this.slots.find((s) => !s.live); }

  /**
   * Advances the motes by one simulation tick. (px, py): the player's body this tick. onCollect(id) runs for each mote
   * collected (id null for a drop). Called per tick, not per frame, so a slow frame cannot carry the player past one.
   */
  step(dt: number, px: number, py: number, onCollect: (id: string | null) => void, attract = ATTRACT): void {
    for (const s of this.slots) {
      if (!s.live) continue;
      s.age += dt;
      const dx = px - s.x, dy = py + 0.6 - s.y, d = Math.hypot(dx, dy);
      if (d < COLLECT) { s.live = false; onCollect(s.id); continue; }
      const pull = s.side && attract === ATTRACT ? ATTRACT_SIDE : attract;
      if (d < pull) {
        const sp = 3 + 9 * (1 - d / pull) + (attract > ATTRACT ? 8 : 0); // pulled harder as it closes
        const k = Math.min(d, sp * dt) / d;
        s.x += dx * k; s.y += dy * k;
        s.vx = 0; s.vy = 0;
      } else if (s.id === null) {
        // Drops: thrown up and out, slowed by drag, falling back only briefly, then hanging in the air. (Level motes
        // once took this branch too and sank through the ground before the player arrived: none could be gathered.)
        const damp = Math.exp(-2.2 * dt);
        s.vx *= damp; s.vy = s.vy * damp - (s.age < 0.6 ? 2.5 * dt : 0);
        s.x += s.vx * dt; s.y += s.vy * dt;
      }
    }
  }

  /** Writes the cores, halos and sparkle emitters for this frame. Positions are base positions plus a slow sway. */
  draw(t: number): void {
    for (let i = 0; i < POOL; i++) {
      const s = this.slots[i];
      if (!s.live) { this.m.makeScale(0, 0, 0); this.core.setMatrixAt(i, this.m); this.halo.setMatrixAt(i, this.m); s.emitter.rate = 0; continue; }
      const sway = Math.sin(t * 0.9 + s.phase), bob = Math.sin(t * 1.7 + s.phase * 1.3);
      const x = s.x + sway * 0.2, y = s.y + bob * 0.07;
      s.emitter.p.x = x; s.emitter.p.y = y; s.emitter.p.z = 0;
      s.emitter.rate = 9;
      this.m.makeTranslation(x, y, 0.05);
      this.core.setMatrixAt(i, this.m);
      const pulse = 0.85 + 0.15 * Math.sin(t * 3.1 + s.phase * 2.0);
      this.m.makeScale(0.75 * pulse, 0.75 * pulse, 1).setPosition(x, y, 0.1);
      this.halo.setMatrixAt(i, this.m);
    }
    this.core.instanceMatrix.needsUpdate = true;
    this.halo.instanceMatrix.needsUpdate = true;
  }
}
