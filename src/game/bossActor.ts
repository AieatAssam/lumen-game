import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BOSS, bossHits, bossZones, coreOpen, coreX, hitBoss, newBoss, resetBoss, stepBoss, type Arena, type BossMode, type BossState } from './boss';
import type { CrawlerHit } from './crawler';
import { bodyGeometry } from './crawler';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial, type CharUniforms } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import { DROP, type Zone } from './hazards';

// The Cinder Warden, drawn: a hunched char carcass the size of a house on four long legs (LimbRig, planted by IK, the
// same rig as the crawler's), two arms driven by the same two-bone IK toward targets, springs on its ride height,
// pitch and hands for weight, and a molten core slung under its head that sinks within reach when it is open.
// Behaviour and hitboxes come from the pure rules in boss.ts.

const RIDE = 3.1;
const SCALE = new THREE.Vector3(3.1, 3.0, 2.5);
// Legs: a front and a back pair, splayed out of the plane; diagonal pairs step together. Two arms from the shoulders.
const LEGS: LimbSpec[] = [
  { ax: 1.0, ay: -0.5, z: 0.6, footZ: 1.5, l1: 2.0, l2: 2.3, r: 0.24, rest: 0.9, group: 0, bend: 1 },
  { ax: 1.0, ay: -0.5, z: -0.6, footZ: -1.5, l1: 2.0, l2: 2.3, r: 0.24, rest: 0.9, group: 1, bend: 1 },
  { ax: -1.3, ay: -0.4, z: 0.6, footZ: 1.5, l1: 2.1, l2: 2.4, r: 0.27, rest: -0.9, group: 1, bend: -1 },
  { ax: -1.3, ay: -0.4, z: -0.6, footZ: -1.5, l1: 2.1, l2: 2.4, r: 0.27, rest: -0.9, group: 0, bend: -1 },
];
const ARMS: LimbSpec[] = [
  { ax: 1.5, ay: -0.2, z: 0.75, footZ: 0.9, l1: 1.8, l2: 2.0, r: 0.2, rest: 0, group: 0, bend: -1 },
  { ax: 1.5, ay: -0.2, z: -0.75, footZ: -0.6, l1: 1.8, l2: 2.0, r: 0.2, rest: 0, group: 0, bend: -1 },
];
const SEGS = (LEGS.length + ARMS.length) * 2;
const sstep = THREE.MathUtils.smoothstep;
const _p = spawnParams();

/** The crawler's body, scaled up, with a crest of spines along the back for a broken, readable silhouette. */
function wardenGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [bodyGeometry()];
  for (let i = 0; i < 9; i++) {
    const x = -0.72 + i * 0.13, h = 0.1 + 0.16 * Math.sin((i / 8) * Math.PI) + (i % 2) * 0.04;
    const c = new THREE.ConeGeometry(0.055 + 0.02 * Math.sin((i / 8) * Math.PI), h, 6);
    c.translate(0, h / 2, 0); c.rotateZ(0.5 + 0.04 * i); // raked back
    c.translate(x, 0.2 + 0.08 * Math.sin(((i + 1) / 10) * Math.PI), (i % 3 - 1) * 0.05);
    parts.push(c);
  }
  return mergeGeometries(parts.map((g) => { g.deleteAttribute('uv'); return g.index ? g : g; }))!;
}

export class BossActor {
  readonly s: BossState;
  readonly mesh: THREE.Mesh;
  readonly core: THREE.Mesh;
  readonly limbs: THREE.InstancedMesh;
  // A pale moonlit rim and plate seams: its silhouette holds against the forest fog, apart from the lava seams.
  private readonly u: CharUniforms = { uHeat: { value: 0.3 }, uDissolve: { value: 0 }, uDissolveY: { value: 0.6 }, uBend: { value: 0 }, uRim: { value: new THREE.Color(0.05, 0.055, 0.075) } };
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly legs: LimbRig;
  private readonly arms: LimbRig;
  private readonly ride = new Spring(RIDE); private readonly pitch = new Spring(); private readonly bend = new Spring();
  private raining = false;
  private readonly slamFrom: ({ x: number; y: number } | undefined)[] = [];
  private readonly hands = [0, 1].map(() => ({ x: new Spring(), y: new Spring() }));
  private readonly coreS = { x: new Spring(), y: new Spring() };
  private readonly faceS = new Spring(-1);
  private bodyY = 0; private prevBodyY = 0; private prevFace = -1; private face = -1;
  private prevCore = new THREE.Vector2(); private coreP = new THREE.Vector2();
  private prevMode: BossMode = 'dormant';
  private age = 0; private hitFlash = 0; deathT = 0;
  private readonly hit: CrawlerHit = { x: 0, y: 0, killed: false };
  /** Called on the slam's impact, and once when it dies (the game adds shake, light and the aftermath). */
  onSlam?: (x: number, y: number) => void;
  onDeath?: (x: number, y: number) => void;

  constructor(scene: THREE.Scene, private readonly fx: Particles, private readonly arena: Arena & { floor: number }, readonly homeX: number, seed: number) {
    this.s = newBoss(homeX, seed);
    const floor = arena.floor;
    const surface = () => floor;
    this.legs = new LimbRig(LEGS, surface);
    this.arms = new LimbRig(ARMS, surface);
    this.mesh = new THREE.Mesh(wardenGeometry(), proceduralMaterial('char', 0.05, { roughness: 1 }, true, this.u));
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 2.2, 0.5) });
    this.core = new THREE.Mesh(new THREE.SphereGeometry(0.3, 20, 14), this.coreMat);
    const legMat = proceduralMaterial('char', 0.03, { roughness: 1 }, true, { uHeat: this.u.uHeat, uDissolve: this.u.uDissolve, uDissolveY: { value: 0 }, uBend: { value: 0 }, uRim: { value: new THREE.Color(0.012, 0.014, 0.019) } }); // thin legs: a quarter of the rim
    this.limbs = new THREE.InstancedMesh(segmentGeometry(), legMat, SEGS);
    this.limbs.frustumCulled = false;
    this.limbs.castShadow = this.limbs.receiveShadow = true;
    scene.add(this.mesh, this.core, this.limbs);
    this.place();
  }

  private place(): void {
    const f = this.arena.floor;
    this.bodyY = this.prevBodyY = f + RIDE; this.ride.v = RIDE; this.ride.vel = 0;
    this.face = this.prevFace = this.faceS.v = this.s.dir;
    this.legs.place(this.s.x, this.bodyY, this.s.dir);
    this.arms.place(this.s.x, this.bodyY, this.s.dir);
    for (const [i, h] of this.hands.entries()) { h.x.v = this.s.x + this.s.dir * (1.9 + 0.3 * i); h.y.v = f + 0.9; h.x.vel = h.y.vel = 0; }
    this.coreS.x.v = this.s.x; this.coreS.y.v = f + RIDE - 0.7;
    this.u.uDissolve.value = 0; this.deathT = 0;
    for (const o of [this.mesh, this.core, this.limbs]) o.visible = true;
    this.legs.legScale = this.arms.legScale = 1;
    this.render(1);
  }

  /** Back to sleep at full health (the player died and respawns at the arena checkpoint). */
  reset(): void { if (this.s.mode === 'dead') return; resetBoss(this.s, this.homeX); this.prevMode = 'dormant'; this.place(); }

  /** Draw only when the camera is near the arena (its limbs are one unculled instanced draw). */
  cull(camX: number): void {
    const show = Math.abs(camX - this.s.x) < 45 && !(this.dead && this.deathT > BOSS.deathTime);
    for (const o of [this.mesh, this.core, this.limbs]) o.visible = show;
  }

  get dead(): boolean { return this.s.mode === 'dead'; }
  /** The hitboxes live now and the floor they stand on: drawn as telegraphs (render/telegraph.ts) on every tier. */
  zones(): Zone[] { return bossZones(this.s, this.arena); }
  get floor(): number { return this.arena.floor; }
  /** Death glow 0..1 and where, for the shared effects light. */
  get glow(): number { return this.dead ? Math.exp(-this.deathT * 0.9) * sstep(this.deathT, 0, 0.1) : 0; }
  get glowX(): number { return this.coreP.x; }
  get glowY(): number { return this.coreP.y; }
  /** The boss is awake and fighting (music, camera). */
  get engaged(): boolean { return this.s.mode !== 'dormant' && !this.dead; }

  step(dt: number, px: number, feetY: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    const s = this.s, f = this.arena.floor;
    if (this.dead && this.deathT > BOSS.deathTime) return;
    this.legs.begin(); this.arms.begin();
    this.prevBodyY = this.bodyY; this.prevFace = this.face; this.prevCore.copy(this.coreP);
    this.age += dt;
    const x0 = s.x;
    stepBoss(s, dt, px, alive, this.arena);
    if (alive) bossHits(s, px, feetY - f, (fromX) => hurt(1, fromX), this.arena);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    this.effects(entered, dt);

    // Pose targets per mode: rear up to warn, sink onto the slam (the core comes down within reach), sag when staggered.
    const t = s.t, dir = s.dir;
    const tele = s.mode === 'slamTele' ? sstep(t, 0, BOSS.slamTele[s.phase]) : s.mode === 'sweepTele' ? sstep(t, 0, BOSS.sweepTele[s.phase]) : s.mode === 'rainTele' ? sstep(t, 0, BOSS.rainTele) : 0;
    let rideT = RIDE + 0.12 * Math.sin(this.age * 1.3), pitchT = 0.04 * Math.sin(this.age * 0.9), bendT = 0.03 * Math.sin(this.age * 1.3);
    switch (s.mode) {
      case 'dormant': rideT = RIDE - 0.9; pitchT = -0.18; bendT = 0.12; break;
      case 'wake': case 'roar': rideT = RIDE + 0.5 * sstep(t, 0, 0.6); pitchT = 0.5 * sstep(t, 0, 0.5); bendT = -0.15; break;
      case 'slamTele': rideT = RIDE + 0.45 * tele; pitchT = 0.32 * tele; bendT = -0.18 * tele; break;
      case 'slam': case 'recover': rideT = 1.55; pitchT = -0.22; bendT = 0.15; break;
      case 'sweepTele': rideT = RIDE - 0.5 * tele; pitchT = -0.12 * tele; break;
      case 'sweep': rideT = RIDE - 0.5; pitchT = -0.05; break;
      case 'rainTele': rideT = RIDE + 0.6 * tele; pitchT = 0.55 * tele; bendT = -0.25 * tele; break;
      case 'rain': rideT = RIDE + 0.2; pitchT = 0.1; break;
      case 'stagger': rideT = 1.4; pitchT = -0.3; bendT = 0.2; break;
      case 'dead': rideT = 0.7; pitchT = -0.35; bendT = 0.3; break;
    }
    const fast = s.mode === 'slam' ? 700 : s.mode === 'recover' ? 160 : 70;
    const ride = this.ride.step(rideT, fast, s.mode === 'slam' ? 30 : 11, dt);
    const pitch = this.pitch.step(pitchT, 60, 9, dt);
    this.u.uBend.value = this.bend.step(bendT, 50, 8, dt) / SCALE.x;
    this.face = this.faceS.step(dir, 30, 10, dt); // a slow, heavy turn
    this.bodyY = f + ride;
    for (const r of [this.legs, this.arms]) { r.x = s.x; r.y = this.bodyY; r.pitch = pitch; r.face = this.face; }
    const vx = (s.x - x0) / dt;
    this.legs.stepFeet(dt, vx, 0.55, 0.45, 0.9);

    // Hands: hang forward, rise over the head for a slam, crash onto its point, draw back low and sweep through,
    // reach to the sky to call the rain.
    for (let i = 0; i < 2; i++) {
      const h = this.hands[i], side = i ? 0.45 : -0.45, sw = Math.sin(this.age * 1.4 + i * 2);
      let hx = s.x + dir * (2.2 + 0.25 * sw + i * 0.3), hy = f + 0.8 + 0.25 * sw, k = 45, c = 9;
      switch (s.mode) {
        case 'dormant': hx = s.x + dir * (1.4 + i * 0.4); hy = f + 0.1; break;
        case 'wake': case 'roar': hx = s.x + dir * 0.6 + side * 4; hy = f + ride + 1.5; k = 60; break;
        case 'slamTele': hx = s.x + dir * (1.0 + tele * 0.6) + side * 0.6; hy = f + ride + 0.6 + 1.6 * tele; k = 80; break;
        case 'slam': case 'recover': hx = s.slamX + side * 0.7; hy = f + 0.05; k = s.mode === 'slam' ? 900 : 200; c = 40; break;
        case 'sweepTele': hx = s.x - dir * (0.6 + 0.8 * tele) + side * 0.4; hy = f + 0.6; k = 70; break;
        case 'sweep': hx = s.x + dir * (-1.4 + 6.4 * sstep(t, 0, BOSS.sweepLive)) + side * 0.3; hy = f + 0.5; k = 500; c = 35; break;
        case 'rainTele': hx = s.x + dir * 0.4 + side * 1.6; hy = f + ride + 2.6 * tele; k = 50; break;
        case 'rain': hx = s.x + dir * 3 + side; hy = f + ride + 0.3; k = 200; c = 25; break;
        case 'stagger': hx = s.x + dir * (1.2 + i * 0.6); hy = f + 0.05; break;
        case 'dead': hx = s.x + dir * (1.6 + i * 0.8); hy = f; k = 30; break;
      }
      // The slam is driven, not sprung: the hands come down over the telegraph's last DROP s and are on the floor when
      // the slam's hitbox goes live (hazards.ts), then stay there through it.
      const T = BOSS.slamTele[Math.min(BOSS.slamTele.length - 1, s.phase)];
      if ((s.mode === 'slamTele' && t >= T - DROP) || s.mode === 'slam') {
        if (!this.slamFrom[i]) this.slamFrom[i] = { x: h.x.v, y: h.y.v };
        const e = s.mode === 'slam' ? 1 : sstep(t, T - DROP, T), o = this.slamFrom[i]!, gx = s.slamX + side * 0.7;
        h.x.v = o.x + (gx - o.x) * e; h.y.v = o.y + (f + 0.05 - o.y) * e; h.x.vel = h.y.vel = 0;
      } else this.slamFrom[i] = undefined;
      this.arms.pin(i, h.x.step(hx, k, c, dt), Math.max(f, h.y.step(hy, k, c, dt)));
    }

    // Core: slung under the head; sinks within reach while open.
    const open = coreOpen(s);
    this.coreP.set(
      this.coreS.x.step(open ? coreX(s) : s.x + dir * 1.35, 90, 14, dt),
      this.coreS.y.step(open ? f + BOSS.coreLow + 0.3 : this.bodyY - 0.75, open ? 120 : 60, 13, dt));

    // Seams: dim while stalking, building through every telegraph (the warning), white-hot on the strike.
    this.hitFlash *= Math.exp(-7 * dt);
    const strike = s.mode === 'slam' || s.mode === 'sweep' || s.mode === 'rain' ? 2.6 : 0;
    this.u.uHeat.value = 0.35 + 0.25 * s.phase + 2.4 * tele * tele + strike + this.hitFlash;
    const pulse = 0.75 + 0.25 * Math.sin(this.age * (open ? 9 : 3));
    this.coreMat.color.setRGB(6, 2.2, 0.5).multiplyScalar((open ? 1.6 : 0.7) * pulse + this.hitFlash * 0.5);

    if (this.dead) this.dying(dt);
  }

  private effects(entered: BossMode | null, dt: number): void {
    const s = this.s, f = this.arena.floor, fx = this.fx;
    if (entered === 'slam') {
      fx.shockwave(s.slamX, f, 0, 1.6);
      Object.assign(_p, { x: s.slamX, y: f + 0.1, z: 0, bx: 0.6, by: 0.05, bz: 0.5, vx: 0, vy: 2.5, vz: 0, velSpread: 3.2, temperature: 0, brightness: 1, life: 3, size: 0.03, resting: false, randomAge: false });
      fx.burst('ash', 260, _p);
      Object.assign(_p, { vy: 3.5, velSpread: 3.5, temperature: 2600, brightness: 40, life: 1.2, size: 0.01 });
      fx.burst('spark', 90, _p);
      fx.windImpulse(s.slamX, f, 0, 6, 16);
      this.onSlam?.(s.slamX, f);
    }
    // Shockwaves: a running seam of sparks and embers along the floor.
    for (const w of s.waves) if (w.live) {
      Object.assign(_p, { x: w.x, y: f + 0.08, z: 0, bx: 0.15, by: 0.04, bz: 0.4, vx: w.dir * 1.5, vy: 2.2, vz: 0, velSpread: 0.9, temperature: 2400, brightness: 35, life: 0.45, size: 0.009, resting: false, randomAge: false });
      fx.burst('spark', 4, _p);
    }
    // Ember rain: marks smoulder on the floor while it gathers, then fire falls on them.
    if (s.mode === 'rainTele') for (const m of s.marks) {
      Object.assign(_p, { x: m, y: f + 0.05, z: 0, bx: BOSS.rainR * 0.8, by: 0.02, bz: 0.3, vx: 0, vy: 0.5 + 2 * (s.t / BOSS.rainTele), vz: 0, velSpread: 0.3, temperature: 1900, brightness: 18 + 30 * (s.t / BOSS.rainTele), life: 0.5, size: 0.01, resting: false, randomAge: false });
      fx.burst('ember', 2, _p);
    }
    // The fire leaves as the telegraph's last DROP s begin, at the speed that lands it as the rain's hitbox goes live.
    const falling = s.mode === 'rainTele' && s.t >= BOSS.rainTele - DROP;
    if (falling && !this.raining) for (const m of s.marks) {
      Object.assign(_p, { x: m, y: f + 9 * (BOSS.rainTele - s.t) + 0.2, z: 0, bx: BOSS.rainR * 0.6, by: 0.2, bz: 0.3, vx: 0, vy: -9, vz: 0, velSpread: 0.4, temperature: 3000, brightness: 50, life: 0.5, size: 0.012, resting: false, randomAge: false });
      fx.burst('spark', 50, _p);
    }
    this.raining = falling;
    if (entered === 'rain') for (const m of s.marks) fx.shockwave(m, f, 0, 0.5); // the impact
    if (entered === 'roar' || entered === 'wake') fx.windImpulse(s.x, f + 2, 0, 5, 20);
    if (entered === 'dead') {
      // The death: a burst of fire from the core, the carcass crumbling to ash over a few seconds.
      Object.assign(_p, { x: this.coreP.x, y: this.coreP.y, z: 0, bx: 0.4, by: 0.4, bz: 0.4, vx: 0, vy: 2, vz: 0, velSpread: 6, temperature: 3400, brightness: 60, life: 2.5, size: 0.012, resting: false, randomAge: false });
      fx.burst('ember', 600, _p);
      fx.burst('spark', 300, _p);
      fx.shockwave(this.coreP.x, this.coreP.y, 0, 2.5);
      fx.windImpulse(this.coreP.x, this.coreP.y, 0, 9, 30);
      this.onDeath?.(this.coreP.x, this.coreP.y);
    }
    void dt;
  }

  private dying(dt: number): void {
    const s = this.s, f = this.arena.floor;
    this.deathT += dt;
    this.u.uDissolveY.value = 0.5;
    this.u.uDissolve.value = 1.1 * sstep(this.deathT, 0.4, BOSS.deathTime - 0.3);
    this.u.uHeat.value = 3.5 * Math.exp(-this.deathT * 0.8) + 0.3;
    this.legs.legScale = this.arms.legScale = 1 - sstep(this.deathT, 0.8, BOSS.deathTime - 0.4);
    this.coreMat.color.setRGB(6, 2.6, 0.9).multiplyScalar(3 * Math.exp(-this.deathT * 1.2));
    if (Math.round(this.deathT * 60) % 2 === 0 && this.deathT < BOSS.deathTime - 0.3) {
      Object.assign(_p, { x: s.x, y: this.bodyY, z: 0, bx: 2.0, by: 0.6, bz: 0.9, vx: 0, vy: 1.0, vz: 0, velSpread: 0.8, temperature: 0, brightness: 1, life: 5, size: 0.03, resting: false, randomAge: false });
      this.fx.burst('ash', 40, _p);
      Object.assign(_p, { vy: 1.8, temperature: 1900, brightness: 22, life: 2.5, size: 0.011 });
      this.fx.burst('ember', 10, _p);
      Object.assign(_p, { y: f + 0.5, by: 0.3, vy: 0.4, velSpread: 0.3, temperature: 0, brightness: 0.9, life: 7, size: 0.6 });
      if (Math.round(this.deathT * 60) % 12 === 0) this.fx.burst('smoke', 3, _p);
    }
    if (this.deathT > BOSS.deathTime) for (const o of [this.mesh, this.core, this.limbs]) o.visible = false;
  }

  /** Hit-stop: hold this tick's pose. */
  /** The core, while open, as an Arc target. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    if (!coreOpen(this.s) || this.dead) return;
    const x = this.coreP.x, y = this.arena.floor + BOSS.coreLow + 0.3;
    out.push({ x, y, hit: (d, dir, id) => this.strike(x - 0.1, x + 0.1, y, d, dir, id, onHit) });
  }
  freeze(): void { this.legs.begin(); this.arms.begin(); this.prevBodyY = this.bodyY; this.prevFace = this.face; this.prevCore.copy(this.coreP); }

  /** A player strike from xa to xb at world height y. Calls onHit for a landed hit; returns damage dealt. */
  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const d = hitBoss(this.s, xa, xb, y - this.arena.floor, dmg, id);
    if (d > 0) {
      this.hitFlash = 2.5; this.pitch.vel += 1.2 * fromDir * this.s.dir; this.ride.vel -= 1.5;
      this.hit.x = this.coreP.x; this.hit.y = this.coreP.y; this.hit.killed = this.dead;
      onHit(this.hit);
    }
    return d;
  }

  render(alpha: number): void {
    if (!this.mesh.visible) return;
    const lerp = THREE.MathUtils.lerp;
    this.legs.writeInstances(this.limbs, 0, alpha);
    this.arms.writeInstances(this.limbs, LEGS.length * 2, alpha);
    this.limbs.instanceMatrix.needsUpdate = true;
    const face = lerp(this.prevFace, this.face, alpha), fs = Math.abs(face) < 0.08 ? 0.08 * (Math.sign(face) || 1) : face;
    this.mesh.position.set(this.legs.lerpX(alpha) - fs * 0.15, lerp(this.prevBodyY, this.bodyY, alpha), 0);
    this.mesh.rotation.set(0, 0, this.legs.lerpPitch(alpha) * Math.sign(fs));
    const breathe = 1 + 0.03 * Math.sin(this.age * 1.3);
    this.mesh.scale.set(SCALE.x * fs, SCALE.y * breathe, SCALE.z / Math.sqrt(breathe));
    this.core.position.set(lerp(this.prevCore.x, this.coreP.x, alpha), lerp(this.prevCore.y, this.coreP.y, alpha), 1.0); // in front of the belly
  }
}
