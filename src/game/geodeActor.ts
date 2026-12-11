import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { GEODE, geodeHeartY, geodeHits, geodeZones, geodeOpen, hitGeode, newGeode, resetGeode, stepGeode, type GeodeMode, type GeodeState } from './geode';
import type { Arena } from './boss';
import type { CrawlerHit } from './crawler';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import { crystalCluster } from '../world/caverns';
import { fbm2, mulberry32, valueNoise2D } from '../rng';
import type { Zone } from './hazards';

// The Geode, drawn: one heavy body of cave stone (a displaced lathe: haunch, barrel, hump, low head), a ridge of
// crystal clusters along its back, four short pillar legs on a LimbRig. The heart is a faceted crystal that sinks into
// the chest when closed, glows low at the chest while it is stunned, and rises on its reared back while it sings.
// Falling shards and the rolling rings of its song are drawn here too. Rules and hitboxes: geode.ts.

const RIDE = 1.85;
const LEGS: LimbSpec[] = [
  { ax: 1.0, ay: -0.55, z: 0.7, footZ: 1.0, l1: 1.05, l2: 1.2, r: 0.32, rest: 0.5, group: 0, bend: 1 },
  { ax: 1.0, ay: -0.55, z: -0.7, footZ: -1.0, l1: 1.05, l2: 1.2, r: 0.32, rest: 0.5, group: 1, bend: 1 },
  { ax: -1.05, ay: -0.5, z: 0.75, footZ: 1.05, l1: 1.1, l2: 1.2, r: 0.36, rest: -0.4, group: 1, bend: -1 },
  { ax: -1.05, ay: -0.5, z: -0.75, footZ: -1.05, l1: 1.1, l2: 1.2, r: 0.36, rest: -0.4, group: 0, bend: -1 },
];
const SEGS = LEGS.length * 2;
const sstep = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;
const _p = spawnParams();

/** The body: a smooth union of haunch, barrel, shoulder hump and head along x, displaced and hunched. */
function geodeBody(): THREE.BufferGeometry {
  const blobs = [[-1.15, 1.1, 1.15], [0.1, 1.35, 1.4], [0.95, 0.85, 1.25], [2.05, 0.6, 0.62]];
  const k = 0.12;
  const r = (x: number) => k * Math.log(blobs.reduce((s, [c, l, rr]) => s + Math.exp(rr * Math.sqrt(Math.max(0, 1 - ((x - c) / l) ** 2)) / k), 0));
  const pts: THREE.Vector2[] = [];
  const x0 = -2.25, x1 = 2.65, n = 90;
  for (let i = 0; i <= n; i++) { const x = x0 + ((x1 - x0) * i) / n; const cap = Math.sqrt(Math.max(0, Math.min(1, (x - x0) / 0.45, (x1 - x) / 0.3))); pts.push(new THREE.Vector2(i === 0 || i === n ? 0 : Math.max(0.01, (r(x) - k * Math.log(4) * 0.5) * cap), x)); }
  const g = new THREE.LatheGeometry(pts, 56);
  g.rotateZ(-Math.PI / 2);
  g.computeVertexNormals();
  const pos = g.attributes.position as THREE.BufferAttribute, nrm = g.attributes.normal as THREE.BufferAttribute;
  const nz = valueNoise2D(0x6e0de);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const up = Math.max(0, nrm.getY(i));
    const d = 0.16 * fbm2(nz, x * 1.3, Math.atan2(z, y) * 1.4, 4) + 0.05 * fbm2(nz, x * 5, Math.atan2(z, y) * 5, 3);
    x += nrm.getX(i) * d; y += nrm.getY(i) * d; z += nrm.getZ(i) * d;
    y += up * 0.45 * Math.exp(-(((x - 0.6) / 0.9) ** 2)); // the hump over the shoulders
    y -= 0.55 * sstep(x, 1.2, 2.4);                       // the head hangs low
    y *= 0.86 + 0.08 * Math.tanh(y * 3);                 // flatter belly
    pos.setXYZ(i, x, y, z * 0.82);
  }
  g.computeVertexNormals();
  return g;
}

/** The ridge: crystal clusters along the back, biggest over the hump, leaning back. */
function ridge(): THREE.BufferGeometry {
  const rng = mulberry32(0x9e0d), parts: THREE.BufferGeometry[] = [];
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < 9; i++) {
    const x = -1.7 + i * 0.36, big = 0.55 + 0.9 * Math.exp(-(((x - 0.4) / 1.0) ** 2));
    const g = crystalCluster(rng, 4 + (i % 3), big, 1);
    e.set((rng() - 0.5) * 0.5, rng() * 6.28, 0.35 + (rng() - 0.5) * 0.3); q.setFromEuler(e);
    m.compose(new THREE.Vector3(x, 1.15 + 0.45 * Math.exp(-(((x - 0.6) / 0.9) ** 2)) - 0.12 * (x > 1.1 ? 1 : 0), (rng() - 0.5) * 0.5), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    parts.push(g);
  }
  // Horns: a crystal crown thrust forward off the brow, and two tusks under the jaw.
  for (const [x, y, z, rz, size, n] of [[2.15, 0.05, 0, -1.05, 1.1, 5], [2.35, -0.55, 0.3, -1.6, 0.55, 2], [2.35, -0.55, -0.3, -1.6, 0.55, 2]]) {
    const g = crystalCluster(rng, n, size, 1);
    e.set(0, 0, rz); q.setFromEuler(e);
    m.compose(new THREE.Vector3(x, y, z), q, new THREE.Vector3(1, 1, 1));
    g.applyMatrix4(m);
    parts.push(g);
  }
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  return g;
}

export class GeodeActor {
  readonly s: GeodeState;
  readonly mesh: THREE.Mesh;
  readonly heart: THREE.Mesh;
  readonly legs: THREE.InstancedMesh;
  private readonly crest: THREE.Mesh;
  private readonly crestMat: THREE.MeshStandardMaterial;
  private readonly heartMat: THREE.MeshBasicMaterial;
  private readonly shards: THREE.Mesh[] = [];
  private readonly rings: THREE.Mesh[] = [];
  private readonly rig: LimbRig;
  private readonly pitch = new Spring(); private readonly ride = new Spring(RIDE); private readonly faceS = new Spring(-1);
  private readonly heartS = { x: new Spring(), y: new Spring() };
  private heartP = new THREE.Vector2(); private prevHeart = new THREE.Vector2();
  private bodyY = 0; private prevBodyY = 0; private face = -1; private prevFace = -1;
  private prevMode: GeodeMode = 'dormant';
  private age = 0; private hitFlash = 0; deathT = 0;
  private readonly hit: CrawlerHit = { x: 0, y: 0, killed: false };
  onSlam?: (x: number, y: number) => void;
  onDeath?: (x: number, y: number) => void;

  constructor(scene: THREE.Scene, private readonly fx: Particles, private readonly arena: Arena & { floor: number }, readonly homeX: number, seed: number) {
    this.s = newGeode(homeX, seed);
    this.rig = new LimbRig(LEGS, () => arena.floor);
    const stone = proceduralMaterial('cave', 0.06, { roughness: 0.9 }, true);
    // Pass: the crest's light leaks through the body. Branching seams of violet glow (brighter toward the crest, in
    // object space so they ride the body) and a cold rim where the hide turns from the eye: the bulk reads as a
    // faceted, lit-from-within mass rather than a dark lump.
    const base = stone.onBeforeCompile.bind(stone);
    stone.onBeforeCompile = (sh, r) => {
      base(sh, r);
      sh.fragmentShader = sh.fragmentShader.replace('totalEmissiveRadiance += lEmit;', `totalEmissiveRadiance += lEmit;
        {
          vec3 q = vLWorld;
          float w1 = abs(sin(q.x * 2.3 + sin(q.y * 3.1 + q.z * 1.7) * 1.6 + q.z * 0.9));
          float w2 = abs(sin(q.y * 2.9 - q.x * 1.3 + sin(q.x * 4.1 - q.z * 2.2) * 1.2));
          float seam = pow(1.0 - smoothstep(0.0, 0.22, w1), 3.0) + 0.6 * pow(1.0 - smoothstep(0.0, 0.16, w2), 3.0); // soft-edged, fading off the line
          float up = smoothstep(-0.4, 1.4, q.y);
          float rim = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
          totalEmissiveRadiance += vec3(0.42, 0.26, 1.2) * (seam * (0.12 + 0.7 * up) + rim * 0.4);
        }`);
    };
    stone.customProgramCacheKey = () => 'lumen-geode-body';
    this.mesh = new THREE.Mesh(geodeBody(), stone);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.crestMat = new THREE.MeshStandardMaterial({ color: 0x5a46b8, emissive: 0x7a5cff, emissiveIntensity: 0.5, roughness: 0.12, metalness: 0.1, flatShading: true });
    // Pass: light inside the crystals. Each flat facet glows by how squarely it faces the eye (so neighbouring facets
    // differ and the cut reads), with a bright rim where the crystal thins at its silhouette.
    this.crestMat.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float facing = saturate(dot(normal, normalize(vViewPosition)));
        totalEmissiveRadiance += vec3(0.55, 0.4, 1.4) * (pow(facing, 4.0) * 0.9 + pow(1.0 - facing, 3.0) * 0.6);`);
    };
    this.crest = new THREE.Mesh(ridge(), this.crestMat);
    this.crest.castShadow = true;
    this.mesh.add(this.crest);
    this.heartMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 3, 5) });
    this.heart = new THREE.Mesh(new THREE.OctahedronGeometry(0.42, 0), this.heartMat);
    this.heart.scale.set(0.8, 1.3, 0.8);
    const legMat = proceduralMaterial('cave', 0.05, { roughness: 0.9 }, true);
    this.legs = new THREE.InstancedMesh(segmentGeometry(), legMat, SEGS);
    this.legs.frustumCulled = false;
    this.legs.castShadow = true;
    const shardGeo = crystalCluster(mulberry32(0x5d), 3, 1.6, -1);
    for (let i = 0; i < 4; i++) { const m = new THREE.Mesh(shardGeo, this.crestMat); m.visible = false; m.castShadow = true; this.shards.push(m); scene.add(m); }
    const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.9, 1.6, 3.2), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 2; i++) { const m = new THREE.Mesh(new THREE.TorusGeometry(0.55, 0.05, 6, 24, Math.PI), ringMat); m.rotation.y = Math.PI / 2; m.visible = false; this.rings.push(m); scene.add(m); }
    scene.add(this.mesh, this.heart, this.legs);
    this.place();
  }

  private place(): void {
    const f = this.arena.floor;
    this.bodyY = this.prevBodyY = f + RIDE; this.ride.v = RIDE;
    this.face = this.prevFace = this.faceS.v = this.s.dir;
    this.rig.place(this.s.x, this.bodyY, this.s.dir);
    this.heartS.x.v = this.s.x; this.heartS.y.v = f + RIDE;
    this.heartP.set(this.s.x, f + RIDE); this.prevHeart.copy(this.heartP);
    this.deathT = 0; this.rig.legScale = 1;
    for (const o of [this.mesh, this.heart, this.legs]) o.visible = true;
    this.mesh.scale.setScalar(1);
    this.render(1);
  }

  reset(): void { if (this.s.mode === 'dead') return; resetGeode(this.s, this.homeX); this.prevMode = 'dormant'; this.place(); }
  cull(camX: number): void {
    const show = Math.abs(camX - this.s.x) < 50 && !(this.dead && this.deathT > GEODE.deathTime);
    for (const o of [this.mesh, this.heart, this.legs]) o.visible = show;
  }
  get dead(): boolean { return this.s.mode === 'dead'; }
  /** The hitboxes live now and the floor they stand on: drawn as telegraphs (render/telegraph.ts) on every tier. */
  zones(): Zone[] { return geodeZones(this.s, this.arena); }
  get floor(): number { return this.arena.floor; }
  get glow(): number { return this.dead ? Math.exp(-this.deathT * 0.9) * sstep(this.deathT, 0, 0.1) : 0; }
  get glowX(): number { return this.heartP.x; }
  get glowY(): number { return this.heartP.y; }
  get engaged(): boolean { return this.s.mode !== 'dormant' && !this.dead; }

  step(dt: number, px: number, feetY: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    const s = this.s, f = this.arena.floor;
    if (this.dead && this.deathT > GEODE.deathTime) return;
    this.rig.begin();
    this.prevBodyY = this.bodyY; this.prevHeart.copy(this.heartP); this.prevFace = this.face;
    this.age += dt;
    stepGeode(s, dt, px, alive, this.arena);
    if (alive) geodeHits(s, px, feetY - f, (fromX) => hurt(1, fromX), this.arena);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'stunned') { this.dust(s.x + s.dir * 1.8, 2.2); this.onSlam?.(s.x + s.dir * 1.8, f); }
    if (entered === 'fall') { for (const m of s.marks) this.dust(m, 0.8); this.onSlam?.(s.marks[0] ?? s.x, f); }
    if (entered === 'sing') this.onSlam?.(s.x, f + 2);
    if (entered === 'dead') { this.shatter(); this.onDeath?.(this.heartP.x, this.heartP.y); }

    // Pose: rears to telegraph a charge, head down through it, ploughed into the floor when stunned, reared high to
    // sing (the heart on top), sagging in a stagger, collapsing in death.
    const t = s.t;
    let pitchT = 0.03 * Math.sin(this.age * 0.8), rideT = RIDE + 0.05 * Math.sin(this.age * 1.3);
    switch (s.mode) {
      case 'dormant': rideT = RIDE - 0.7; pitchT = -0.12; break;
      case 'wake': case 'roar': pitchT = 0.35 * sstep(t, 0, 0.6); rideT = RIDE + 0.4; break;
      case 'chargeTele': pitchT = 0.28 * sstep(t, 0, 0.4) + 0.03 * Math.sin(this.age * 40); rideT = RIDE - 0.3; break;
      case 'charge': pitchT = -0.2; rideT = RIDE - 0.15; break;
      case 'stunned': pitchT = -0.38; rideT = RIDE - 0.75; break;
      case 'fallTele': pitchT = 0.15 + 0.05 * Math.sin(this.age * 30); rideT = RIDE + 0.2; break;
      case 'singTele': case 'sing': pitchT = 0.55 * sstep(s.mode === 'sing' ? 1 : t, 0, 0.6); rideT = RIDE + 1.05; break;
      case 'stagger': pitchT = -0.2; rideT = RIDE - 0.5; break;
      case 'dead': pitchT = -0.25; rideT = 0.9; break;
    }
    if (s.phase >= 2 && (s.mode === 'stunned' || s.mode === 'stagger')) { pitchT = 0.5; rideT = RIDE + 1.0; } // reared: guards low
    this.face = this.faceS.step(s.dir, 30, 10, dt);
    const pitch = this.pitch.step(pitchT, 60, 10, dt);
    this.bodyY = f + this.ride.step(rideT, 50, s.mode === 'stunned' ? 6 : 11, dt);
    Object.assign(this.rig, { x: s.x, y: this.bodyY, pitch, face: Math.abs(this.face) < 0.05 ? 0.05 : this.face });
    const sp = s.mode === 'charge' ? GEODE.chargeSpeed : s.mode === 'stalk' ? GEODE.speed : 0;
    this.rig.stepFeet(dt, s.dir * sp, s.mode === 'charge' ? 0.12 : 0.3, 0.25, 0.9);
    if (s.mode === 'charge' && Math.round(this.age * 60) % 3 === 0) this.dust(s.x - s.dir * 0.8, 0.5);

    // Heart: inside the chest when closed; low at the chest when stunned; on the reared back while it sings.
    const open = geodeOpen(s), hy = geodeHeartY(s);
    this.heartP.set(this.heartS.x.step(s.x + (open ? 0 : s.dir * 0.4), 90, 18, dt), this.heartS.y.step(open ? f + hy : this.bodyY + 0.2, 90, 18, dt));
    this.hitFlash *= Math.exp(-7 * dt);
    const tele = s.mode === 'chargeTele' || s.mode === 'fallTele' || s.mode === 'singTele' ? sstep(t, 0, 0.8) : 0;
    const pulse = open ? 1.8 + 0.6 * Math.sin(this.age * 9) : 0.25;
    this.heartMat.color.setRGB(1.6, 2.6, 5).multiplyScalar(pulse + this.hitFlash);
    this.crestMat.emissiveIntensity = 0.45 + 2.5 * tele + (s.mode === 'sing' ? 2.2 + Math.sin(this.age * 14) : 0) + 2 * this.hitFlash;

    // Shards: hang shaking over their marks through the telegraph, drop, lie and sink.
    this.shards.forEach((m, i) => {
      const x = s.marks[i];
      const on = x !== undefined && (s.mode === 'fallTele' || s.mode === 'fall' || (s.mode === 'stalk' && s.t < 0.9 && this.prevShard));
      m.visible = !!on;
      if (!on) return;
      const drop = s.mode === 'fallTele' ? 9 - 0.6 * sstep(t, 0, GEODE.fallTele[s.phase]) : s.mode === 'fall' ? lerp(8.4, 1.3, sstep(t, 0, GEODE.fallLive)) : 1.3 - 1.6 * sstep(t, 0.2, 0.9);
      m.position.set(x + (s.mode === 'fallTele' ? 0.04 * Math.sin(this.age * 50 + i) : 0), f + drop, 0);
      if (s.mode === 'fallTele' && Math.round(this.age * 60) % 4 === i) {
        Object.assign(_p, { x, y: f + 0.05, z: 0, bx: 0.5, by: 0.02, bz: 0.4, vx: 0, vy: 0.6, vz: 0, velSpread: 0.3, temperature: -0.3, brightness: 10, life: 0.8, size: 0.012, resting: false, randomAge: false });
        this.fx.burst('mote', 4, _p); // the mark glows where it will fall
      }
    });
    this.prevShard = s.mode === 'fall' || (this.prevShard && s.mode === 'stalk');

    // Rings of its song along the floor.
    const singing = s.mode === 'sing' || s.mode === 'stagger';
    this.rings.forEach((m, i) => {
      const x = s.rings[i];
      m.visible = singing && x > this.arena.x0 && x < this.arena.x1;
      if (!m.visible) return;
      const k = 1 + 0.15 * Math.sin(this.age * 30 + i);
      m.position.set(x, f, 0); m.scale.set(k, k * 1.2, k);
    });
    if (s.mode === 'dead') this.dying(dt);
  }
  private prevShard = false;

  private dust(x: number, k: number): void {
    Object.assign(_p, { x, y: this.arena.floor + 0.1, z: 0, bx: 0.7 * k, by: 0.1, bz: 0.7, vx: 0, vy: 1.2 * k, vz: 0, velSpread: 1.3, temperature: 0, brightness: 0.8, life: 3, size: 0.3, resting: false, randomAge: false });
    this.fx.burst('smoke', Math.round(8 * k), _p);
    Object.assign(_p, { by: 0.2, vy: 3 * k, velSpread: 2, brightness: 1, life: 3, size: 0.025 });
    this.fx.burst('ash', Math.round(70 * k), _p);
  }

  private shatter(): void {
    Object.assign(_p, { x: this.s.x, y: this.bodyY + 0.8, z: 0, bx: 2.0, by: 0.8, bz: 0.8, vx: 0, vy: 3, vz: 0, velSpread: 3.5, temperature: -0.6, brightness: 30, life: 3, size: 0.025, resting: false, randomAge: false });
    this.fx.burst('mote', 500, _p);
    this.dust(this.s.x, 3);
  }

  private dying(dt: number): void {
    this.deathT += dt;
    const k = 1 - sstep(this.deathT, 1.2, GEODE.deathTime - 0.2);
    this.rig.legScale = Math.max(0.01, 1 - sstep(this.deathT, 0.4, 1.6));
    this.mesh.scale.setScalar(Math.max(0.01, 0.4 + 0.6 * k));
    this.crestMat.emissiveIntensity = 6 * Math.exp(-this.deathT * 0.8);
    this.heartMat.color.setRGB(2, 3.5, 6).multiplyScalar(4 * Math.exp(-this.deathT * 1.2));
    if (this.deathT < GEODE.deathTime - 0.5 && Math.round(this.deathT * 60) % 4 === 0) {
      Object.assign(_p, { x: this.s.x, y: this.bodyY, z: 0, bx: 1.6, by: 0.8, bz: 0.7, vx: 0, vy: 1, vz: 0, velSpread: 1.5, temperature: -0.8, brightness: 22, life: 2, size: 0.02, resting: false, randomAge: false });
      this.fx.burst('mote', 30, _p);
    }
    if (this.deathT > GEODE.deathTime) for (const o of [this.mesh, this.heart, this.legs]) o.visible = false;
  }

  /** The heart, while open, as an Arc target (the only way to reach it when high). */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    if (!geodeOpen(this.s) || this.dead) return;
    const x = this.s.x, y = this.arena.floor + geodeHeartY(this.s);
    out.push({ x, y, hit: (d, dir, id) => this.strike(x - 0.1, x + 0.1, y, d, dir, id, onHit) });
  }
  freeze(): void { this.rig.begin(); this.prevBodyY = this.bodyY; this.prevHeart.copy(this.heartP); this.prevFace = this.face; }

  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const d = hitGeode(this.s, xa, xb, y - this.arena.floor, dmg, id);
    if (d > 0) { this.hitFlash = 2.5; this.hit.x = this.heartP.x; this.hit.y = this.heartP.y; this.hit.killed = this.dead; onHit(this.hit); }
    void fromDir;
    return d;
  }

  render(alpha: number): void {
    if (!this.mesh.visible) return;
    this.rig.writeInstances(this.legs, 0, alpha);
    this.legs.instanceMatrix.needsUpdate = true;
    const face = lerp(this.prevFace, this.face, alpha), fs = Math.abs(face) < 0.05 ? 0.05 * (Math.sign(face) || 1) : face;
    this.mesh.position.set(this.rig.lerpX(alpha), lerp(this.prevBodyY, this.bodyY, alpha), 0);
    this.mesh.rotation.set(0, 0, this.rig.lerpPitch(alpha) * Math.sign(fs));
    const breathe = 1 + 0.02 * Math.sin(this.age * 1.1);
    this.mesh.scale.x = fs * Math.abs(this.mesh.scale.y) * breathe;
    this.heart.position.set(lerp(this.prevHeart.x, this.heartP.x, alpha), lerp(this.prevHeart.y, this.heartP.y, alpha), 0.9);
    this.heart.rotation.y = this.age * 1.5;
  }
}
