import * as THREE from 'three';
import { CINDER_V, cinderY, HEART, heartFill, heartHits, heartZones, heartOpen, hitHeart, newHeart, resetHeart, stepHeart, wellHeart, type HeartMode, type HeartState } from './heart';
import type { Arena } from './boss';
import type { CrawlerHit } from './crawler';
import { spawnParams, type Particles } from '../render/particles';
import type { Zone } from './hazards';

// The Dimming Heart, drawn: a dying star the size of a house hung over the arena. A churning sphere of granulated
// plasma, deep red and sullen, turning orange, gold and at last white as light is poured into it; a corona round it
// that swells with the same fill. Its flare rolls two walls of fire along the floor; its cinder rain marks the floor
// with rings, then falls. Rules and hitboxes: heart.ts.

const _p = spawnParams();
const sstep = THREE.MathUtils.smoothstep, lerp = THREE.MathUtils.lerp;

const STAR_VS = /* glsl */ `
varying vec3 vN; varying vec3 vP;
void main() { vN = normalize(normalMatrix * normal); vP = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const STAR_FS = /* glsl */ `
uniform float uT; uniform float uFill; uniform float uFlash;
varying vec3 vN; varying vec3 vP;
float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
vec3 bb(float k) { return k < 0.33 ? mix(vec3(0.5, 0.03, 0.0), vec3(1.6, 0.35, 0.05), k / 0.33) : k < 0.66 ? mix(vec3(1.6, 0.35, 0.05), vec3(3.0, 1.6, 0.4), (k - 0.33) / 0.33) : mix(vec3(3.0, 1.6, 0.4), vec3(4.0, 3.4, 2.6), (k - 0.66) / 0.34); }
void main() {
  vec3 p = vP * 2.2;
  float g = n3(p + vec3(0.0, uT * 0.4, 0.0)) * 0.6 + n3(p * 2.7 - vec3(uT * 0.7)) * 0.3 + n3(p * 7.0 + uT) * 0.1; // granulation
  float rim = pow(1.0 - abs(vN.z), 2.0);
  float k = clamp(uFill * 0.9 + (g - 0.5) * 0.35 + 0.08, 0.0, 1.0);
  // Its form: ridged veins of hotter plasma, dark cooling spots, and a slow double heartbeat swelling the light.
  float vein = pow(1.0 - abs(2.0 * n3(p * 1.6 + vec3(uT * 0.15, 0.0, -uT * 0.1)) - 1.0), 7.0) + 0.5 * pow(1.0 - abs(2.0 * n3(p * 3.9 - vec3(0.0, uT * 0.25, 0.0)) - 1.0), 9.0);
  float spot = smoothstep(0.66, 0.8, n3(p * 0.7 + vec3(3.0, uT * 0.03, 0.0)));
  float bt = fract(uT * 0.42), beat = exp(-bt * 14.0) + 0.6 * exp(-max(bt - 0.18, 0.0) * 14.0) * step(0.18, bt);
  vec3 c = bb(k) * (0.45 + 1.0 * g) * (1.0 - 0.7 * spot) * (1.0 - 0.5 * rim) + bb(min(k + 0.3, 1.0)) * vein * (0.7 + 0.5 * beat) * (1.0 - spot);
  gl_FragColor = vec4(c * (1.0 + 0.15 * beat + uFlash), 1.0);
}`;
// The crust: cooled basalt plates over the star, split by seams of plasma. The seams widen as light is poured in
// (fill), so the Heart visibly breaks open on the way to white; each plate's lip glows where it meets a seam.
const CRUST_FS = /* glsl */ `
uniform float uT; uniform float uFill; uniform float uFlash;
varying vec3 vN; varying vec3 vP;
float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
vec3 h3(vec3 p) { return vec3(h(p), h(p + 17.3), h(p + 41.9)); }
void main() {
  vec3 q = normalize(vP);
  // Plate size varies over the shell (big slabs on one flank, shards on the other); two great fissures run round it.
  float sc = 2.2 + 2.4 * (0.5 + 0.5 * sin(q.x * 2.3 + q.y * 1.7 + 0.8));
  vec3 p = q * sc + vec3(0.0, uT * 0.02, 0.0) + 0.25 * vec3(sin(q.y * 5.0), sin(q.z * 4.0), sin(q.x * 6.0));
  float fis = min(abs(q.y - 0.35 * sin(q.x * 3.0 + 0.5)), abs(q.x + 0.4 * q.z - 0.2 * sin(q.y * 4.0)));
  vec3 i = floor(p); float d1 = 9.0, d2 = 9.0;
  for (int x = -1; x <= 1; x++) for (int y = -1; y <= 1; y++) for (int z = -1; z <= 1; z++) {
    vec3 c = i + vec3(x, y, z); float d = length(p - c - h3(c));
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  float seam = d2 - d1, w = mix(0.06, 0.42, uFill);
  if (seam < w || fis < 0.03 + 0.12 * uFill) discard; // the star shows through the seams and the fissures
  float lip = max(1.0 - smoothstep(w, w + 0.12, seam), 1.0 - smoothstep(0.0, 0.1, fis - 0.03 - 0.12 * uFill)), rim = pow(1.0 - abs(vN.z), 3.0);
  vec3 rock = vec3(0.05, 0.035, 0.03) * (0.6 + 0.8 * h(i + floor(p * 4.0) * 0.01)) + vec3(0.25, 0.08, 0.02) * rim;
  vec3 hot = mix(vec3(2.4, 0.5, 0.06), vec3(4.0, 2.8, 1.4), uFill);
  gl_FragColor = vec4(rock + hot * lip * lip * (1.0 + uFlash), 1.0);
}`;
const CORONA_FS = /* glsl */ `
uniform float uT; uniform float uFill; varying vec2 vUv;
void main() {
  vec2 d = vUv - 0.5; float r = length(d) * 2.0, a = atan(d.y, d.x);
  float rays = 0.6 + 0.4 * sin(a * 9.0 + uT * 0.7) * sin(a * 5.0 - uT * 1.1);
  float f = (1.0 - smoothstep(0.38, 1.0, r)) * exp(-(r - 0.38) * (5.0 - 3.0 * uFill)) * rays;
  vec3 c = mix(vec3(1.2, 0.18, 0.02), vec3(3.5, 3.0, 2.4), uFill);
  gl_FragColor = vec4(c * f * (0.25 + 0.75 * uFill * uFill), 1.0);
}`;

export class HeartActor {
  private readonly crustMat: THREE.ShaderMaterial; private readonly crust: THREE.Mesh;
  readonly s: HeartState;
  readonly mesh: THREE.Mesh;
  private readonly corona: THREE.Mesh;
  private readonly starMat: THREE.ShaderMaterial;
  private readonly coronaMat: THREE.ShaderMaterial;
  private readonly waves: THREE.Mesh[] = [];
  private readonly marks: THREE.Mesh[] = [];
  private y = 0; private prevY = 0; private x = 0; private prevX = 0;
  private cinders = false;
  private prevMode: HeartMode = 'dormant';
  private age = 0; private hitFlash = 0; deathT = 0;
  private readonly hit: CrawlerHit = { x: 0, y: 0, killed: false };
  onSlam?: (x: number, y: number) => void;
  onDeath?: (x: number, y: number) => void;
  /** Its flare left, its cinders fell, light was poured in (sounds). */
  onFlare?: () => void; onRain?: (n: number) => void; onPour?: (fill: number) => void;

  constructor(scene: THREE.Scene, private readonly fx: Particles, private readonly arena: Arena & { floor: number }, readonly homeX: number, seed: number) {
    this.s = newHeart(homeX, seed);
    this.starMat = new THREE.ShaderMaterial({ vertexShader: STAR_VS, fragmentShader: STAR_FS, uniforms: { uT: { value: 0 }, uFill: { value: 0 }, uFlash: { value: 0 } }, toneMapped: false });
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(HEART.r, 48, 32), this.starMat);
    this.crustMat = new THREE.ShaderMaterial({ vertexShader: STAR_VS, fragmentShader: CRUST_FS, uniforms: { uT: { value: 0 }, uFill: { value: 0 }, uFlash: { value: 0 } }, toneMapped: false });
    this.crust = new THREE.Mesh(new THREE.SphereGeometry(HEART.r * 1.04, 64, 40), this.crustMat); this.mesh.add(this.crust);
    this.coronaMat = new THREE.ShaderMaterial({ vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }', fragmentShader: CORONA_FS, uniforms: { uT: { value: 0 }, uFill: { value: 0 } }, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    this.corona = new THREE.Mesh(new THREE.PlaneGeometry(HEART.r * 5, HEART.r * 5), this.coronaMat);
    const waveMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.8, 0.12), transparent: true, opacity: 0.7, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    for (let i = 0; i < 2; i++) { const m = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 10), waveMat); m.scale.set(0.3, HEART.waveH * 1.4, 2.2); m.visible = false; this.waves.push(m); scene.add(m); }
    const markMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3, 0.8, 0.15), transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
    for (let i = 0; i < 4; i++) { const m = new THREE.Mesh(new THREE.RingGeometry(0.6, 0.85, 28), markMat); m.rotation.x = -Math.PI / 2; m.visible = false; this.marks.push(m); scene.add(m); }
    scene.add(this.mesh, this.corona);
    this.place();
  }

  private place(): void {
    this.x = this.prevX = this.s.x; this.y = this.prevY = this.arena.floor + this.s.y;
    this.deathT = 0; this.mesh.visible = this.corona.visible = true; this.mesh.scale.setScalar(1);
    this.render(1);
  }

  reset(): void { if (this.dead) return; resetHeart(this.s, this.homeX); this.prevMode = 'dormant'; this.place(); }
  cull(camX: number): void { const show = Math.abs(camX - this.s.x) < 70 && !(this.dead && this.deathT > HEART.deathTime); this.mesh.visible = this.corona.visible = show; }
  get dead(): boolean { return this.s.mode === 'dead'; }
  /** The hitboxes live now and the floor they stand on: drawn as telegraphs (render/telegraph.ts) on every tier. */
  zones(): Zone[] { return heartZones(this.s, this.arena); }
  get floor(): number { return this.arena.floor; }
  /** How out-shone it is (0..1); 1 once it is dead. */
  get fill(): number { return this.dead ? 1 : heartFill(this.s); }
  get glow(): number { return this.s.mode === 'dormant' ? 0.25 : this.dead ? 2 * Math.exp(-this.deathT * 0.3) : 0.4 + 1.4 * this.fill; }
  get glowX(): number { return this.x; }
  get glowY(): number { return this.y; }
  get frameTop(): number { return this.engaged ? this.arena.floor + this.s.y + 1.4 : NaN; }
  get engaged(): boolean { return this.s.mode !== 'dormant' && !this.dead; }

  /** A live Gravity Well at wx drags the drifting heart down, open. */
  well(wx: number, r?: number): void { if (wellHeart(this.s, wx, r)) this.onSlam?.(this.s.x, this.arena.floor + HEART.low); }
  /** A Nova burst at (x, y): reaches the heart wherever it hangs, inside the burst's radius. */
  nova(x: number, y: number, r: number, dmg: number, id: number, onHit: (h: CrawlerHit) => void, far = true): void { // far false (a Well's detonation): an open heart only
    if ((far || heartOpen(this.s)) && Math.hypot(this.s.x - x, this.arena.floor + this.s.y - y) <= r) this.pour(hitHeart(this.s, this.s.x, this.s.x, this.s.y, dmg, id, true), onHit);
  }

  step(dt: number, px: number, feetY: number, alive: boolean, hurt: (amount: number, fromX: number) => void): void {
    const s = this.s, f = this.arena.floor;
    this.prevX = this.x; this.prevY = this.y;
    this.age += dt;
    stepHeart(s, dt, px, alive, this.arena);
    if (alive) heartHits(s, px, feetY - f, (fromX) => hurt(1, fromX), this.arena);
    const entered = s.mode !== this.prevMode ? s.mode : null;
    this.prevMode = s.mode;
    if (entered === 'flare') { this.onSlam?.(s.x, f + s.y); this.onFlare?.(); }
    if (entered === 'rain') this.onRain?.(s.marks.length);
    // The cinders leave as the telegraph's last DROP s begin, at the speed that lands them as the hitbox goes live.
    const cy = cinderY(s), falling = s.mode === 'rainTele' && cy !== undefined;
    if (falling && !this.cinders) for (const m of s.marks) { Object.assign(_p, { x: m, y: f + cy + 0.25, z: 0, bx: 0.3, by: 0.25, bz: 0.3, vx: 0, vy: -CINDER_V, vz: 0, velSpread: 1, temperature: 2400, brightness: 40, life: 0.4, size: 0.012, resting: false, randomAge: false }); this.fx.burst('ember', 60, _p); }
    this.cinders = falling;
    if (entered === 'rain') for (const m of s.marks) { Object.assign(_p, { x: m, y: f + 0.1, z: 0, bx: 0.3, by: 0.02, bz: 0.3, vx: 0, vy: 3, vz: 0, velSpread: 3, temperature: 2400, brightness: 40, life: 0.6, size: 0.012, resting: false, randomAge: false }); this.fx.burst('spark', 80, _p); } // the impact
    if (entered === 'dead') this.onDeath?.(this.x, this.y);
    this.x = s.x; this.y = f + s.y + (this.engaged ? 0.12 * Math.sin(this.age * 1.3) : 0);
    this.hitFlash *= Math.exp(-6 * dt);
    if (this.dead) this.deathT += dt;
    // It sheds light as it fills: embers boil off the surface, more and hotter the brighter it burns.
    if (s.mode !== 'dormant' && Math.round(this.age * 60) % 3 === 0) {
      const k = this.fill;
      Object.assign(_p, { x: this.x, y: this.y, z: 0, bx: HEART.r * 0.8, by: HEART.r * 0.8, bz: 0.5, vx: 0, vy: 0.8, vz: 0, velSpread: 1.5 + 4 * k, temperature: 1800 + 4000 * k, brightness: 15 + 40 * k, life: 1.2, size: 0.012, resting: false, randomAge: false });
      this.fx.burst(this.dead ? 'mote' : 'ember', this.dead ? 40 : 6 + Math.round(10 * k), _p);
    }
    const flaring = s.mode === 'flare';
    this.waves.forEach((m, i) => {
      const x = s.waves[i];
      m.visible = flaring && x > this.arena.x0 && x < this.arena.x1;
      if (!m.visible) return;
      m.position.set(x, f + HEART.waveH * 0.5, 0); m.scale.y = HEART.waveH * (1.2 + 0.3 * Math.sin(this.age * 31 + i));
      if (Math.round(this.age * 60) % 2 === i) { Object.assign(_p, { x, y: f + 0.2, z: 0, bx: 0.3, by: 0.2, bz: 0.8, vx: 0, vy: 2.5, vz: 0, velSpread: 1.5, temperature: 2200, brightness: 30, life: 0.5, size: 0.014, resting: false, randomAge: false }); this.fx.burst('ember', 14, _p); }
    });
    const marking = s.mode === 'rainTele';
    this.marks.forEach((m, i) => {
      const x = s.marks[i];
      m.visible = marking && x !== undefined;
      if (!m.visible) return;
      m.position.set(x, f + 0.05, 0); m.scale.setScalar(0.4 + 0.6 * sstep(s.t, 0, 0.3) + 0.08 * Math.sin(this.age * 40 + i));
    });
  }

  private pour(d: number, onHit: (h: CrawlerHit) => void): number {
    if (d > 0) { this.onPour?.(this.fill); this.hitFlash = 1.5; this.hit.x = this.x; this.hit.y = this.y; this.hit.killed = this.dead; onHit(this.hit); }
    return d;
  }

  arcTargets(out: { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }[], onHit: (h: CrawlerHit) => void): void {
    if (!heartOpen(this.s)) return;
    const x = this.s.x, y = this.arena.floor + this.s.y;
    out.push({ x, y, hit: (d, _dir, id) => this.pour(hitHeart(this.s, x, x, this.s.y, d, id), onHit) });
  }
  freeze(): void { this.prevX = this.x; this.prevY = this.y; }

  strike(xa: number, xb: number, y: number, dmg: number, _fromDir: number, id: number, onHit: (h: CrawlerHit) => void): number {
    return this.pour(hitHeart(this.s, xa, xb, y - this.arena.floor, dmg, id), onHit);
  }

  render(alpha: number): void {
    if (this.dead && this.deathT > HEART.deathTime) { this.mesh.visible = this.corona.visible = false; return; } // gone into the white
    const x = lerp(this.prevX, this.x, alpha), y = lerp(this.prevY, this.y, alpha), k = this.fill;
    const swell = 1 + 0.5 * k + (this.dead ? 1.2 * sstep(this.deathT, 0, HEART.deathTime) : 0);
    this.mesh.position.set(x, y, 0); this.mesh.scale.setScalar(swell); this.mesh.rotation.y = this.age * 0.15;
    this.corona.position.set(x, y, -0.5); this.corona.scale.setScalar(swell * (1 + 0.04 * Math.sin(this.age * 2.3)));
    const cu = this.crustMat.uniforms; cu.uT.value = this.age; cu.uFill.value = this.s.mode === 'dormant' ? 0 : k; cu.uFlash.value = this.hitFlash;
    this.starMat.uniforms.uT.value = this.age; this.starMat.uniforms.uFill.value = this.s.mode === 'dormant' ? 0.05 : k; this.starMat.uniforms.uFlash.value = this.hitFlash;
    this.coronaMat.uniforms.uT.value = this.age; this.coronaMat.uniforms.uFill.value = k;
  }
}
