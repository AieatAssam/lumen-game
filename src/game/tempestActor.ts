import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { TEMPEST, hitTempest, newTempest, resetTempest, stepTempest, tempestHeartY, tempestHits, tempestZones, tempestOpen, wellTempest, type TempestMode, type TempestState } from './tempest';
import type { Arena } from './boss';
import type { CrawlerHit } from './crawler';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import { ArcBolts } from '../render/arc';
import { fbm2, valueNoise2D } from '../rng';
import type { Zone } from './hazards';

// The Tempest, drawn: a storm-hawk the size of a house. A keeled body of iron-grey plumage (a displaced lathe: tail,
// breast, neck, hooked head), a lightning rod of a crest, two great wings of overlapping slate feathers that beat
// round the body's long axis (raised, they tower over the arena: the silhouette), and two taloned legs on a LimbRig
// that hang under it in the air and grip the snow when it is down. The heart is a caged spark under the breastbone.
// Its bolts and rolling lightning are drawn here too. Rules and hitboxes: tempest.ts.

const LEGS: LimbSpec[] = [
  { ax: 0.15, ay: -0.55, z: 0.45, footZ: 0.6, l1: 0.8, l2: 0.9, r: 0.12, rest: 0.25, group: 0, bend: -1 },
  { ax: 0.15, ay: -0.55, z: -0.45, footZ: -0.6, l1: 0.8, l2: 0.9, r: 0.12, rest: 0.25, group: 1, bend: -1 },
];
const SEGS = LEGS.length * 2;
const sstep = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;
const _p = spawnParams();

/** Body: tail, breast, neck and head as one smooth union along x, keeled below, head hooked down into a beak. */
function hawkBody(): THREE.BufferGeometry {
  const blobs = [[-1.9, 0.9, 0.35], [-0.6, 1.0, 0.95], [0.5, 0.75, 0.8], [1.35, 0.4, 0.42], [1.85, 0.35, 0.36]];
  const k = 0.1;
  const r = (x: number) => k * Math.log(blobs.reduce((s, [c, l, rr]) => s + Math.exp(rr * Math.sqrt(Math.max(0, 1 - ((x - c) / l) ** 2)) / k), 0));
  const pts: THREE.Vector2[] = [];
  const x0 = -2.8, x1 = 2.35, n = 80;
  for (let i = 0; i <= n; i++) { const x = x0 + ((x1 - x0) * i) / n; const cap = Math.sqrt(Math.max(0, Math.min(1, (x - x0) / 0.3, (x1 - x) / 0.15))); pts.push(new THREE.Vector2(i === 0 || i === n ? 0 : Math.max(0.01, (r(x) - k * Math.log(5) * 0.5) * cap), x)); }
  const g = new THREE.LatheGeometry(pts, 40);
  g.rotateZ(-Math.PI / 2);
  const pos = g.attributes.position as THREE.BufferAttribute;
  const nz = valueNoise2D(0x7e3b);
  for (let i = 0; i < pos.count; i++) {
    let x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const a = Math.atan2(z, y);
    y -= 0.25 * Math.max(0, -Math.cos(a)) * Math.exp(-(((x + 0.4) / 1.1) ** 2)); // the keel
    y += 0.35 * sstep(x, 0.6, 1.4) - 0.5 * sstep(x, 1.9, 2.35) * (1 + y);     // neck up, beak hooking down
    y += 0.2 * sstep(-x, 1.8, 2.8);                                            // tail lifted
    const d = 0.05 * fbm2(nz, x * 3, a * 2, 3) + 0.03 * Math.abs(Math.sin(x * 14 + a * 3)); // feather ruffle
    pos.setXYZ(i, x, y + d, z * (x < -1.6 ? 0.45 + 0.9 * sstep(-x, 1.6, 2.8) : 0.85) + d * Math.sign(z));
  }
  g.computeVertexNormals();
  return g;
}

/** One wing (extending along +z): an arm of covert feathers and a fan of long primaries, layered slate plates. */
function wingGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const nz = valueNoise2D(0x31a);
  const feather = (len: number, w: number) => {
    const s = new THREE.Shape();
    s.moveTo(0, -w / 2); s.quadraticCurveTo(len * 0.6, -w * 0.6, len, 0); s.quadraticCurveTo(len * 0.6, w * 0.55, 0, w / 2); s.lineTo(0, -w / 2);
    return new THREE.ExtrudeGeometry(s, { depth: 0.05, bevelEnabled: false, curveSegments: 4 });
  };
  // Primaries fan from the wrist (z 3.2); secondaries along the arm. Feather length runs along -x (trailing), then
  // each is turned to its fan angle and laid in the wing's plane (x, z).
  for (let i = 0; i < 18; i++) {
    const prim = i >= 10, u = prim ? (i - 10) / 7 : i / 9;
    const len = prim ? 2.6 + 1.2 * Math.sin(u * Math.PI * 0.8) : 1.7 + 0.5 * u;
    const g = feather(len, prim ? 0.42 : 0.5);
    g.rotateZ(Math.PI); // trails backwards
    g.rotateX(Math.PI / 2); // into the wing plane
    const ang = prim ? -0.15 - 1.25 * u : -0.05 * u;
    g.rotateY(ang);
    g.translate(prim ? 0.15 : 0.35 - 0.1 * u, 0.02 * i + 0.04 * nz(i, 1), prim ? 3.2 : 0.35 + 2.9 * u);
    parts.push(g.toNonIndexed());
  }
  // The arm: a thick leading edge of coverts.
  const arm = new THREE.CylinderGeometry(0.16, 0.26, 3.4, 7);
  arm.rotateX(Math.PI / 2); arm.scale(1.6, 0.7, 1); arm.translate(0.25, 0.05, 1.7);
  parts.push(arm.toNonIndexed());
  for (const g of parts) { g.deleteAttribute('uv'); g.deleteAttribute('normal'); }
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  return g;
}

/** The crest: a rod of iron rising off the head, two crossbars, the tip a point of light. */
function crestGeometry(): THREE.BufferGeometry {
  const parts = [new THREE.CylinderGeometry(0.03, 0.07, 1.8, 6).translate(0, 0.9, 0),
    new THREE.CylinderGeometry(0.02, 0.02, 0.6, 4).rotateX(Math.PI / 2).translate(0, 1.1, 0),
    new THREE.CylinderGeometry(0.02, 0.02, 0.36, 4).rotateX(Math.PI / 2).translate(0, 1.45, 0)].map((g) => { g.deleteAttribute('uv'); return g.toNonIndexed(); });
  const g = mergeGeometries(parts)!;
  g.rotateZ(-0.55); g.translate(1.75, 0.35, 0);
  g.computeVertexNormals();
  return g;
}
const CREST_TIP = new THREE.Vector3(1.75 + Math.sin(0.55) * 1.8, 0.35 + Math.cos(0.55) * 1.8, 0);

export class TempestActor {
  readonly s: TempestState;
  readonly mesh: THREE.Mesh;
  readonly heart: THREE.Mesh;
  readonly legs: THREE.InstancedMesh;
  private readonly wings: THREE.Group[] = [];
  private readonly tip: THREE.Mesh;
  private readonly tipMat: THREE.MeshBasicMaterial;
  private readonly heartMat: THREE.MeshBasicMaterial;
  private readonly balls: THREE.Mesh[] = [];
  private readonly marks: THREE.Mesh[] = [];
  private readonly bolts: ArcBolts;
  private readonly rig: LimbRig;
  private readonly pitch = new Spring(); private readonly faceS = new Spring(-1); private readonly beat = new Spring();
  private heartP = new THREE.Vector2(); private prevHeart = new THREE.Vector2();
  private bodyY = 0; private prevBodyY = 0; private face = -1; private prevFace = -1;
  private wingA = 0; private prevWingA = 0; private flapPh = 0;
  private prevMode: TempestMode = 'dormant';
  private age = 0; private hitFlash = 0; deathT = 0;
  private readonly hit: CrawlerHit = { x: 0, y: 0, killed: false };
  onSlam?: (x: number, y: number) => void;
  onDeath?: (x: number, y: number) => void;
  private readonly uTime = { value: 0 };
  private readonly cageMat = new THREE.LineBasicMaterial({ color: new THREE.Color(1.2, 2.2, 4.5), toneMapped: false });
  private readonly sparkMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(8, 8, 9), toneMapped: false });
  /** A bolt of its calling struck the floor at x (the frame loop flashes the sky and plays thunder). */
  onBolt?: (x: number) => void;

  constructor(scene: THREE.Scene, private readonly fx: Particles, private readonly arena: Arena & { floor: number }, readonly homeX: number, seed: number) {
    this.s = newTempest(homeX, seed);
    this.rig = new LimbRig(LEGS, () => (this.grounded ? arena.floor : this.bodyY - 2.1));
    // Storm-dark plumage, smooth-shaded and barely metallic: faceted metal caught the sky facet by facet, a checkerboard.
    // Pass: darker slate with a blue cast, a cold rim of storm light on the silhouette, and faint charge shimmering
    // in bands along the feathers (world-space stripes drifting with time), so it is not a grey paper cut-out.
    const plumage = stormPlumage(new THREE.MeshStandardMaterial({ color: 0x2c3342, roughness: 0.62, metalness: 0.15 }), this.uTime);
    const iron = new THREE.MeshStandardMaterial({ color: 0x8a92a0, roughness: 0.35, metalness: 0.9 });
    this.mesh = new THREE.Mesh(hawkBody(), plumage);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    const crest = new THREE.Mesh(crestGeometry(), iron); crest.castShadow = true; this.mesh.add(crest);
    this.tipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 1.3, 2), toneMapped: false });
    this.tip = new THREE.Mesh(new THREE.OctahedronGeometry(0.11, 0), this.tipMat); this.tip.position.copy(CREST_TIP); this.mesh.add(this.tip);
    const wingGeo = wingGeometry(), wingMat = stormPlumage(new THREE.MeshStandardMaterial({ color: 0x343c4d, roughness: 0.6, metalness: 0.15, side: THREE.DoubleSide }), this.uTime);
    for (const side of [1, -1]) {
      const pivot = new THREE.Group(); pivot.position.set(0.2, 0.45, 0.35 * side);
      const w = new THREE.Mesh(wingGeo, wingMat); w.castShadow = true; w.scale.z = side; pivot.add(w);
      this.mesh.add(pivot); this.wings.push(pivot);
    }
    this.heartMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2, 3, 5), toneMapped: false, transparent: true, opacity: 0.75, depthWrite: false }); // translucent: the spark inside shows through
    this.heart = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32, 1), this.heartMat);
    this.heart.add(new THREE.Mesh(new THREE.IcosahedronGeometry(0.15, 1), this.sparkMat)); // a white-hot spark in the cage
    // The cage itself: bright struts around a dim shell, so the open heart reads as a spark held in bars of lightning,
    // not a flat white disc (the shell alone saturated to one).
    this.heart.add(new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.38, 0)), this.cageMat));
    this.legs = new THREE.InstancedMesh(segmentGeometry(), new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.6, metalness: 0.5 }), SEGS);
    this.legs.frustumCulled = false; this.legs.castShadow = true;
    const ballMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 1.8, 4), toneMapped: false });
    for (let i = 0; i < 2; i++) { const m = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32, 1), ballMat); m.visible = false; this.balls.push(m); scene.add(m); }
    const markMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.9, 2.2), transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    for (let i = 0; i < 4; i++) { const m = new THREE.Mesh(new THREE.RingGeometry(0.55, 0.8, 24), markMat); m.rotation.x = -Math.PI / 2; m.visible = false; this.marks.push(m); scene.add(m); }
    this.bolts = new ArcBolts(scene);
    scene.add(this.mesh, this.heart, this.legs);
    this.place();
  }

  private get grounded(): boolean { const m = this.s.mode; return m === 'grounded' || m === 'downed' || m === 'dormant' || (m === 'dead' && this.deathT > 0.6); }

  private place(): void {
    const f = this.arena.floor;
    this.bodyY = this.prevBodyY = f + this.s.y;
    this.face = this.prevFace = this.faceS.v = this.s.dir;
    this.rig.place(this.s.x, this.bodyY, this.s.dir);
    this.heartP.set(this.s.x, this.bodyY); this.prevHeart.copy(this.heartP);
    this.deathT = 0; this.rig.legScale = 1;
    for (const o of [this.mesh, this.heart, this.legs]) o.visible = true;
    this.mesh.scale.setScalar(1);
    this.render(1);
  }

  reset(): void { if (this.s.mode === 'dead') return; resetTempest(this.s, this.homeX); this.prevMode = 'dormant'; this.place(); }
  cull(camX: number): void {
    const show = Math.abs(camX - this.s.x) < 55 && !(this.dead && this.deathT > TEMPEST.deathTime);
    for (const o of [this.mesh, this.heart, this.legs]) o.visible = show;
  }
  get dead(): boolean { return this.s.mode === 'dead'; }
  /** The hitboxes live now and the floor they stand on: drawn as telegraphs (render/telegraph.ts) on every tier. */
  zones(): Zone[] { return tempestZones(this.s, this.arena); }
  get floor(): number { return this.arena.floor; }
  get glow(): number { return this.dead ? Math.exp(-this.deathT * 0.9) * sstep(this.deathT, 0, 0.1) : 0; }
  get glowX(): number { return this.heartP.x; }
  get glowY(): number { return this.heartP.y; }
  /** World height the camera should keep in shot (NaN: none): its body while it is engaged in the air. */
  get frameTop(): number { return this.engaged && !this.grounded ? this.arena.floor + this.s.y + 0.8 : NaN; }
  get engaged(): boolean { return this.s.mode !== 'dormant' && !this.dead; }

  /** A live Gravity Well at (wx): drags it out of the sky while it soars (the same rule check-boss calls). */
  well(wx: number, r?: number): void { if (wellTempest(this.s, wx, r)) { this.dust(this.s.x, 1.5); this.onSlam?.(this.s.x, this.arena.floor + this.s.y); } }

  step(dt: number, px: number, feetY: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    const s = this.s, f = this.arena.floor;
    if (this.dead && this.deathT > TEMPEST.deathTime) return;
    this.rig.begin();
    this.prevBodyY = this.bodyY; this.prevHeart.copy(this.heartP); this.prevFace = this.face; this.prevWingA = this.wingA;
    this.age += dt;
    stepTempest(s, dt, px, alive, this.arena);
    if (alive) tempestHits(s, px, feetY - f, (fromX) => hurt(1, fromX), this.arena);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'grounded') { this.dust(s.x + s.dir * 1.5, 2.4); this.onSlam?.(s.x, f); }
    if (entered === 'bolt' || entered === 'soarBolt') {
      this.bolts.fire(s.marks.map((m) => [m + (this.rnd() - 0.5) * 3, f + 16, m, f] as [number, number, number, number]));
      for (const m of s.marks) this.dust(m, 0.7);
      this.onBolt?.(s.marks[0] ?? s.x);
    }
    if (entered === 'gale') this.onSlam?.(s.x, f + s.y);
    if (entered === 'dead') { this.shatter(); this.onDeath?.(this.heartP.x, this.heartP.y); }
    this.bolts.update(dt); this.uTime.value += dt;

    // Pose and wings: a slow soaring beat; raised high and held to telegraph (the silhouette towers); swept back in
    // the dive; spread and pinned in the snow when down; a hard downstroke for the gale.
    const t = s.t;
    let pitchT = 0.04 * Math.sin(this.age * 0.9), beatAmp = 0.45, beatRate = 2.6, wingBase = 0.15;
    switch (s.mode) {
      case 'dormant': wingBase = -1.2; beatAmp = 0; pitchT = -0.1; break;
      case 'wake': case 'roar': wingBase = 1.1 * sstep(t, 0, 0.6); beatAmp = 0.2; beatRate = 6; pitchT = 0.3; break;
      case 'diveTele': wingBase = 1.25; beatAmp = 0.05; beatRate = 30; pitchT = 0.35 * sstep(t, 0, 0.4); break;
      case 'dive': wingBase = -0.9; beatAmp = 0; pitchT = -0.35; break;
      case 'grounded': case 'downed': wingBase = -1.25; beatAmp = 0.05; beatRate = 8; pitchT = -0.3; break;
      case 'boltTele': case 'soarTele': wingBase = 0.9; beatAmp = 0.1; beatRate = 9; pitchT = 0.2; break;
      case 'galeTele': wingBase = 1.3 * sstep(t, 0, 0.7); beatAmp = 0; pitchT = 0.15; break;
      case 'gale': wingBase = -0.6 + 1.2 * Math.exp(-t * 6); beatAmp = 0.5; beatRate = 4; break;
      case 'stagger': wingBase = -0.5; beatAmp = 0.6; beatRate = 7; pitchT = -0.25; break;
      case 'dead': wingBase = -1.3; beatAmp = 0; pitchT = -0.4; break;
    }
    this.flapPh += dt * beatRate;
    this.wingA = this.beat.step(wingBase + beatAmp * Math.sin(this.flapPh * Math.PI * 2), 120, 14, dt);
    this.face = this.faceS.step(s.dir, 30, 10, dt);
    const pitch = this.pitch.step(pitchT, 60, 10, dt);
    this.bodyY = f + s.y + (this.grounded ? 0.3 : 0.12 * Math.sin(this.flapPh * Math.PI * 2 + 1));
    Object.assign(this.rig, { x: s.x, y: this.bodyY, pitch, face: Math.abs(this.face) < 0.05 ? 0.05 : this.face });
    this.rig.stepFeet(dt, 0, 0.3, 0.2, 0.6);
    if (s.mode === 'dive' && Math.round(this.age * 60) % 2 === 0) this.dust(s.x - s.dir * 0.8, 0.4);
    // Wings beating drive snow off the floor below.
    if (!this.grounded && Math.round(this.age * 60) % 6 === 0 && s.y < 6) {
      Object.assign(_p, { x: s.x, y: f + 0.1, z: 0, bx: 2.5, by: 0.1, bz: 1.5, vx: 0, vy: 1.5, vz: 0, velSpread: 2, temperature: 0, brightness: 0.9, life: 2.5, size: 0.02, resting: false, randomAge: false });
      this.fx.burst('snow', 30, _p);
    }

    // Heart: caged under the breastbone; open, it burns; low when it is down.
    const open = tempestOpen(s);
    this.heartP.set(s.x + s.dir * 0.3, open ? f + tempestHeartY(s) - (this.grounded ? 0 : 0.35) : this.bodyY - 0.2);
    this.hitFlash *= Math.exp(-7 * dt);
    const tele = s.mode === 'diveTele' || s.mode === 'boltTele' || s.mode === 'soarTele' || s.mode === 'galeTele' ? sstep(t, 0, 0.8) : 0;
    const flick = 0.7 + 0.3 * Math.sin(this.age * 83) * Math.sin(this.age * 29);
    this.heartMat.color.setRGB(0.5, 0.85, 1.8).multiplyScalar((open ? 0.8 + 0.3 * Math.sin(this.age * 9) : 0.2) + this.hitFlash);
    this.cageMat.color.setRGB(1.2, 2.2, 4.5).multiplyScalar((open ? 1 + 0.5 * flick : 0.1) + this.hitFlash);
    this.sparkMat.color.setRGB(8, 8, 9).multiplyScalar((open ? 1 : 0.06) + this.hitFlash * 0.3); // dims with its shell when closed
    this.tipMat.color.setRGB(1, 1.3, 2).multiplyScalar(1.5 + 40 * tele * flick + (s.mode === 'soar' ? 6 * flick : 0));
    this.tip.scale.setScalar(1 + 2.5 * tele * flick);
    if (tele > 0.3 && Math.round(this.age * 60) % 3 === 0) {
      const tw = this.tip.getWorldPosition(_v);
      Object.assign(_p, { x: tw.x, y: tw.y, z: tw.z, bx: 0.1, by: 0.1, bz: 0.1, vx: 0, vy: 0.4, vz: 0, velSpread: 2.5, temperature: -0.9, brightness: 30 * tele, life: 0.3, size: 0.012, resting: false, randomAge: false });
      this.fx.burst('mote', 8, _p);
    }

    // Bolt marks glow through the telegraph.
    const marking = s.mode === 'boltTele' || s.mode === 'soarTele';
    this.marks.forEach((m, i) => {
      const x = s.marks[i];
      m.visible = marking && x !== undefined;
      if (!m.visible) return;
      const k = sstep(t, 0, 0.3);
      m.position.set(x, f + 0.04, 0); m.scale.setScalar(0.4 + 0.6 * k + 0.08 * Math.sin(this.age * 40 + i));
    });
    // Rolling lightning along the floor.
    const galing = s.mode === 'gale' || s.mode === 'stagger';
    this.balls.forEach((m, i) => {
      const x = s.balls[i];
      m.visible = galing && x > this.arena.x0 && x < this.arena.x1;
      if (!m.visible) return;
      m.position.set(x, f + 0.35, 0); m.rotation.set(this.age * 9, this.age * 13, 0); m.scale.setScalar(0.85 + 0.3 * flick);
      if (Math.round(this.age * 60) % 2 === i) {
        Object.assign(_p, { x, y: f + 0.35, z: 0, bx: 0.25, by: 0.25, bz: 0.25, vx: 0, vy: 0.6, vz: 0, velSpread: 2.2, temperature: -0.9, brightness: 28, life: 0.35, size: 0.012, resting: false, randomAge: false });
        this.fx.burst('mote', 10, _p);
      }
    });
    if (s.mode === 'dead') this.dying(dt);
  }

  private seedN = 7;
  private rnd(): number { this.seedN = (this.seedN * 16807) % 2147483647; return this.seedN / 2147483647; }

  private dust(x: number, k: number): void {
    Object.assign(_p, { x, y: this.arena.floor + 0.1, z: 0, bx: 0.8 * k, by: 0.1, bz: 0.8, vx: 0, vy: 1.4 * k, vz: 0, velSpread: 1.6, temperature: 0, brightness: 1, life: 3, size: 0.3, resting: false, randomAge: false });
    this.fx.burst('smoke', Math.round(6 * k), _p);
    Object.assign(_p, { by: 0.2, vy: 3 * k, velSpread: 2.2, brightness: 1, life: 4, size: 0.022 });
    this.fx.burst('snow', Math.round(90 * k), _p);
  }

  private shatter(): void {
    Object.assign(_p, { x: this.s.x, y: this.bodyY, z: 0, bx: 2.5, by: 1.0, bz: 1.5, vx: 0, vy: 3, vz: 0, velSpread: 4, temperature: -0.9, brightness: 34, life: 3, size: 0.022, resting: false, randomAge: false });
    this.fx.burst('mote', 600, _p);
    this.bolts.fire([[this.s.x, this.bodyY, this.s.x - 3, this.bodyY + 10], [this.s.x, this.bodyY, this.s.x + 4, this.bodyY + 9]]);
    this.dust(this.s.x, 3);
  }

  private dying(dt: number): void {
    this.deathT += dt;
    const k = 1 - sstep(this.deathT, 1.4, TEMPEST.deathTime - 0.2);
    this.rig.legScale = Math.max(0.01, 1 - sstep(this.deathT, 0.6, 1.8));
    this.mesh.scale.setScalar(Math.max(0.01, 0.3 + 0.7 * k));
    this.heartMat.color.setRGB(2, 3.5, 6).multiplyScalar(4 * Math.exp(-this.deathT * 1.2));
    this.sparkMat.color.setRGB(8, 8, 9).multiplyScalar(Math.exp(-this.deathT * 1.2)); // and fades as it dies
    if (this.deathT < TEMPEST.deathTime - 0.5 && Math.round(this.deathT * 60) % 4 === 0) {
      Object.assign(_p, { x: this.s.x, y: this.bodyY, z: 0, bx: 2.5, by: 1, bz: 1.2, vx: 0, vy: 1.2, vz: 0, velSpread: 1.5, temperature: -0.9, brightness: 22, life: 2, size: 0.02, resting: false, randomAge: false });
      this.fx.burst('mote', 30, _p);
      Object.assign(_p, { vy: 2, brightness: 1, life: 5, size: 0.03 });
      this.fx.burst('snow', 40, _p); // its feathers come apart into the snow
    }
    if (this.deathT > TEMPEST.deathTime) for (const o of [this.mesh, this.heart, this.legs]) o.visible = false;
  }

  /** The heart, while open, as an Arc target. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    if (!tempestOpen(this.s) || this.dead) return;
    const x = this.s.x, y = this.arena.floor + tempestHeartY(this.s);
    out.push({ x, y, hit: (d, dir, id) => this.strike(x - 0.1, x + 0.1, y, d, dir, id, onHit) });
  }
  freeze(): void { this.rig.begin(); this.prevBodyY = this.bodyY; this.prevHeart.copy(this.heartP); this.prevFace = this.face; this.prevWingA = this.wingA; }

  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const d = hitTempest(this.s, xa, xb, y - this.arena.floor, dmg, id);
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
    this.mesh.scale.x = fs * Math.abs(this.mesh.scale.y);
    const a = lerp(this.prevWingA, this.wingA, alpha);
    this.wings[0].rotation.x = -a; this.wings[1].rotation.x = a; // raise both about the body's long axis
    this.heart.position.set(lerp(this.prevHeart.x, this.heartP.x, alpha), lerp(this.prevHeart.y, this.heartP.y, alpha), 0.75);
    this.heart.rotation.y = this.age * 2;
  }
}
const _v = new THREE.Vector3();

/** Storm plumage: a cold Fresnel rim on the silhouette and faint charge bands running along the feathers. */
function stormPlumage(m: THREE.MeshStandardMaterial, uTime: { value: number }): THREE.MeshStandardMaterial {
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uStormT = uTime;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vStormP;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvStormP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vStormP; uniform float uStormT;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        float fres = pow(1.0 - saturate(dot(normal, normalize(vViewPosition))), 3.0);
        float band = pow(0.5 + 0.5 * sin(vStormP.x * 5.0 + vStormP.y * 2.0 - uStormT * 3.0), 12.0);
        totalEmissiveRadiance += vec3(0.25, 0.45, 0.9) * (fres * 0.9 + band * 0.12 * (0.4 + fres));`);
  };
  return m;
}
