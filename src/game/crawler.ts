import * as THREE from 'three';
import { runtime } from '../render/quality';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import RAPIER from '@dimforge/rapier2d-compat';
import { PRESSURE, CRAWLER, STRIDER, crawlerRules, guarded, hitCrawler, lungeLive, newCrawler, thinkCrawler, type CrawlerKind, type CrawlerMode, type CrawlerState } from './combat';
import { CHAR_FOOT } from './controller';
import { ENEMY_GROUPS, type Physics } from './physics';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial, type CharUniforms } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import { surfaceAt } from '../world/level';
import { fbm2, valueNoise2D } from '../rng';
import type { Ground } from '../world/terrain';
import { warn, zone, struckBy, type Zone } from './hazards';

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
/** Shardback: the same rig scaled up, under a crystal carapace. */
const SK = 1.45;
const SHARD_LIMBS: LimbSpec[] = LIMBS.map((l) => ({ ...l, ax: l.ax * SK, ay: l.ay * SK, z: l.z * SK, footZ: l.footZ * SK, l1: l.l1 * SK, l2: l.l2 * SK, r: l.r * 1.3 }));

/** Crystal spines along a Shardback's back: hex shards leaning back, longest over the thorax. */
function spineGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const nz = valueNoise2D(0x5a4d);
  for (let i = 0; i < 11; i++) {
    const x = -0.62 + i * 0.11, side = (i % 3) - 1;
    const len = 0.22 + 0.28 * Math.sin(Math.PI * (i + 1) / 12) + 0.08 * nz(i * 3.1, 0.5);
    const g = new THREE.ConeGeometry(0.06 + 0.03 * Math.sin(i), len, 6, 1);
    g.translate(0, len / 2, 0);
    g.rotateX(side * 0.35); g.rotateZ(0.5 + 0.15 * nz(i, 2.2));
    g.translate(x, 0.16 + 0.12 * Math.sin(Math.PI * (x + 0.8) / 1.4), side * 0.08);
    parts.push(g.toNonIndexed());
  }
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3); let o = 0;
  for (const g of parts) { pos.set(g.attributes.position.array as Float32Array, o); o += g.attributes.position.array.length; }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.computeVertexNormals(); // flat facets
  return out;
}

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
/** Silhouette detail on the plain body (it read as a bean on sticks): for a crawler, hooked mandibles, swept antennae
 * and a row of spurs down the back; for a flyer, a hooked beak, a frill of head spines and barbs off the tail. */
export function crestGeometry(kind: 'crawler' | 'flyer'): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const spike = (len: number, r: number, x: number, y: number, z: number, rz: number, rx = 0) => {
    const g = new THREE.ConeGeometry(r, len, 5, 1); g.translate(0, len / 2, 0); g.rotateX(rx); g.rotateZ(rz); g.translate(x, y, z); parts.push(g.toNonIndexed());
  };
  if (kind === 'crawler') {
    for (const z of [-1, 1]) {
      spike(0.2, 0.035, 0.56, -0.06, z * 0.07, -2.0, z * 0.25); // mandible, hooked forward and down
      spike(0.1, 0.02, 0.69, -0.12, z * 0.08, -2.9, -z * 0.5); // its curled tip
      spike(0.5, 0.012, 0.55, 0.1, z * 0.06, 0.55, z * 0.35); // antenna swept back over the head
    }
    for (let i = 0; i < 6; i++) { const x = -0.66 + i * 0.16; spike(0.1 + 0.07 * Math.sin(Math.PI * (i + 0.5) / 6), 0.035, x, x < -0.06 ? 0.26 - 0.18 * ((x + 0.36) / 0.44) ** 2 : 0.18, 0, 0.7); }
  } else {
    spike(0.24, 0.045, 0.58, -0.02, 0, -2.2); // beak, hooked down
    spike(0.1, 0.025, 0.72, -0.17, 0, -3.0);
    for (let i = 0; i < 3; i++) spike(0.22 - 0.04 * i, 0.025, 0.48 - 0.07 * i, 0.1, (i - 1) * 0.05, 1.0 + 0.2 * i, (i - 1) * 0.4); // head frill
    for (const z of [-1, 1]) spike(0.3, 0.03, -0.78, 0, z * 0.05, 1.9, z * 0.5); // tail barbs
  }
  let n = 0; for (const g of parts) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3); let o = 0;
  for (const g of parts) { pos.set(g.attributes.position.array as Float32Array, o); o += g.attributes.position.array.length; }
  const out = new THREE.BufferGeometry(); out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.computeVertexNormals();
  return out;
}
let EYES: THREE.BufferGeometry | undefined;
/** Two small eyes at the head that kindle with the telegraph, the same ember colour as the seams. */
export function eyes(x: number, y: number): THREE.Mesh {
  const m = new THREE.Mesh(EYES ??= (() => { const a = new THREE.SphereGeometry(0.032, 8, 6).translate(0, 0, -0.075), b = new THREE.SphereGeometry(0.032, 8, 6).translate(0, 0, 0.075); return mergeGeometries([a, b])!; })(), new THREE.MeshBasicMaterial({ color: 0xff7a30 }));
  m.position.set(x, y, 0);
  return m;
}
/** The eye glow for a heat level: a dim ember at rest, bright through the windup, white-hot in the attack. */
export function eyeGlow(m: THREE.Mesh, tele: number, attack: boolean, flash: number): void {
  (m.material as THREE.MeshBasicMaterial).color.setRGB(1, 0.42, 0.14).multiplyScalar(2.2 + 14 * tele * tele + (attack ? 10 : 0) + 3 * flash);
}
/** Stormstrider: a small body high on stilt legs (long shins, knees well above the body). */
const STRIDE_LIMBS: LimbSpec[] = LIMBS.map((l) => ({ ...l, footZ: l.footZ * 1.5, l1: l.l1 * 1.55, l2: l.l2 * 1.9, r: l.r * 0.8 }));
const STRIDE_K = 1.05, STRIDE_RIDE = 1.15;
/** Its lightning rod: a leaning iron mast with a crossbar and a bright tip, rooted in the thorax. */
function rodGeometry(): THREE.BufferGeometry {
  const parts = [new THREE.CylinderGeometry(0.03, 0.05, 0.9, 6).translate(0, 0.45, 0), new THREE.CylinderGeometry(0.012, 0.012, 0.36, 4).rotateX(Math.PI / 2).translate(0, 0.62, 0),
    new THREE.CylinderGeometry(0.01, 0.01, 0.22, 4).rotateX(Math.PI / 2).translate(0, 0.78, 0)];
  const out = new THREE.BufferGeometry(); let n = 0;
  const nonIdx = parts.map((g) => g.toNonIndexed()); for (const g of nonIdx) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3); let o = 0;
  for (const g of nonIdx) { pos.set(g.attributes.position.array as Float32Array, o); o += g.attributes.position.array.length; }
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3)); out.computeVertexNormals();
  out.rotateZ(0.35); out.translate(0.12, 0.12, 0);
  return out;
}
const SWARM_K = 0.62;
const SWARM_LIMBS: LimbSpec[] = LIMBS.map((l) => ({ ...l, ax: l.ax * SWARM_K, ay: l.ay * SWARM_K, z: l.z * SWARM_K, footZ: l.footZ * SWARM_K, l1: l.l1 * SWARM_K, l2: l.l2 * SWARM_K, r: l.r * 0.8 }));

let SPINES: THREE.BufferGeometry | undefined;
let ROD: THREE.BufferGeometry | undefined;
let CREST: THREE.BufferGeometry | undefined;
let TIP: THREE.BufferGeometry | undefined;
const sstep = THREE.MathUtils.smoothstep;
const lerp = THREE.MathUtils.lerp;
const _p = spawnParams();
const _v = new THREE.Vector3();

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
  private readonly pitch = new Spring(); private readonly ride: Spring; private readonly bend = new Spring();
  private readonly faceS: Spring;
  private rideY = 0; private prevRideY = 0; private prevFace = 1;
  private age = 0;
  private readonly k: number; private readonly RIDE: number;
  spines?: THREE.Mesh; glint = 0; eyes?: THREE.Mesh;
  rod?: THREE.Mesh; tip?: THREE.Mesh; charge = 0; shockT = 9; /** The landed shock's zone: hit and drawn from this one zone. */ shockZ: Zone | null = null; shockLive = 0;

  private eyeX = 0.56; private eyeY = 0.05;
  bare(): void { for (const ch of [...this.mesh.children]) this.mesh.remove(ch); (this.eyes?.material as THREE.Material | undefined)?.dispose(); this.eyes = undefined; } // the eye material is its own; geometry is shared
  constructor(readonly home: number, dir: number, ground: Ground, phys: Physics, surface: (x: number, y: number) => number, geo: THREE.BufferGeometry, readonly kind: CrawlerKind, mats: { spine: THREE.Material; rod: THREE.Material; tip: THREE.Material }) {
    this.s = newCrawler(dir, kind);
    const spineMat = kind === 'shard' ? mats.spine : undefined;
    this.k = kind === 'shard' ? SK : kind === 'strider' ? STRIDE_K : kind === 'swarm' ? SWARM_K : 1;
    this.RIDE = kind === 'strider' ? STRIDE_RIDE : RIDE * this.k; this.ride = new Spring(this.RIDE);
    this.face = dir; this.faceS = new Spring(dir); this.prevFace = dir;
    this.x = home; this.y = ground.height(home) + R;
    this.body = phys.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(this.x, this.y));
    this.collider = phys.world.createCollider(RAPIER.ColliderDesc.ball(R).setCollisionGroups(ENEMY_GROUPS), this.body);
    this.rig = new LimbRig(kind === 'shard' ? SHARD_LIMBS : kind === 'strider' ? STRIDE_LIMBS : kind === 'swarm' ? SWARM_LIMBS : LIMBS, surface);
    this.rideY = this.prevRideY = ground.height(home) + this.RIDE;
    this.rig.place(this.x, this.rideY, dir);
    this.mesh = new THREE.Mesh(geo, proceduralMaterial('char', 0.05, { roughness: 1 }, true, this.u));
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    if (spineMat) { this.spines = new THREE.Mesh(SPINES ??= spineGeometry(), spineMat); this.spines.castShadow = true; this.mesh.add(this.spines); }
    // Every kind wears the crawler's tell: two ember eyes that heat through the windup and go white in the attack, so
    // a shard, a strider or one of a swarm reads its threat the same way. The swarm's small bodies take the crest too
    // (a ridged back: a silhouette, not a dark lump); the shard's spines and the strider's rod are their own.
    // Not on Low for the swarm: packs of twenty and more would add two draws each (+14 % a frame in the Peaks).
    const dress = kind !== 'swarm' || runtime.tier !== 'low';
    if (kind === 'crawler' || (kind === 'swarm' && dress)) { const crest = new THREE.Mesh(CREST ??= crestGeometry('crawler'), this.mesh.material); crest.castShadow = kind === 'crawler'; this.mesh.add(crest); }
    this.eyeX = kind === 'shard' ? 0.68 : 0.56; this.eyeY = kind === 'crawler' || kind === 'swarm' ? 0.05 : 0.1;
    if (dress) { this.eyes = eyes(this.eyeX, this.eyeY); this.mesh.add(this.eyes); }
    if (kind === 'strider') {
      this.rod = new THREE.Mesh(ROD ??= rodGeometry(), mats.rod); this.rod.castShadow = true; this.mesh.add(this.rod);
      this.tip = new THREE.Mesh(TIP ??= new THREE.OctahedronGeometry(0.06, 0), (mats.tip as THREE.MeshBasicMaterial).clone());
      this.tip.position.set(0.12 - Math.sin(0.35) * 0.92, 0.12 + Math.cos(0.35) * 0.92, 0);
      this.mesh.add(this.tip);
    }
    this.age = home * 1.7; // breathing phase differs per crawler
  }

  step(dt: number, kcc: RAPIER.KinematicCharacterController, px: number, py: number, grounded: boolean, alive: boolean, hurt: (amount: number, fromX: number) => void, fx: Particles): void {
    const s = this.s;
    this.rig.begin();
    this.prevRideY = this.rideY; this.prevFace = this.faceS.v;
    this.age += dt;
    const want = thinkCrawler(s, dt, px - this.x, this.x - this.home, alive);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'lunge') this.vy = this.kind === 'strider' ? STRIDER.leap : 4.6;
    if (s.shock) { // the pounce lands: the rod discharges into the ground
      this.shockT = 0; this.charge = 0;
      const z = this.shockZ = zone(this.x, STRIDER.shock, 0.8, this.x); this.shockLive = 0.2; // drawn on the tick it lands and a moment after
      if (alive && grounded && px > z.x0 && px < z.x1 && Math.abs(py - CHAR_FOOT - (this.y - R)) < z.h) hurt(1, this.x);
      Object.assign(_p, { x: this.x, y: this.y - R + 0.05, z: 0, bx: STRIDER.shock, by: 0.05, bz: 0.4, vx: 0, vy: 1.8, vz: 0, velSpread: 2.2, temperature: -0.9, brightness: 30, life: 0.7, size: 0.014, resting: false, randomAge: false });
      fx.burst('mote', 140, _p);
      fx.windImpulse(this.x, this.y, 0, STRIDER.shock + 1, 10);
    }
    this.shockT += dt; if ((this.shockLive -= dt) <= 0) this.shockZ = null;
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

    if (lungeLive(s) && Math.abs(px - this.x) < 0.95 * this.k && Math.abs(py - (this.y + 0.25)) < 1.05 * this.k) { s.lungeHit = true; hurt(1, this.x); this.vx = 0; this.knock = -s.dir * 2.5; } // recoils off the blow

    // Pose springs. Telegraph: the front rears and the back arches while it sinks onto its legs; lunge: nose down,
    // stretched; recover: sagging; stagger: thrown back; death: collapses flat.
    const tm = s.t, RIDE = this.RIDE;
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
    if (this.eyes) this.eyes.position.y = this.eyeY - this.u.uBend.value * this.eyeX * this.eyeX; // the body's bend (y -= bend x^2) at the eyes
    const face = this.faceS.step(s.dir, 160, 24, dt);
    this.face = face;

    const airborne = !kcc.computedGrounded();
    this.rideY = airborne ? this.y + this.RIDE - R : lerp(this.rideY, this.rig.groundUnder() + ride, 1 - Math.exp(-18 * dt));
    this.rig.x = this.x; this.rig.y = this.rideY; this.rig.pitch = pitch; this.rig.face = face;
    const sp = Math.abs(this.vx + kx);
    this.rig.stepFeet(dt, this.vx + kx, THREE.MathUtils.clamp(0.3 - sp * 0.035, 0.08, 0.3), 0.08 + 0.02 * sp, 0.16 + 0.035 * sp);

    // Seams: a dim smoulder, building through the telegraph (the warning), hottest in the lunge, flaring on a hit.
    this.hitFlash *= Math.exp(-8 * dt);
    const tele = s.mode === 'telegraph' ? sstep(tm, 0, crawlerRules(s.kind).telegraph) : 0;
    this.u.uHeat.value = 0.18 + 1.6 * tele * tele + (s.mode === 'lunge' ? 1.4 : 0) + this.hitFlash;
    this.glint *= Math.exp(-10 * dt);
    if (this.tip) { // the rod charges through the telegraph, crackles through the leap, spent on landing
      this.charge = s.mode === 'telegraph' ? tele : s.mode === 'lunge' ? 1 : this.charge * Math.exp(-3 * dt);
      const flick = 0.75 + 0.25 * Math.sin(this.age * 91) * Math.sin(this.age * 37);
      (this.tip.material as THREE.MeshBasicMaterial).color.setRGB(0.5, 0.65, 1).multiplyScalar(0.6 + 40 * this.charge * flick + 60 * Math.exp(-this.shockT * 9));
      this.tip.scale.setScalar(1 + 1.5 * this.charge * flick);
      if (this.charge > 0.3 && Math.round(this.age * 60) % 4 === 0) {
        const tw = this.tip.getWorldPosition(_v);
        Object.assign(_p, { x: tw.x, y: tw.y, z: tw.z, bx: 0.05, by: 0.05, bz: 0.05, vx: 0, vy: 0.6, vz: 0, velSpread: 1.6, temperature: -0.9, brightness: 26 * this.charge, life: 0.35, size: 0.01, resting: false, randomAge: false });
        fx.burst('mote', 6, _p);
      }
    }
    if (this.eyes) eyeGlow(this.eyes, tele, s.mode === 'lunge', this.hitFlash);
    if (this.spines) (this.spines.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.6 + 6 * tele * tele + (s.mode === 'lunge' ? 4 : 0) + 8 * this.glint;

    if (s.mode === 'dead') {
      this.deathT += dt;
      this.u.uDissolve.value = 1.05 * sstep(this.deathT, 0.08, 0.95);
      this.u.uHeat.value = 3 * Math.exp(-this.deathT * 2);
      this.rig.legScale = 1 - sstep(this.deathT, 0.15, 0.75);
      this.spines?.scale.setScalar(Math.max(0.001, 1 - sstep(this.deathT, 0.02, 0.35)));
      this.tip?.scale.setScalar(Math.max(0.001, 1 - sstep(this.deathT, 0.02, 0.2)));
      this.eyes?.scale.setScalar(Math.max(0.001, 1 - sstep(this.deathT, 0.02, 0.2)));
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
    if (this.spines) { // the carapace shatters into crystal light
      Object.assign(_p, { by: 0.3, vy: 2.2, velSpread: 2.4, temperature: -0.6, brightness: 24, life: 2.4, size: 0.02 });
      fx.burst('mote', 90, _p);
    }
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
    this.mesh.scale.set(fs * this.k, breathe * this.k, this.k / Math.sqrt(breathe));
  }

  strike(dmg: number, fromDir: number, id: number, pierce = false): number {
    if (this.s.mode !== 'dead' && !struckBy(this.s, id) && guarded(this.s, fromDir, pierce)) { this.glint = 1; this.knock = fromDir * 1.2; }
    const dealt = hitCrawler(this.s, dmg, fromDir, id, pierce);
    if (dealt > 0) { this.knock = fromDir * (this.s.mode === 'dead' ? 5 : 4.2); this.vy = 2.2; this.hitFlash = 2.5; }
    return dealt;
  }
}

/** All crawlers of the level: one body mesh each, every leg in one instanced draw. */
export class Crawlers {
  readonly list: Crawler[] = [];
  /** A live step down to Low: the swarm sheds its crest and eyes, as a Low load never gives them. */
  bare(): void { for (const c of this.list) if (c.kind === 'swarm') c.bare(); }
  /** Striders winding up or leaping: where the discharge can land (the leap's reach plus the shock), from the first
   * tick of the windup, with the floor it stands on. Drawn as telegraphs on every tier. */
  zones(): { z: Zone; floor: number }[] {
    const o: { z: Zone; floor: number }[] = [];
    for (const c of this.list) if (c.kind === 'strider' && c.active && (c.s.mode === 'telegraph' || c.s.mode === 'lunge')) {
      const reach = STRIDER.lungeSpeed * STRIDER.lunge + STRIDER.shock;
      const d = c.s.dir; o.push({ z: warn(c.x - STRIDER.shock * d, c.x + reach * d, 0.8), floor: c.y - R });
    }
    for (const c of this.list) if (c.shockZ && c.active) o.push({ z: c.shockZ, floor: c.y - R });
    return o;
  }
  readonly legs: THREE.InstancedMesh;
  private readonly kcc: RAPIER.KinematicCharacterController;
  /** Strongest death glow this tick, for the shared effects light. */
  glowX = 0; glowY = 0; glow = 0;
  private hit: CrawlerHit = { x: 0, y: 0, killed: false };
  /** Streamed range of patrol centres: only these crawlers think, collide and draw (their chunks' colliders are loaded). */
  lo = -Infinity; hi = Infinity;
  private on(c: Crawler): boolean { return c.active && c.home >= this.lo && c.home <= this.hi; }

  constructor(scene: THREE.Scene, phys: Physics, ground: Ground, private readonly fx: Particles, xs: number[], shards: number[] = [], striders: number[] = [], swarm: number[] = []) {
    const surface = (x: number, y: number) => surfaceAt(ground, x, y - RIDE);
    const geo = bodyGeometry();
    this.kcc = phys.world.createCharacterController(0.02);
    this.kcc.setMaxSlopeClimbAngle(55 * Math.PI / 180);
    this.kcc.enableSnapToGround(0.2);
    const mats = {
      spine: new THREE.MeshStandardMaterial({ color: 0x6a4cc8, emissive: 0x7a5cff, emissiveIntensity: 0.6, roughness: 0.15, metalness: 0.1, flatShading: true }),
      rod: new THREE.MeshStandardMaterial({ color: 0x9aa2b0, roughness: 0.35, metalness: 0.9 }),
      tip: new THREE.MeshBasicMaterial({ color: 0xa0c0ff, toneMapped: false }),
    };
    const all: [number, CrawlerKind][] = [...xs.map((x) => [x, 'crawler'] as [number, CrawlerKind]), ...shards.map((x) => [x, 'shard'] as [number, CrawlerKind]),
      ...striders.map((x) => [x, 'strider'] as [number, CrawlerKind]), ...swarm.map((x) => [x, 'swarm'] as [number, CrawlerKind])];
    xs = all.map(([x]) => x);
    all.forEach(([x, kind], i) => { const c = new Crawler(x, i % 2 ? 1 : -1, ground, phys, surface, geo, kind, mats); this.list.push(c); scene.add(c.mesh); });
    const legMat = proceduralMaterial('char', 0.03, { roughness: 1 }, true, { uHeat: { value: 0.1 }, uDissolve: { value: 0 }, uDissolveY: { value: 0 }, uBend: { value: 0 } });
    this.legs = new THREE.InstancedMesh(segmentGeometry(), legMat, Math.max(1, xs.length) * SEGS);
    this.legs.count = xs.length * SEGS;
    this.legs.frustumCulled = false;
    this.legs.castShadow = this.legs.receiveShadow = true;
    this.legs.visible = xs.length > 0;
    scene.add(this.legs);
    this.render(1);
  }

  step(dt: number, px: number, py: number, alive: boolean, hurt: (amount: number, fromX: number) => void, grounded = true, pressed = false): void {
    this.glow = 0;
    for (const c of this.list) {
      if (!this.on(c)) continue;
      if (pressed && c.s.mode === 'patrol' && Math.abs(c.x - px) < PRESSURE.range) c.s.mode = 'notice'; // standing still: it comes
      c.step(dt, this.kcc, px, py, grounded, alive, hurt, this.fx);
      if (c.glow > this.glow) { this.glow = c.glow; this.glowX = c.x; this.glowY = c.y + 0.3; }
    }
  }

  /** Live targets for an Arc cast. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    for (const c of this.list) if (this.on(c) && c.s.mode !== 'dead') out.push({ x: c.x, y: c.y + 0.3, hit: (d, dir, id) => { if (c.strike(d, dir, id, true) > 0) { this.hit.x = c.x; this.hit.y = c.y + 0.3; this.hit.killed = c.s.mode === 'dead'; onHit(this.hit); } } });
  }
  freeze(): void { for (const c of this.list) if (this.on(c)) c.freeze(); }
  /** Gravity Well: each live crawler the well grabs is dragged along (vx, vy) and held reeling. */
  held(grab: (x: number, y: number, hold: (vx: number, vy: number) => void) => void): void {
    for (const c of this.list) if (this.on(c) && c.s.mode !== 'dead') grab(c.x, c.y + 0.3, (vx, vy) => { c.knock = vx; c.vy = vy + 0.4; c.s.mode = 'stagger'; c.s.t = 0; });
  }

  /**
   * A strike sweeping play-plane x from xa to xb at height y (swing or dash). Calls onHit for each crawler hit.
   * Returns the number hit.
   */
  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void, pierce = false): number {
    const lo = Math.min(xa, xb) - 0.55, hi = Math.max(xa, xb) + 0.55;
    let n = 0;
    for (const c of this.list) {
      if (!this.on(c) || c.x < lo || c.x > hi || Math.abs(c.y + 0.25 - y) > 1.25) continue;
      if (c.strike(dmg, fromDir, id, pierce) > 0) {
        n++;
        this.hit.x = c.x; this.hit.y = c.y + 0.3; this.hit.killed = c.s.mode === 'dead';
        onHit(this.hit);
      }
    }
    return n;
  }

  /** Only the streamed ones are posed, packed at the front of the instance buffer; the draw and the upload cover
   * just those (offscreen ones cost nothing however long the level or dense New Game Plus makes the list). */
  render(alpha: number): void {
    let n = 0;
    for (const c of this.list) {
      const on = this.on(c);
      if (c.active) c.mesh.visible = on;
      if (on) c.render(alpha, this.legs, n++ * SEGS);
    }
    this.legs.count = n * SEGS;
    const m = this.legs.instanceMatrix;
    m.clearUpdateRanges(); m.addUpdateRange(0, n * SEGS * 16); m.needsUpdate = true;
  }

  /** Benchmark: show or hide every crawler. */
  setVisible(v: boolean): void { for (const c of this.list) c.mesh.visible = v && this.on(c); this.legs.visible = v && this.list.length > 0; }
}
