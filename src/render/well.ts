import * as THREE from 'three';
import RAPIER from '@dimforge/rapier2d-compat';
import type { Physics } from '../game/physics';
import { WELL, wellPull } from '../game/combat';
import type { Ground } from '../world/terrain';
import { footing } from '../world/level';
import { crystalCluster } from '../world/caverns';
import { mulberry32 } from '../rng';
import { spawnParams, type Particles } from './particles';

// Gravity Well, drawn. A dark core with a violet rim that swells through the hold; motes and dust streaming in from
// the rim; a real light; real Rapier debris (stone and crystal chips torn from the floor) dragged in, held orbiting,
// then thrown out by the detonation. With the shield upgrade, three shards orbit the figure afterwards. The lensing
// is a screen-space pass (post.ts Impacts.lens) driven from here.

const N = 14;
const GRAV = 24;
const DEBRIS_GROUPS = 0x0004_0001; // terrain only: debris never blocks the player or an enemy
const _p = spawnParams();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _v = new THREE.Vector3(), _e = new THREE.Euler();

export class WellFx {
  readonly light = new THREE.PointLight(0x9a6bff, 0, 14, 2);
  private readonly core: THREE.Mesh;
  private readonly rim: THREE.Mesh;
  private readonly rimMat: THREE.MeshBasicMaterial;
  private readonly debris: THREE.InstancedMesh;
  private readonly bodies: RAPIER.RigidBody[] = [];
  private readonly spin: number[] = [];
  private readonly size: number[] = [];
  private readonly prev: THREE.Vector3[] = [];
  private live = 0; // seconds the debris has left before it settles away
  private flash = 0; private shown = 0;
  private readonly pull = { vx: 0, vy: 0 };
  private readonly rng = mulberry32(0x3e11);
  private age = 0;

  constructor(scene: THREE.Scene, phys: Physics, private readonly fx: Particles, private readonly ground: Ground, private readonly lifts?: readonly { l: { cx: number; hx: number }; top: number }[]) {
    this.core = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    this.rimMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.4, 0.8, 3.2), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    this.rim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.06, 8, 48), this.rimMat);
    this.core.visible = this.rim.visible = false;
    const chip = crystalCluster(mulberry32(0x77), 2, 0.5, 1);
    chip.center();
    this.debris = new THREE.InstancedMesh(chip, new THREE.MeshStandardMaterial({ color: 0x4a3a6a, emissive: 0x6a4cff, emissiveIntensity: 0.4, roughness: 0.3, flatShading: true }), N);
    this.debris.castShadow = true;
    this.debris.frustumCulled = false;
    this.debris.count = 0;
    for (let i = 0; i < N; i++) {
      const b = phys.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -999).setLinearDamping(0.3).setAngularDamping(0.5));
      const r = 0.1 + 0.1 * this.rng();
      phys.world.createCollider(RAPIER.ColliderDesc.ball(r).setDensity(2).setRestitution(0.3).setFriction(0.8).setCollisionGroups(DEBRIS_GROUPS), b);
      b.setEnabled(false);
      this.bodies.push(b); this.spin.push(this.rng() * 6.28); this.size.push(r); this.prev.push(new THREE.Vector3(0, -999, 0));
    }
    scene.add(this.core, this.rim, this.debris, this.light);
  }

  /** A well opened at (x, y): chips are torn from the floor around it. */
  cast(x: number, y: number, r: number): void {
    const floor = footing(this.ground.level, x, y, this.lifts); // the ground under the well itself (a cast mid-jump stands over it)
    this.bodies.forEach((b, i) => {
      const bx = x + (this.rng() * 2 - 1) * r * 0.95, fy = footing(this.ground.level, bx, y, this.lifts), by = fy + this.size[i] + 0.02; // the deck or ledge under the well, not a pit bed
      // A gap there, well below the well's own floor, or a lethal floor (lava between Core lift decks): no chip.
      if (fy < floor - 1.5 || fy <= this.ground.level.lethalTop(bx)) { b.setEnabled(false); return; } // under the visible lava, not only the kill plane
      b.setEnabled(true); b.setTranslation({ x: bx, y: by }, true); b.setLinvel({ x: 0, y: 2 + this.rng() * 3 }, true); b.setAngvel((this.rng() - 0.5) * 8, true);
      this.prev[i].set(bx, by, 0);
    });
    this.live = WELL.hold + 4;
    Object.assign(_p, { x, y: y - 0.3, z: 0, bx: r * 0.9, by: 0.1, bz: 0.4, vx: 0, vy: 2.5, vz: 0, velSpread: 1, temperature: 0, brightness: 0.9, life: 2, size: 0.025, resting: false, randomAge: false });
    this.fx.burst('ash', 60, _p);
  }

  /** Detonation: the held debris is thrown out, light flares, crystal light bursts. */
  boom(x: number, y: number, r: number): void {
    for (const b of this.bodies) {
      if (!b.isEnabled()) continue;
      const p = b.translation(), dx = p.x - x, dy = p.y - y, d = Math.hypot(dx, dy) + 0.2;
      b.setLinvel({ x: (dx / d) * 14 + (this.rng() - 0.5) * 4, y: (dy / d) * 10 + 6 }, true);
    }
    this.flash = 1;
    Object.assign(_p, { x, y, z: 0, bx: 0.3, by: 0.3, bz: 0.3, vx: 0, vy: 0, vz: 0, velSpread: 9, temperature: -0.5, brightness: 40, life: 1.4, size: 0.02, resting: false, randomAge: false });
    this.fx.burst('mote', 320, _p);
    Object.assign(_p, { bx: r * 0.5, by: 0.4, velSpread: 4, temperature: 0, brightness: 0.8, life: 3, size: 0.3 });
    this.fx.burst('smoke', 12, _p);
  }

  /** Per tick: the well's pull on the debris (and gravity), motes streaming in from the rim. */
  step(dt: number, well: { x: number; y: number; t: number; r: number } | null): void {
    this.age += dt;
    this.live = Math.max(0, this.live - dt);
    this.bodies.forEach((b, i) => {
      if (!b.isEnabled()) return;
      const p = b.translation(); this.prev[i].set(p.x, p.y, this.spin[i]);
      const v = b.linvel();
      let vx = v.x, vy = v.y - GRAV * dt;
      if (well && wellPull(p.x, p.y, well.x, well.y, well.r * 1.6, this.pull)) { // debris feels it from further out
        const d = Math.hypot(well.x - p.x, well.y - p.y);
        vx += this.pull.vx * 6 * dt - vx * 3 * dt + (well.y - p.y) / (d + 0.3) * 5 * dt; // drawn in, swirling round
        vy += this.pull.vy * 6 * dt + GRAV * dt * 0.95 - vy * 3 * dt - (well.x - p.x) / (d + 0.3) * 5 * dt;
      }
      b.setLinvel({ x: vx, y: vy }, true);
      if (this.live === 0 || p.y < this.ground.killY(p.x) - 2) { b.setEnabled(false); b.setTranslation({ x: 0, y: -999 }, false); }
    });
    if (well) {
      const k = Math.min(1, well.t / WELL.hold);
      if (Math.round(this.age * 60) % 2 === 0) for (let j = 0; j < 3; j++) { // motes from the rim, falling in
        const a = this.rng() * Math.PI * 2, rr = well.r * (0.8 + 0.4 * this.rng());
        Object.assign(_p, { x: well.x + Math.cos(a) * rr, y: well.y + Math.sin(a) * rr, z: (this.rng() - 0.5) * 1.5, bx: 0.05, by: 0.05, bz: 0.05, vx: -Math.cos(a) * rr * 2.2, vy: -Math.sin(a) * rr * 2.2, vz: 0, velSpread: 0.2, temperature: -0.3 - 0.6 * k, brightness: 14 + 20 * k, life: 0.45, size: 0.012, resting: false, randomAge: false });
        this.fx.burst('mote', 4, _p);
      }
    }
  }

  /**
   * Per frame. Returns the lensing strength for post (0: none). shield: shards left orbiting (px, py).
   */
  render(alpha: number, well: { x: number; y: number; t: number; r: number } | null, dt: number, shield: number, px: number, py: number): number {
    this.flash *= Math.exp(-6 * dt);
    const k = well ? Math.min(1, well.t / WELL.hold) : 0;
    this.shown += ((well ? 1 : 0) - this.shown) * Math.min(1, dt * 14);
    const on = this.shown > 0.02 && !!well;
    this.core.visible = this.rim.visible = on;
    if (well) {
      const s = 0.25 + 0.55 * k * this.shown + 0.04 * Math.sin(this.age * 31);
      this.core.position.set(well.x, well.y, 0); this.core.scale.setScalar(s);
      this.rim.position.copy(this.core.position); this.rim.scale.setScalar(s * 1.08); this.rim.rotation.z = this.age * 4;
      this.rimMat.color.setRGB(1.4, 0.8, 3.2).multiplyScalar(1 + 2 * k);
      this.light.position.set(well.x, well.y, 0.8);
    }
    this.light.intensity = (well ? 20 + 60 * k : 0) * this.shown + 260 * this.flash;
    // Debris instances, and the shield's shards orbiting the figure.
    let n = 0;
    this.bodies.forEach((b, i) => {
      if (!b.isEnabled() || n >= N - Math.min(shield, N)) return; // the shield's shards keep their slots
      const p = b.translation(), q = this.prev[i];
      _v.set(q.x + (p.x - q.x) * alpha, q.y + (p.y - q.y) * alpha, 0);
      _q.setFromEuler(_e.set(this.spin[i] + this.age, b.rotation(), this.spin[i] * 0.5));
      _s.setScalar(this.size[i] * 2.4);
      this.debris.setMatrixAt(n++, _m.compose(_v, _q, _s));
    });
    for (let i = 0; i < shield && n < N; i++) {
      const a = this.age * 2.6 + (i / Math.max(1, shield)) * Math.PI * 2;
      _v.set(px + Math.cos(a) * 1.1, py + 0.35 + Math.sin(a * 1.7) * 0.25, Math.sin(a) * 0.9);
      _q.setFromEuler(_e.set(a, a * 1.3, 0)); _s.setScalar(0.42);
      this.debris.setMatrixAt(n++, _m.compose(_v, _q, _s));
    }
    this.debris.count = n;
    this.debris.instanceMatrix.needsUpdate = true;
    return well ? (0.012 + 0.03 * k) * this.shown : 0;
  }
}
