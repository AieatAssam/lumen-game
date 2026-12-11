import * as THREE from 'three';
import RAPIER from '@dimforge/rapier2d-compat';
import { FLYER, hitCrawler, newFlyer, thinkFlyer, type CrawlerMode, type FlyerState } from './combat';
import { ENEMY_GROUPS, type Physics } from './physics';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial, type CharUniforms } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import type { Ground } from '../world/terrain';
import { bodyGeometry, crestGeometry, eyeGlow, eyes, type CrawlerHit } from './crawler';

// Flyer: a drowned-city carrion thing, a slung body under two pairs of bony wings and two trailing hooks. The same
// LimbRig as the crawler; its limb ends are pinned (wing tips beat, hooks trail) instead of planted. Behaviour comes
// from thinkFlyer in combat.ts.

const R = 0.26;
// Wings: inner (near and far) and outer pairs; the tips are pinned to the beat. Hooks hang behind.
const LIMBS: LimbSpec[] = [
  { ax: 0.12, ay: 0.06, z: 0.12, footZ: 0.95, l1: 0.5, l2: 0.62, r: 0.04, rest: 0, group: 0, bend: 1 },
  { ax: 0.12, ay: 0.06, z: -0.12, footZ: -0.95, l1: 0.5, l2: 0.62, r: 0.04, rest: 0, group: 0, bend: 1 },
  { ax: -0.12, ay: 0.05, z: 0.1, footZ: 0.7, l1: 0.38, l2: 0.46, r: 0.034, rest: 0, group: 0, bend: 1 },
  { ax: -0.12, ay: 0.05, z: -0.1, footZ: -0.7, l1: 0.38, l2: 0.46, r: 0.034, rest: 0, group: 0, bend: 1 },
  { ax: -0.05, ay: -0.12, z: 0.08, footZ: 0.12, l1: 0.26, l2: 0.3, r: 0.03, rest: 0, group: 0, bend: -1 },
  { ax: -0.05, ay: -0.12, z: -0.08, footZ: -0.12, l1: 0.26, l2: 0.3, r: 0.03, rest: 0, group: 0, bend: -1 },
];
const SEGS = LIMBS.length * 2;
let CREST: THREE.BufferGeometry | undefined;
const sstep = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;
const _p = spawnParams();

class Flyer {
  readonly s: FlyerState;
  readonly rig: LimbRig;
  readonly mesh: THREE.Mesh;
  readonly u: CharUniforms = { uHeat: { value: 0.3 }, uDissolve: { value: 0 }, uDissolveY: { value: 0 }, uBend: { value: 0 } };
  readonly body: RAPIER.RigidBody;
  readonly collider: RAPIER.Collider;
  x: number; y: number; vx = 0; vy = 0; knock = 0;
  active = true; deathT = 0; hitFlash = 0; flap = 0;
  private prevMode: CrawlerMode = 'patrol';
  private readonly faceS: Spring; private readonly pitch = new Spring();
  private prevY = 0; private prevFace = 1; private face = 1;
  private readonly want = { vx: 0, vy: 0 };

  constructor(readonly home: number, dir: number, private readonly ground: Ground, phys: Physics, geo: THREE.BufferGeometry, frail = false) {
    this.s = newFlyer(dir);
    if (frail) this.s.hp = 1; // a swarm flyer: dies to one blow
    this.face = this.prevFace = dir; this.faceS = new Spring(dir);
    this.x = home; this.y = this.prevY = ground.height(home) + FLYER.hover;
    this.flap = home * 2.3;
    this.body = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.x, this.y));
    this.collider = phys.world.createCollider(RAPIER.ColliderDesc.ball(R).setCollisionGroups(ENEMY_GROUPS), this.body);
    this.rig = new LimbRig(LIMBS, () => this.y);
    this.rig.place(this.x, this.y, dir);
    this.mesh = new THREE.Mesh(geo, proceduralMaterial('char', 0.05, { roughness: 0.9 }, true, this.u));
    this.mesh.castShadow = true;
    const crest = new THREE.Mesh(CREST ??= crestGeometry('flyer'), this.mesh.material); crest.castShadow = true; this.mesh.add(crest);
    this.eyes = eyes(0.55, 0.06); this.mesh.add(this.eyes);
  }
  private readonly eyes: THREE.Mesh;

  step(dt: number, kcc: RAPIER.KinematicCharacterController, px: number, py: number, alive: boolean, hurt: (amount: number, fromX: number) => void, fx: Particles): void {
    const s = this.s;
    this.rig.begin(); this.prevY = this.y; this.prevFace = this.face;
    const above = this.y - this.ground.height(this.x);
    thinkFlyer(s, dt, px - this.x, py - this.y, this.x - this.home, above, alive, this.want);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'dead') this.burst(fx, 1);
    const k = s.mode === 'lunge' ? 1 : 1 - Math.exp(-5 * dt);
    this.vx += (this.want.vx - this.vx) * k; this.vy += (this.want.vy - this.vy) * k;
    const kx = this.knock; this.knock *= Math.exp(-6 * dt);
    if (s.mode === 'dead') this.vy -= 14 * dt;
    kcc.computeColliderMovement(this.collider, { x: (this.vx + kx) * dt, y: this.vy * dt }, undefined, ENEMY_GROUPS);
    const m = kcc.computedMovement();
    this.x += m.x; this.y += m.y;
    this.body.setNextKinematicTranslation({ x: this.x, y: this.y });
    if (s.mode === 'lunge' && !s.lungeHit && Math.abs(px - this.x) < 0.8 && Math.abs(py - this.y) < 0.9) { s.lungeHit = true; hurt(1, this.x); this.knock = -s.ax * 3; }

    // Wingbeat: slow in the hover, a fast thrash in the telegraph, wings swept back in the dive.
    const rate = s.mode === 'telegraph' ? 16 : s.mode === 'lunge' ? 0 : s.mode === 'dead' ? 4 : 7.5 + Math.abs(this.vy) * 0.8;
    this.flap += dt * rate;
    this.face = this.faceS.step(s.dir, 140, 22, dt);
    const fs = Math.sign(this.face) || 1;
    const pitch = this.pitch.step(s.mode === 'lunge' ? Math.atan2(s.ay, Math.abs(s.ax)) * 0.8 : s.mode === 'telegraph' ? 0.45 : -this.vx * fs * 0.04, 80, 10, dt);
    Object.assign(this.rig, { x: this.x, y: this.y, pitch, face: this.face });
    const beat = Math.sin(this.flap), dive = s.mode === 'lunge';
    for (let i = 0; i < 4; i++) {
      const outer = i < 2, span = outer ? 1.0 : 0.78, lag = outer ? 0 : 0.6;
      const b = Math.sin(this.flap - lag);
      const tx = dive ? -0.9 * span : (outer ? 0.05 : -0.25) - 0.15 * b;
      const ty = dive ? 0.25 : 0.25 + 0.75 * span * b * (s.mode === 'dead' ? 0.3 : 1);
      this.rig.pin(i, this.x + fs * tx, this.y + ty);
    }
    for (let i = 4; i < 6; i++) this.rig.pin(i, this.x - fs * (0.35 + 0.1 * Math.abs(this.vx)), this.y - 0.5 + 0.05 * beat);

    this.hitFlash *= Math.exp(-8 * dt);
    const tele = s.mode === 'telegraph' ? sstep(s.t, 0, FLYER.telegraph) : 0;
    this.u.uHeat.value = 0.2 + 1.8 * tele * tele + (dive ? 1.4 : 0) + this.hitFlash;
    eyeGlow(this.eyes, tele, dive, this.hitFlash);
    if (s.mode === 'dead') {
      this.deathT += dt;
      this.u.uDissolve.value = 1.05 * sstep(this.deathT, 0.1, 1.0);
      this.rig.legScale = 1 - sstep(this.deathT, 0.15, 0.8);
      this.eyes.scale.setScalar(Math.max(0.001, 1 - sstep(this.deathT, 0.02, 0.2)));
      if (this.deathT > FLYER.deathTime) { this.active = false; this.collider.setEnabled(false); this.mesh.visible = false; }
    }
  }

  private burst(fx: Particles, k: number): void {
    Object.assign(_p, { x: this.x, y: this.y, z: 0, bx: 0.5, by: 0.3, bz: 0.4, vx: 0, vy: 0.6, vz: 0, velSpread: 1.3, temperature: 0, brightness: 1, life: 4, size: 0.022, resting: false, randomAge: false });
    fx.burst('ash', Math.round(220 * k), _p);
    Object.assign(_p, { vy: 1.2, temperature: 1800, brightness: 16, life: 2.2, size: 0.011 });
    fx.burst('ember', Math.round(40 * k), _p);
  }

  freeze(): void { this.rig.begin(); this.prevY = this.y; this.prevFace = this.face; }
  get glow(): number { return this.s.mode === 'dead' ? Math.exp(-this.deathT * 2.2) : 0; }

  render(alpha: number, legs: THREE.InstancedMesh, base: number): void {
    this.rig.writeInstances(legs, base, alpha);
    const f = lerp(this.prevFace, this.face, alpha), fs = Math.abs(f) < 0.05 ? 0.05 * (Math.sign(f) || 1) : f;
    this.mesh.position.set(this.rig.lerpX(alpha), lerp(this.prevY, this.y, alpha), 0);
    this.mesh.rotation.set(0, 0, this.rig.lerpPitch(alpha) * Math.sign(fs));
    this.mesh.scale.set(fs * 0.62, 0.62, 0.62);
  }

  strike(dmg: number, fromDir: number, id: number): number {
    const dealt = hitCrawler(this.s, dmg, fromDir, id);
    if (dealt > 0) { this.knock = fromDir * 4.5; this.vy = 1.5; this.hitFlash = 2.5; }
    return dealt;
  }
}

/** All flyers of the level: one body mesh each, every wing and hook in one instanced draw. */
export class Flyers {
  readonly list: Flyer[] = [];
  readonly limbs: THREE.InstancedMesh;
  private readonly kcc: RAPIER.KinematicCharacterController;
  glowX = 0; glowY = 0; glow = 0;
  private hit: CrawlerHit = { x: 0, y: 0, killed: false };
  lo = -Infinity; hi = Infinity;
  private on(f: Flyer): boolean { return f.active && f.home >= this.lo && f.home <= this.hi; }

  constructor(scene: THREE.Scene, phys: Physics, ground: Ground, private readonly fx: Particles, xs: number[], swarm: number[] = []) {
    const geo = bodyGeometry();
    this.kcc = phys.world.createCharacterController(0.02);
    const n0 = xs.length; xs = [...xs, ...swarm];
    xs.forEach((x, i) => { const f = new Flyer(x, i % 2 ? 1 : -1, ground, phys, geo, i >= n0); this.list.push(f); scene.add(f.mesh); });
    const mat = proceduralMaterial('char', 0.03, { roughness: 1 }, true, { uHeat: { value: 0.1 }, uDissolve: { value: 0 }, uDissolveY: { value: 0 }, uBend: { value: 0 } });
    this.limbs = new THREE.InstancedMesh(segmentGeometry(), mat, Math.max(1, xs.length) * SEGS);
    this.limbs.count = xs.length * SEGS;
    this.limbs.frustumCulled = false;
    this.limbs.castShadow = true;
    this.limbs.visible = xs.length > 0;
    scene.add(this.limbs);
    this.render(1);
  }

  step(dt: number, px: number, py: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    this.glow = 0;
    for (const f of this.list) {
      if (!this.on(f)) continue;
      f.step(dt, this.kcc, px, py, alive, hurt, this.fx);
      if (f.glow > this.glow) { this.glow = f.glow; this.glowX = f.x; this.glowY = f.y; }
    }
  }
  /** Live targets for an Arc cast. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    for (const c of this.list) if (this.on(c) && c.s.mode !== 'dead') out.push({ x: c.x, y: c.y, hit: (d, dir, id) => { if (c.strike(d, dir, id) > 0) { this.hit.x = c.x; this.hit.y = c.y; this.hit.killed = c.s.mode === 'dead'; onHit(this.hit); } } });
  }
  freeze(): void { for (const f of this.list) if (this.on(f)) f.freeze(); }

  /** Gravity Well: each live flyer the well grabs is dragged along (vx, vy) and held reeling. */
  held(grab: (x: number, y: number, hold: (vx: number, vy: number) => void) => void): void {
    for (const f of this.list) if (this.on(f) && f.s.mode !== 'dead') grab(f.x, f.y, (vx, vy) => { f.vx = vx; f.vy = vy; f.knock = 0; f.s.mode = 'stagger'; f.s.t = 0; });
  }
  /** A strike sweeping x from xa to xb at height y; flyers are tall targets, a jump reaches them. */
  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const lo = Math.min(xa, xb) - 0.6, hi = Math.max(xa, xb) + 0.6;
    let n = 0;
    for (const f of this.list) {
      if (!this.on(f) || f.x < lo || f.x > hi || Math.abs(f.y - y) > 1.2) continue;
      if (f.strike(dmg, fromDir, id) > 0) { n++; this.hit.x = f.x; this.hit.y = f.y; this.hit.killed = f.s.mode === 'dead'; onHit(this.hit); }
    }
    return n;
  }

  /** Only the streamed ones are posed, packed at the front of the instance buffer; the draw and the upload cover
   * just those (offscreen ones cost nothing however long the level or dense New Game Plus makes the list). */
  render(alpha: number): void {
    let n = 0;
    for (const f of this.list) {
      const on = this.on(f);
      if (f.active) f.mesh.visible = on;
      if (on) f.render(alpha, this.limbs, n++ * SEGS);
    }
    this.limbs.count = n * SEGS;
    const m = this.limbs.instanceMatrix;
    m.clearUpdateRanges(); m.addUpdateRange(0, n * SEGS * 16); m.needsUpdate = true;
  }
}
