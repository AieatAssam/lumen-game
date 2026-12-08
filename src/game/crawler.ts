import * as THREE from 'three';
import RAPIER from '@dimforge/rapier2d-compat';
import { CRAWLER, hitCrawler, lungeLive, newCrawler, thinkCrawler, type CrawlerMode, type CrawlerState } from './combat';
import { ENEMY_GROUPS, type Physics } from './physics';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial, type CharUniforms } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import { surfaceAt } from '../world/level';
import { fbm2, valueNoise2D } from '../rng';
import type { Ground } from '../world/terrain';

// Crawler: a low, six-legged creature of ash and char with ember seams. A Rapier kinematic ball on the play plane
// carries it; a LimbRig plants its legs; springs give the body its lean, crouch and settle. Behaviour comes from
// the pure rules in combat.ts.

const R = 0.28;              // collider radius
const RIDE = 0.42;            // body height above the planted feet
const GRAV = 24;
const nearZ = 0.16, farZ = -0.16, spread = 0.5;
// Tripod gait: front-near, middle-far and back-near step together, then the other three.
const LIMBS: LimbSpec[] = [
  { ax: 0.3, ay: -0.05, z: nearZ, footZ: spread, l1: 0.38, l2: 0.5, r: 0.048, rest: 0.42, group: 0, bend: 1 },
  { ax: 0.3, ay: -0.05, z: farZ, footZ: -spread, l1: 0.38, l2: 0.5, r: 0.048, rest: 0.42, group: 1, bend: 1 },
  { ax: 0.05, ay: -0.07, z: nearZ, footZ: spread + 0.12, l1: 0.36, l2: 0.48, r: 0.044, rest: 0.1, group: 1, bend: 1 },
  { ax: 0.05, ay: -0.07, z: farZ, footZ: -spread - 0.12, l1: 0.36, l2: 0.48, r: 0.044, rest: 0.1, group: 0, bend: 1 },
  { ax: -0.22, ay: -0.05, z: nearZ, footZ: spread, l1: 0.4, l2: 0.54, r: 0.05, rest: -0.4, group: 0, bend: -1 },
  { ax: -0.22, ay: -0.05, z: farZ, footZ: -spread, l1: 0.4, l2: 0.54, r: 0.05, rest: -0.4, group: 1, bend: -1 },
];
const SEGS = LIMBS.length * 2;

/** One continuous body: abdomen, waist, thorax and head as a smooth union along x, with plates and a ridged back. */
export function bodyGeometry(): THREE.BufferGeometry {
  const blobs = [[-0.36, 0.44, 0.3], [0.1, 0.26, 0.2], [0.44, 0.17, 0.13]]; // centre, half length, radius
  const k = 0.035;
  const r = (x: number) => k * Math.log(blobs.reduce((s, [c, l, rr]) => s + Math.exp(rr * Math.sqrt(Math.max(0, 1 - ((x - c) / l) ** 2)) / k), 0));
  const pts: THREE.Vector2[] = [];
  const x0 = -0.8, x1 = 0.61, n = 72;
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    pts.push(new THREE.Vector2(i === 0 || i === n ? 0 : Math.max(0.005, r(x) - k * Math.log(3) * 0.15), x));
  }
  const g = new THREE.LatheGeometry(pts, 40);
  g.rotateZ(-Math.PI / 2); // lathe axis to +x, head forward
  g.computeVertexNormals();
  const pos = g.attributes.position as THREE.BufferAttribute, nrm = g.attributes.normal as THREE.BufferAttribute;
  const nz = valueNoise2D(0xc4a1);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const up = Math.max(0, nrm.getY(i));
    // Overlapping plates along the back (soft, rounded steps), lumpy char elsewhere, a flatter belly.
    const plate = 0.5 - 0.5 * Math.cos(((x * 7 + 0.3) % 1 + 1) % 1 * Math.PI * 2);
    const d = 0.03 * fbm2(nz, x * 5, Math.atan2(z, y) * 1.6, 3) + plate * up * up * 0.022 * (x < 0.32 ? 1 : 0.3);
    const flat = 0.82 + 0.1 * Math.tanh(y * 12); // belly flatter than the back, without a crease
    pos.setXYZ(i, x + nrm.getX(i) * d, (y + nrm.getY(i) * d) * flat, z + nrm.getZ(i) * d);
  }
  g.computeVertexNormals();
  return g;
}

const sstep = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;
const _p = spawnParams();

export interface CrawlerHit { x: number; y: number; killed: boolean }

class Crawler {
  readonly s: CrawlerState;
  readonly rig: LimbRig;
  readonly mesh: THREE.Mesh;
  readonly u: CharUniforms = { uHeat: { value: 0.4 }, uDissolve: { value: 0 }, uDissolveY: { value: 0.0 }, uBend: { value: 0 } };
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  x: number; y: number; vx = 0; vy = 0; knock = 0;
  face: number; active = true; deathT = 0; hitFlash = 0;
  private prevMode: CrawlerMode = 'patrol';
  private readonly pitch = new Spring(); private readonly ride = new Spring(RIDE); private readonly bend = new Spring();
  private readonly faceS: Spring;
  private rideY = 0; private prevRideY = 0; private prevFace = 1;
  private age = 0;

  constructor(readonly home: number, dir: number, ground: Ground, phys: Physics, surface: (x: number, y: number) => number, geo: THREE.BufferGeometry) {
    this.s = newCrawler(dir);
    this.face = dir; this.faceS = new Spring(dir); this.prevFace = dir;
    this.x = home; this.y = ground.height(home) + R;
    this.body = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.x, this.y));
    this.collider = phys.world.createCollider(RAPIER.ColliderDesc.ball(R).setCollisionGroups(ENEMY_GROUPS), this.body);
    this.rig = new LimbRig(LIMBS, surface);
    this.rideY = this.prevRideY = ground.height(home) + RIDE;
    this.rig.place(this.x, this.rideY, dir);
    this.mesh = new THREE.Mesh(geo, proceduralMaterial('char', 0.05, { roughness: 1 }, true, this.u));
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.age = home * 1.7; // breathing phase differs per crawler
  }

  step(dt: number, kcc: RAPIER.KinematicCharacterController, px: number, py: number, alive: boolean, hurt: (amount: number, fromX: number) => void, fx: Particles): void {
    const s = this.s;
    this.rig.begin();
    this.prevRideY = this.rideY; this.prevFace = this.faceS.v;
    this.age += dt;
    const want = thinkCrawler(s, dt, px - this.x, this.x - this.home, alive);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'lunge') this.vy = 4.6;
    if (entered === 'dead') this.die(fx);

    // Motion: eases toward the wanted speed (the lunge launches at once); hit knock-back decays on top.
    const accel = s.mode === 'lunge' ? 200 : s.mode === 'stagger' || s.mode === 'dead' ? 6 : 12;
    this.vx += THREE.MathUtils.clamp(want - this.vx, -accel * dt, accel * dt);
    const kx = this.knock; this.knock *= Math.exp(-7 * dt); if (Math.abs(this.knock) < 0.05) this.knock = 0;
    this.vy -= GRAV * dt;
    kcc.computeColliderMovement(this.collider, { x: (this.vx + kx) * dt, y: this.vy * dt }, undefined, ENEMY_GROUPS);
    const m = kcc.computedMovement();
    if (kcc.computedGrounded() && this.vy < 0) this.vy = 0;
    this.x += m.x; this.y += m.y;
    this.body.setNextKinematicTranslation({ x: this.x, y: this.y });

    if (lungeLive(s) && Math.abs(px - this.x) < 0.95 && Math.abs(py - (this.y + 0.25)) < 1.05) { s.lungeHit = true; hurt(1, this.x); this.vx = 0; this.knock = -s.dir * 2.5; } // recoils off the blow

    // Pose springs. Telegraph: the front rears and the back arches while it sinks onto its legs; lunge: nose down,
    // stretched; recover: sagging; stagger: thrown back; death: collapses flat.
    const tm = s.t;
    let pitchT = 0, rideT = RIDE, bendT = 0.04 * Math.sin(this.age * 2.4);
    switch (s.mode) {
      case 'notice': pitchT = 0.22 * sstep(tm, 0, 0.15); bendT = 0.1; break;
      case 'approach': pitchT = -0.05; rideT = RIDE - 0.03; break;
      case 'telegraph': pitchT = 0.38 * sstep(tm, 0, 0.3); rideT = RIDE - 0.16 * sstep(tm, 0, 0.4); bendT = 0.3 * sstep(tm, 0, 0.4); break;
      case 'lunge': pitchT = -0.28; rideT = RIDE + 0.08; bendT = -0.12; break;
      case 'recover': pitchT = -0.12; rideT = RIDE - 0.1; bendT = -0.04; break;
      case 'stagger': pitchT = 0.15; rideT = RIDE - 0.06; break;
      case 'dead': pitchT = -0.08; rideT = 0.14; bendT = -0.15; break;
    }
    if (entered === 'stagger') { this.pitch.vel += 4.5; this.ride.vel -= 1.6; }
    const pitch = this.pitch.step(pitchT, 90, 9, dt);
    const ride = this.ride.step(rideT, 120, s.mode === 'dead' ? 9 : 13, dt);
    this.u.uBend.value = this.bend.step(bendT, 80, 10, dt);
    const face = this.faceS.step(s.dir, 160, 24, dt);
    this.face = face;

    const airborne = !kcc.computedGrounded();
    this.rideY = airborne ? this.y + RIDE - R : lerp(this.rideY, this.rig.groundUnder() + ride, 1 - Math.exp(-18 * dt));
    this.rig.x = this.x; this.rig.y = this.rideY; this.rig.pitch = pitch; this.rig.face = face;
    const sp = Math.abs(this.vx + kx);
    this.rig.stepFeet(dt, this.vx + kx, THREE.MathUtils.clamp(0.3 - sp * 0.035, 0.08, 0.3), 0.08 + 0.02 * sp, 0.16 + 0.035 * sp);

    // Seams: a dim smoulder, building through the telegraph (the warning), hottest in the lunge, flaring on a hit.
    this.hitFlash *= Math.exp(-8 * dt);
    const tele = s.mode === 'telegraph' ? sstep(tm, 0, CRAWLER.telegraph) : 0;
    this.u.uHeat.value = 0.18 + 1.6 * tele * tele + (s.mode === 'lunge' ? 1.4 : 0) + this.hitFlash;

    if (s.mode === 'dead') {
      this.deathT += dt;
      this.u.uDissolve.value = 1.05 * sstep(this.deathT, 0.08, 0.95);
      this.u.uHeat.value = 3 * Math.exp(-this.deathT * 2);
      this.rig.legScale = 1 - sstep(this.deathT, 0.15, 0.75);
      // Flakes and embers shed from the dissolving body.
      if (this.deathT < 0.9 && Math.round(this.deathT * 60) % 3 === 0) {
        Object.assign(_p, { x: this.x, y: this.rideY + 0.05, z: 0, bx: 0.5, by: 0.15, bz: 0.25, vx: 0, vy: 0.8, vz: 0, velSpread: 0.6, temperature: 0, brightness: 1, life: 4, size: 0.02, resting: false, randomAge: false });
        fx.burst('ash', 24, _p);
        Object.assign(_p, { vy: 1.4, temperature: 1700, brightness: 18, life: 2.2, size: 0.01 });
        fx.burst('ember', 5, _p);
      }
      if (this.deathT > CRAWLER.deathTime) { this.active = false; this.collider.setEnabled(false); this.mesh.visible = false; }
    }
  }

  private die(fx: Particles): void {
    Object.assign(_p, { x: this.x, y: this.rideY, z: 0, bx: 0.55, by: 0.2, bz: 0.3, vx: 0, vy: 1.2, vz: 0, velSpread: 1.4, temperature: 0, brightness: 1, life: 5, size: 0.024, resting: false, randomAge: false });
    fx.burst('ash', 320, _p);
    Object.assign(_p, { vy: 1.6, velSpread: 1.1, temperature: 1800, brightness: 16, life: 2.6, size: 0.011 });
    fx.burst('ember', 55, _p);
    Object.assign(_p, { by: 0.1, vy: 0.5, velSpread: 0.3, temperature: 0, brightness: 0.9, life: 5, size: 0.35 });
    fx.burst('smoke', 10, _p);
    fx.windImpulse(this.x, this.rideY, 0, 3.5, 8);
  }

  /** Hit-stop: hold this tick's pose so render interpolation has nothing to blend. */
  freeze(): void { this.rig.begin(); this.prevRideY = this.rideY; this.prevFace = this.faceS.v; }

  /** Death glow strength, 0..1. */
  get glow(): number { return this.s.mode === 'dead' ? Math.exp(-this.deathT * 2.2) * sstep(this.deathT, 0, 0.05) : 0; }

  render(alpha: number, legs: THREE.InstancedMesh, base: number): void {
    this.rig.writeInstances(legs, base, alpha);
    const face = lerp(this.prevFace, this.face, alpha);
    const fs = Math.abs(face) < 0.05 ? 0.05 * (Math.sign(face) || 1) : face;
    const ry = lerp(this.prevRideY, this.rideY, alpha);
    this.mesh.position.set(this.rig.lerpX(alpha), ry, 0);
    this.mesh.rotation.set(0, 0, this.rig.lerpPitch(alpha) * Math.sign(fs));
    const breathe = 1 + 0.025 * Math.sin(this.age * 2.4);
    this.mesh.scale.set(fs, breathe, 1 / Math.sqrt(breathe));
  }

  strike(dmg: number, fromDir: number, id: number): number {
    const dealt = hitCrawler(this.s, dmg, fromDir, id);
    if (dealt > 0) { this.knock = fromDir * (this.s.mode === 'dead' ? 5 : 4.2); this.vy = 2.2; this.hitFlash = 2.5; }
    return dealt;
  }
}

/** All crawlers of the level: one body mesh each, every leg in one instanced draw. */
export class Crawlers {
  readonly list: Crawler[] = [];
  readonly legs: THREE.InstancedMesh;
  private readonly kcc: RAPIER.KinematicCharacterController;
  /** Strongest death glow this tick, for the shared effects light. */
  glowX = 0; glowY = 0; glow = 0;
  private hit: CrawlerHit = { x: 0, y: 0, killed: false };
  /** Streamed range of patrol centres: only these crawlers think, collide and draw (their chunks' colliders are loaded). */
  lo = -Infinity; hi = Infinity;
  private on(c: Crawler): boolean { return c.active && c.home >= this.lo && c.home <= this.hi; }

  constructor(scene: THREE.Scene, phys: Physics, ground: Ground, private readonly fx: Particles, xs: number[]) {
    const surface = (x: number, y: number) => surfaceAt(ground, x, y - RIDE);
    const geo = bodyGeometry();
    this.kcc = phys.world.createCharacterController(0.02);
    this.kcc.setMaxSlopeClimbAngle(55 * Math.PI / 180);
    this.kcc.enableSnapToGround(0.2);
    xs.forEach((x, i) => { const c = new Crawler(x, i % 2 ? 1 : -1, ground, phys, surface, geo); this.list.push(c); scene.add(c.mesh); });
    const legMat = proceduralMaterial('char', 0.03, { roughness: 1 }, true, { uHeat: { value: 0.1 }, uDissolve: { value: 0 }, uDissolveY: { value: 0 }, uBend: { value: 0 } });
    this.legs = new THREE.InstancedMesh(segmentGeometry(), legMat, Math.max(1, xs.length) * SEGS);
    this.legs.count = xs.length * SEGS;
    this.legs.frustumCulled = false;
    this.legs.castShadow = this.legs.receiveShadow = true;
    this.legs.visible = xs.length > 0;
    scene.add(this.legs);
    this.render(1);
  }

  step(dt: number, px: number, py: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    this.glow = 0;
    for (const c of this.list) {
      if (!this.on(c)) continue;
      c.step(dt, this.kcc, px, py, alive, hurt, this.fx);
      if (c.glow > this.glow) { this.glow = c.glow; this.glowX = c.x; this.glowY = c.y + 0.3; }
    }
  }

  /** Live targets for an Arc cast. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    for (const c of this.list) if (this.on(c) && c.s.mode !== 'dead') out.push({ x: c.x, y: c.y + 0.3, hit: (d, dir, id) => { if (c.strike(d, dir, id) > 0) { this.hit.x = c.x; this.hit.y = c.y + 0.3; this.hit.killed = c.s.mode === 'dead'; onHit(this.hit); } } });
  }
  freeze(): void { for (const c of this.list) if (this.on(c)) c.freeze(); }

  /**
   * A strike sweeping play-plane x from xa to xb at height y (swing or dash). Calls onHit for each crawler hit.
   * Returns the number hit.
   */
  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const lo = Math.min(xa, xb) - 0.55, hi = Math.max(xa, xb) + 0.55;
    let n = 0;
    for (const c of this.list) {
      if (!this.on(c) || c.x < lo || c.x > hi || Math.abs(c.y + 0.25 - y) > 1.25) continue;
      if (c.strike(dmg, fromDir, id) > 0) {
        n++;
        this.hit.x = c.x; this.hit.y = c.y + 0.3; this.hit.killed = c.s.mode === 'dead';
        onHit(this.hit);
      }
    }
    return n;
  }

  render(alpha: number): void {
    this.list.forEach((c, i) => {
      const on = this.on(c);
      if (c.active) c.mesh.visible = on;
      if (on) c.render(alpha, this.legs, i * SEGS);
      else for (let k = 0; k < SEGS; k++) this.legs.setMatrixAt(i * SEGS + k, ZERO);
    });
    this.legs.instanceMatrix.needsUpdate = true;
  }

  /** Benchmark: show or hide every crawler. */
  setVisible(v: boolean): void { for (const c of this.list) c.mesh.visible = v && this.on(c); this.legs.visible = v && this.list.length > 0; }
}
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);
