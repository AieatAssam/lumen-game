import { DROP } from './hazards';
import * as THREE from 'three';
import { hitUndertow, newUndertow, resetUndertow, stepUndertow, undertowCoreX, undertowHits, undertowZones, undertowOpen, UNDERTOW, type UndertowMode, type UndertowState } from './undertow';
import type { Arena } from './boss';
import { bodyGeometry, eyes, type CrawlerHit } from './crawler';
import { LimbRig, segmentGeometry, type LimbSpec } from '../render/limbRig';
import { proceduralMaterial, type CharUniforms } from '../render/materials';
import { Spring } from '../render/player';
import { spawnParams, type Particles } from '../render/particles';
import type { Zone } from './hazards';

// The Undertow, drawn: a drowned bulk half sunk behind the plaza, six long arms off its back (one LimbRig, pinned tips:
// two spear, one drags, three writhe), and two fence rigs of three arms each that erupt from the flood and walk
// together with the fences, a curtain of spray along each. The core is a cold sodium-teal heart: on the stuck arm's
// elbow after a spear, or in the head that surfaces where the fences met. Rules and hitboxes: undertow.ts.

const BULK_Z = -3.6, BULK = new THREE.Vector3(6.5, 4.2, 4.0);
const ARMS: LimbSpec[] = [0, 1, 2, 3, 4, 5].map((i) => ({
  ax: -1.6 + i * 0.64, ay: 0.9, z: BULK_Z + 0.6, footZ: i < 3 ? 0 : -1.2 - 0.5 * (i - 3), l1: 4.4, l2: 4.8, r: 0.34 - i * 0.02, rest: 0, group: 0, bend: i % 2 ? 1 : -1,
}));
const FENCE: LimbSpec[] = [-0.55, 0, 0.55].map((z, i) => ({ ax: 0.1 * (i - 1), ay: 0, z, footZ: z * 0.4, l1: 2.6, l2: 2.8, r: 0.28, rest: 0, group: 0, bend: i % 2 ? 1 : -1 }));
const SEGS = (ARMS.length + 2 * FENCE.length) * 2;
const sstep = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;
const _p = spawnParams();

export class UndertowActor {
  private readonly eyes: THREE.Mesh[];
  readonly s: UndertowState;
  readonly mesh: THREE.Mesh;
  readonly core: THREE.Mesh;
  readonly limbs: THREE.InstancedMesh;
  // A cold teal rim and plate seams: the bulk's silhouette reads against the night water.
  private readonly u: CharUniforms = { uHeat: { value: 0.15 }, uDissolve: { value: 0 }, uDissolveY: { value: 0.6 }, uBend: { value: 0 }, uRim: { value: new THREE.Color(0.016, 0.1, 0.095) } };
  private readonly coreMat: THREE.MeshBasicMaterial;
  private readonly hotMat: THREE.MeshBasicMaterial; // the white centre: dims with the core (closed, dying)
  private readonly arms: LimbRig;
  private readonly fences: [LimbRig, LimbRig];
  private readonly tips = ARMS.map(() => ({ x: new Spring(), y: new Spring() }));
  private readonly rise = new Spring(-1.6);
  private readonly coreS = { x: new Spring(), y: new Spring() };
  private prevCore = new THREE.Vector2(); private coreP = new THREE.Vector2();
  private bodyY = 0; private prevBodyY = 0;
  private prevMode: UndertowMode = 'dormant';
  private age = 0; private hitFlash = 0; deathT = 0;
  private readonly hit: CrawlerHit = { x: 0, y: 0, killed: false };
  onSlam?: (x: number, y: number) => void;
  onDeath?: (x: number, y: number) => void;

  constructor(scene: THREE.Scene, private readonly fx: Particles, private readonly arena: Arena & { floor: number }, readonly homeX: number, seed: number) {
    this.s = newUndertow(homeX, seed);
    const floor = () => arena.floor;
    this.arms = new LimbRig(ARMS, floor);
    this.fences = [new LimbRig(FENCE, floor), new LimbRig(FENCE, floor)];
    this.mesh = new THREE.Mesh(bodyGeometry(), proceduralMaterial('char', 0.05, { roughness: 0.55 }, true, this.u));
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.2, 4.5, 4.0), transparent: true, opacity: 0.72, depthWrite: false }); // translucent: the white centre inside it shows through
    // Not one flat teal disc: a white-hot centre burns inside the teal core, so it reads as a light with depth (the bloom
    // gives it its halo).
    this.core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.34, 1), this.coreMat);
    const hot = new THREE.Mesh(new THREE.IcosahedronGeometry(0.17, 1), this.hotMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 7, 7), transparent: true, opacity: 0.6 }));
    hot.renderOrder = 2; this.core.add(hot);
    const mat = proceduralMaterial('char', 0.03, { roughness: 0.55 }, true, { uHeat: this.u.uHeat, uDissolve: this.u.uDissolve, uDissolveY: { value: 0 }, uBend: { value: 0 }, uRim: { value: new THREE.Color(0.004, 0.025, 0.024) } }); // the thin arms are nearly all edge: a quarter of the rim
    this.limbs = new THREE.InstancedMesh(segmentGeometry(), mat, SEGS);
    this.limbs.frustumCulled = false;
    this.limbs.castShadow = true;
    // A face on the bulk (it read as scaffolding round an orb): two pairs of cold eyes on its brow, dim at rest, flaring
    // in every wind-up like the seams. Children of the bulk: they rise, breathe and turn with it.
    this.eyes = [eyes(0.56, 0.05), eyes(0.5, 0.15)];
    this.eyes[1].scale.setScalar(0.7);
    for (const e of this.eyes) this.mesh.add(e);
    scene.add(this.mesh, this.core, this.limbs);
    this.place();
  }

  private place(): void {
    const f = this.arena.floor;
    this.bodyY = this.prevBodyY = f - 1.6; this.rise.v = -1.6;
    this.arms.place(this.s.x, this.bodyY, this.s.dir);
    for (const r of this.fences) r.place(this.s.x, f - 3, 1);
    this.tips.forEach((t, i) => { t.x.v = this.s.x + (i - 2.5) * 1.2; t.y.v = f + 2 + i * 0.3; t.x.vel = t.y.vel = 0; });
    this.coreS.x.v = this.s.x; this.coreS.y.v = f - 1;
    this.u.uDissolve.value = 0; this.deathT = 0;
    this.arms.legScale = 1;
    for (const o of [this.mesh, this.core, this.limbs]) o.visible = true;
    this.render(1);
  }

  reset(): void { if (this.s.mode === 'dead') return; resetUndertow(this.s, this.homeX); this.prevMode = 'dormant'; this.place(); }
  cull(camX: number): void {
    const show = Math.abs(camX - this.s.x) < 50 && !(this.dead && this.deathT > UNDERTOW.deathTime);
    for (const o of [this.mesh, this.core, this.limbs]) o.visible = show;
  }
  get dead(): boolean { return this.s.mode === 'dead'; }
  /** The hitboxes live now and the floor they stand on: drawn as telegraphs (render/telegraph.ts) on every tier. */
  zones(): Zone[] { return undertowZones(this.s, this.arena); }
  get floor(): number { return this.arena.floor; }
  get glow(): number { return this.dead ? Math.exp(-this.deathT * 0.9) * sstep(this.deathT, 0, 0.1) : 0; }
  get glowX(): number { return this.coreP.x; }
  get glowY(): number { return this.coreP.y; }
  get engaged(): boolean { return this.s.mode !== 'dormant' && !this.dead; }

  step(dt: number, px: number, feetY: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    const s = this.s, f = this.arena.floor;
    if (this.dead && this.deathT > UNDERTOW.deathTime) return;
    this.arms.begin(); for (const r of this.fences) r.begin();
    this.prevBodyY = this.bodyY; this.prevCore.copy(this.coreP);
    this.age += dt;
    stepUndertow(s, dt, px, alive, this.arena);
    if (alive) undertowHits(s, px, feetY - f, (fromX) => hurt(1, fromX), this.arena);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'spear' || entered === 'surface') { for (const x of entered === 'spear' ? s.spears : [s.meet]) this.splash(x, 1.6); this.onSlam?.(entered === 'spear' ? s.spears[0] : s.meet, f); }
    if (entered === 'dead') { this.splash(this.coreP.x, 3); this.onDeath?.(this.coreP.x, this.coreP.y); }

    // The bulk rises from the flood when it wakes, rears in a telegraph, sinks while the head is out.
    const t = s.t;
    const riseT = s.mode === 'dormant' ? -1.6 : s.mode === 'dead' ? -2.5 : s.mode === 'surface' ? -0.4 : s.mode === 'fenceTele' || s.mode === 'roar' ? 1.4 : 1.0; // its brow and eyes clear the water
    this.bodyY = f + this.rise.step(riseT + 0.1 * Math.sin(this.age * 0.9), 30, 7, dt);
    Object.assign(this.arms, { x: s.x, y: this.bodyY, pitch: 0.05 * Math.sin(this.age * 0.7), face: s.dir });

    // Arm tips: writhe overhead; spear arms rise over their marks and stab; the drag arm follows the sweep.
    this.tips.forEach((tip, i) => {
      const w = this.age * (1.1 + i * 0.13) + i * 1.7;
      let tx = s.x + (i - 2.5) * 1.5 + Math.sin(w) * 0.8, ty = f + 3.2 + Math.sin(w * 1.3) * 0.9 + (i % 3) * 0.6, k = 40;
      if (s.mode === 'dormant') { ty = f - 2; }
      if (i < s.spears.length && (s.mode === 'spearTele' || s.mode === 'spear' || s.mode === 'stuck')) {
        tx = s.spears[i];
        const T = UNDERTOW.spearTele[s.phase];
        if (s.mode === 'spearTele' && t < T - DROP) { const e = sstep(t, 0, T - DROP); ty = f + 3 + 2.4 * e + 0.15 * Math.sin(this.age * 40) * e; k = 60; }
        else { // the stab: driven, not sprung, so the tip is on the floor when the spear's hitbox goes live (hazards.ts DROP)
          ty = s.mode === 'spearTele' ? f + 5.4 + (0.05 - 5.4) * sstep(t, T - DROP, T) : f + 0.05;
          tip.x.v = tx; tip.y.v = ty; tip.x.vel = tip.y.vel = 0; k = 900;
        }
      }
      if (i === 2 && (s.mode === 'sweepTele' || s.mode === 'sweep')) { tx = s.mode === 'sweep' ? s.sweepX : s.x + s.dir * 2; ty = f + (s.mode === 'sweep' ? 0.25 : 1.6); k = s.mode === 'sweep' ? 900 : 60; }
      if (s.mode === 'dead') ty = f - 3;
      this.arms.pin(i, tip.x.step(tx, k, Math.sqrt(k) * 1.6, dt), tip.y.step(ty, k, Math.sqrt(k) * 1.6, dt));
    });

    // Fences: each rig's body walks under the floor with its fence; its three arms stand up out of the water.
    const fenceOn = s.mode === 'fenceTele' || s.mode === 'fence';
    this.fences.forEach((r, j) => {
      const fxp = fenceOn ? s.fence[j] : r.x, up = s.mode === 'fenceTele' ? sstep(t, 0, UNDERTOW.fenceTele) : s.mode === 'fence' ? 1 : 0;
      Object.assign(r, { x: fxp, y: f - 3 + 0.4 * up, pitch: 0, face: 1 });
      r.legScale = Math.max(0.02, up);
      for (let i = 0; i < 3; i++) r.pin(i, fxp + 0.35 * Math.sin(this.age * 3 + i * 2.1 + j), f - 3 + up * (6.5 + 0.6 * Math.sin(this.age * 2.3 + i)));
      if (s.mode === 'fence' && Math.round(this.age * 60) % 2 === 0) {
        Object.assign(_p, { x: fxp, y: f + 0.2, z: 0, bx: 0.3, by: 0.1, bz: 0.8, vx: 0, vy: 6.5, vz: 0, velSpread: 1.2, temperature: 0, brightness: 1.2, life: 0.9, size: 0.012, resting: false, randomAge: false });
        this.fx.burst('splash', 26, _p);
      }
    });

    // Core: on the stuck elbow, in the surfaced head, or hidden in the bulk.
    const open = undertowOpen(s), cx = undertowCoreX(s);
    const cy = s.mode === 'stuck' ? f + UNDERTOW.coreLow + 0.2 : open ? f + UNDERTOW.coreLow : this.bodyY + 0.4;
    this.coreP.set(this.coreS.x.step(cx, 120, 20, dt), this.coreS.y.step(cy, 120, 20, dt));
    this.hitFlash *= Math.exp(-7 * dt);
    const pulse = open ? 1.6 + 0.5 * Math.sin(this.age * 9) : 0.35;
    this.coreMat.color.setRGB(1.2, 4.5, 4.0).multiplyScalar(pulse + this.hitFlash); this.hotMat.opacity = 0.6 * Math.min(1, pulse + this.hitFlash);
    // Seams glow and breathe; every wind-up (a *Tele mode) flares them: the tell reads on the whole body.
    const tell = this.s.mode.endsWith('Tele') ? 1 : 0;
    this.u.uHeat.value = 1.6 + 0.5 * Math.sin(this.age * 2.1) + 3 * tell + 2 * this.hitFlash;
    for (const e of this.eyes) (e.material as THREE.MeshBasicMaterial).color.setRGB(0.3, 1.6, 1.5).multiplyScalar(1.5 + 0.4 * Math.sin(this.age * 3) + 6 * tell + 3 * this.hitFlash);
    if (s.mode === 'dead') this.dying(dt);
  }

  private splash(x: number, k: number): void {
    Object.assign(_p, { x, y: this.arena.floor + 0.1, z: 0, bx: 0.5 * k, by: 0.1, bz: 0.6, vx: 0, vy: 3.5 * k, vz: 0, velSpread: 2.2, temperature: 0, brightness: 1.2, life: 1.2, size: 0.014, resting: false, randomAge: false });
    this.fx.burst('splash', Math.round(160 * k), _p);
  }

  private dying(dt: number): void {
    this.deathT += dt;
    this.u.uDissolve.value = 1.1 * sstep(this.deathT, 0.4, UNDERTOW.deathTime - 0.3);
    this.arms.legScale = 1 - sstep(this.deathT, 0.6, UNDERTOW.deathTime - 0.4);
    this.coreMat.color.setRGB(1.5, 5, 4.5).multiplyScalar(3 * Math.exp(-this.deathT * 1.2)); this.hotMat.opacity = 0.6 * Math.min(1, 3 * Math.exp(-this.deathT * 1.2));
    if (this.deathT > UNDERTOW.deathTime) for (const o of [this.mesh, this.core, this.limbs]) o.visible = false;
  }

  /** The core, while open, as an Arc target. */
  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    if (!undertowOpen(this.s) || this.dead) return;
    const x = this.coreP.x, y = this.arena.floor + UNDERTOW.coreLow + 0.3;
    out.push({ x, y, hit: (d, dir, id) => this.strike(x - 0.1, x + 0.1, y, d, dir, id, onHit) });
  }
  freeze(): void { this.arms.begin(); for (const r of this.fences) r.begin(); this.prevBodyY = this.bodyY; this.prevCore.copy(this.coreP); }

  strike(xa: number, xb: number, y: number, dmg: number, fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    const d = hitUndertow(this.s, xa, xb, y - this.arena.floor, dmg, id);
    if (d > 0) { this.hitFlash = 2.5; this.hit.x = this.coreP.x; this.hit.y = this.coreP.y; this.hit.killed = this.dead; onHit(this.hit); }
    void fromDir;
    return d;
  }

  render(alpha: number): void {
    if (!this.mesh.visible) return;
    this.arms.writeInstances(this.limbs, 0, alpha);
    this.fences[0].writeInstances(this.limbs, ARMS.length * 2, alpha);
    this.fences[1].writeInstances(this.limbs, (ARMS.length + FENCE.length) * 2, alpha);
    this.limbs.instanceMatrix.needsUpdate = true;
    this.mesh.position.set(this.arms.lerpX(alpha), lerp(this.prevBodyY, this.bodyY, alpha), BULK_Z);
    const breathe = 1 + 0.03 * Math.sin(this.age * 1.1);
    this.mesh.scale.set(BULK.x * this.s.dir, BULK.y * breathe, BULK.z);
    this.core.position.set(lerp(this.prevCore.x, this.coreP.x, alpha), lerp(this.prevCore.y, this.coreP.y, alpha), 0.6);
  }
}
