import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';
import { mulberry32 } from '../rng';
import { worldUniforms } from './materials';
import type { Ground } from '../world/terrain';
import { CHAR_FOOT } from '../game/physics';
import { levelBoxes, type Box } from '../world/level';

// Black-body colour (Tanner Helland's fit), returned in linear sRGB.
export function kelvin(k: number, out = new THREE.Color()): THREE.Color {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return out.setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

// Stand-in player: a figure of light inside a dark, tattered hooded cloak, carrying the main point light.
// The cloak is a thick shell of panels with slits between them; it casts the core light's shadow, so the
// light escapes through the front opening, the slits and under the hem as streaks on the ground and in the fog.
// Everything the player emits is driven by one luminance value in 0..1.

const PROFILE: [number, number][] = [[0.46, 0.0], [0.4, 0.25], [0.32, 0.6], [0.25, 0.95], [0.27, 1.3], [0.25, 1.42], [0.14, 1.52], [0.18, 1.64], [0.14, 1.78], [0.03, 1.87]];
export const CLOAK_LAYER = 1;
const SHOULDER_Y = 1.42;
const CLOAK_NODES = 8;
const TOP = 0.82 + 0.52; // shoulder height above the feet: HIP_H + TORSO
const CLOAK_LEN = TOP - 0.12; // hem stops 0.12 m above flat ground
const CLOAK_SEG = CLOAK_LEN / (CLOAK_NODES - 1);
const MAX_BEND = 0.35;
const STIFF = 0.06; // per iteration, see Chain.step
const GROUP_TURN = 0.35; // fixed three-quarter turn of the figure
const RIBBONS = 2, RIBBON_NODES = 10;
const LEG = 0.42, ARM_UP = 0.3, ARM_LO = 0.27, TORSO = 0.52, HIP_H = 0.82;
const OPENING = 1.0; // radians, facing +z
const PANELS = 9;
const THICK = 0.03;

function cloakGeometry(rng: () => number): THREE.BufferGeometry {
  const prof = new THREE.SplineCurve(PROFILE.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(56);
  const pos: number[] = [], inner: number[] = [], idx: number[] = [];
  const span = (Math.PI * 2 - OPENING) / PANELS;
  const U = 8, V = prof.length - 1;
  const vert = (x: number, y: number, z: number, i: number) => { pos.push(x, y, z); inner.push(i); return pos.length / 3 - 1; };
  const quad = (a: number, b: number, c: number, d: number) => idx.push(a, b, d, b, c, d);
  for (let k = 0; k < PANELS; k++) {
    const hemLift = rng() * 0.14;
    const phase = rng() * 6.28;
    const outer: number[][] = [], inn: number[][] = [];
    for (let v = 0; v <= V; v++) {
      const { x: r0, y: y0 } = prof[v];
      const low = Math.max(0, 1 - y0 / 1.3);
      const gap = 0.12 * Math.pow(low, 1.4) - 0.01 * (1 - low); // overlapping above the waist hides the seams // slits open towards the hem, close at the shoulders
      const a0 = OPENING / 2 + k * span + gap / 2, a1 = OPENING / 2 + (k + 1) * span - gap / 2;
      const ro: number[] = [], ri: number[] = [];
      for (let u = 0; u <= U; u++) {
        const t = u / U;
        const phi = a0 + (a1 - a0) * t;
        const bow = 1 + (0.07 * Math.sin(Math.PI * t) + 0.035 * Math.sin(t * 9 + phase + y0 * 2.1)) * low;
        // Ragged hem: panels end at different heights, with a torn edge.
        const y = v === 0 ? y0 + hemLift + 0.05 * Math.sin(t * 7 + phase) + 0.03 * rng() : y0 + hemLift * Math.max(0, 1 - y0 / 0.4);
        const r = r0 * bow;
        ro.push(vert(Math.sin(phi) * r, y + 0.03, Math.cos(phi) * r, 0));
        ri.push(vert(Math.sin(phi) * (r - THICK), y + 0.03, Math.cos(phi) * (r - THICK), 1));
      }
      outer.push(ro); inn.push(ri);
    }
    for (let v = 0; v < V; v++) for (let u = 0; u < U; u++) {
      quad(outer[v][u], outer[v][u + 1], outer[v + 1][u + 1], outer[v + 1][u]);
      quad(inn[v][u + 1], inn[v][u], inn[v + 1][u], inn[v + 1][u + 1]);
    }
    // Cut edges: these give the cloth its thickness and catch the light leaking through the slits.
    for (let v = 0; v < V; v++) {
      if (prof[v].y > 1.25) continue; // panels overlap above the waist: no visible cut edges on the hood
      quad(inn[v][0], outer[v][0], outer[v + 1][0], inn[v + 1][0]);
      quad(outer[v][U], inn[v][U], inn[v + 1][U], outer[v + 1][U]);
    }
    for (let u = 0; u < U; u++) quad(outer[0][u + 1], outer[0][u], inn[0][u], inn[0][u + 1]);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aInner', new THREE.Float32BufferAttribute(inner, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

// The body of light: additive, brightest at a hot core in the chest, flowing noise inside, edges that
// fade to nothing instead of ending in a hard outline.
const CORE_VERT = /* glsl */ `
  varying vec3 vN; varying vec3 vV; varying vec3 vL;
  void main() {
    vec4 w = modelMatrix * vec4(position, 1.0);
    vec4 mv = viewMatrix * w;
    vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
    vL = (uInvGroup * w).xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const CORE_FRAG = /* glsl */ `
  uniform vec3 uHot, uEdge; uniform float uTime;
  varying vec3 vN; varying vec3 vV; varying vec3 vL;
  void main() {
    float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
    float body = smoothstep(0.0, 1.0, f);
    float flow = fbm(vL * vec3(9.0, 2.2, 9.0) + vec3(0.0, -uTime * 0.7, 0.0), 4) * 0.5 + 0.5;
    float veins = pow(1.0 - abs(snoise(vL * vec3(11.0, 3.0, 11.0) + vec3(0.0, -uTime, 0.0))), 12.0);
    float hot = exp(-length((vL - vec3(0.0, 1.22, 0.04)) * vec3(1.0, 0.6, 1.0)) * 5.0);
    float e = pow(body, 2.5) * (0.1 + 1.2 * flow * flow + 1.6 * veins) + hot * body * 2.5;
    vec3 c = mix(uEdge, uHot, clamp(hot * 2.0 + veins * 0.5, 0.0, 1.0));
    gl_FragColor = vec4(c * e, 1.0);
  }`;

type Key = 'rx' | 'ry' | 'lean' | 'head' | 'armL' | 'armR' | 'elbowL' | 'elbowR' | 'squash' | 'bob' | 'phase' | 'air' | 'speed';
const KEYS: Key[] = ['rx', 'ry', 'lean', 'head', 'armL', 'armR', 'elbowL', 'elbowR', 'squash', 'bob', 'phase', 'air', 'speed'];

/** Everything the renderer needs from one simulation tick. Joint values are interpolated between ticks. */
interface Pose {
  rx: number; ry: number; lean: number; head: number; armL: number; armR: number; elbowL: number; elbowR: number;
  squash: number; bob: number; phase: number; air: number; speed: number;
  /** Cloak nodes, relative to the feet origin: x, y per node. */
  cloak: Float64Array;
  /** Ribbon nodes, relative to the feet origin: x, y per node, ribbon-major. */
  ribbon: Float64Array;
}

function newPose(): Pose {
  return {
    rx: 0, ry: 0.62, lean: 0, head: 0, armL: 0.3, armR: -0.3, elbowL: 0.4, elbowR: 0.4,
    squash: 1, bob: 0, phase: 0, air: 0, speed: 0,
    cloak: new Float64Array(CLOAK_NODES * 2), ribbon: new Float64Array(RIBBONS * RIBBON_NODES * 2),
  };
}
function copyPose(dst: Pose, src: Pose): void {
  for (const k of KEYS) dst[k] = src[k];
  dst.cloak.set(src.cloak); dst.ribbon.set(src.ribbon);
}
function lerpPose(out: Pose, a: Pose, b: Pose, t: number): void {
  for (const k of KEYS) out[k] = a[k] + (b[k] - a[k]) * t;
  for (let i = 0; i < out.cloak.length; i++) out.cloak[i] = a.cloak[i] + (b.cloak[i] - a.cloak[i]) * t;
  for (let i = 0; i < out.ribbon.length; i++) out.ribbon[i] = a.ribbon[i] + (b.ribbon[i] - a.ribbon[i]) * t;
}

/** Critically-ish damped spring with overshoot: k sets speed, c damping (c < 2*sqrt(k) overshoots). */
class Spring {
  v = 0; vel = 0;
  constructor(v = 0) { this.v = v; }
  step(target: number, k: number, c: number, dt: number): void {
    this.vel += (k * (target - this.v) - c * this.vel) * dt;
    this.v += this.vel * dt;
  }
}

/** Verlet chain pinned at node 0, with ground and box collision and a bend limit, so cloth curves but never folds. */
class Chain {
  readonly x: Float64Array; readonly y: Float64Array; readonly px: Float64Array; readonly py: Float64Array;
  private lastX: number; private lastY: number;
  constructor(readonly n: number, readonly seg: number, ax: number, ay: number, down = true) {
    this.x = new Float64Array(n); this.y = new Float64Array(n); this.px = new Float64Array(n); this.py = new Float64Array(n);
    this.lastX = ax; this.lastY = ay;
    for (let i = 0; i < n; i++) {
      this.x[i] = this.px[i] = ax;
      this.y[i] = this.py[i] = ay - (down ? i * seg : 0);
    }
  }
  /** Re-seeds the chain at rest, anchored at (ax, ay). */
  reset(ax: number, ay: number, seg: number): void {
    this.lastX = ax; this.lastY = ay;
    for (let i = 0; i < this.n; i++) {
      this.x[i] = this.px[i] = ax;
      this.y[i] = this.py[i] = ay - i * seg;
    }
  }

  step(dt: number, ax: number, ay: number, ground: Ground, boxes: Box[], damp = 0.92): void {
    const g = 9.8 * dt * dt;
    // Damping acts relative to the pinned end's own velocity, so a steady run only lags the cloth, not drags it.
    const avx = ax - this.lastX, avy = ay - this.lastY;
    this.lastX = ax; this.lastY = ay;
    this.x[0] = this.px[0] = ax; this.y[0] = this.py[0] = ay;
    for (let i = 1; i < this.n; i++) {
      const vx = avx + (this.x[i] - this.px[i] - avx) * damp, vy = avy + (this.y[i] - this.py[i] - avy) * damp;
      this.px[i] = this.x[i]; this.py[i] = this.y[i];
      this.x[i] += vx; this.y[i] += vy - g;
    }
    for (let it = 0; it < 8; it++) {
      for (let i = 1; i < this.n; i++) {
        const dx = this.x[i] - this.x[i - 1], dy = this.y[i] - this.y[i - 1];
        const d = Math.hypot(dx, dy) || 1e-6;
        const k = (d - this.seg) / d; // node i-1 is pinned for i=1, so i takes the full correction there
        const w = i === 1 ? 1 : 0.5;
        this.x[i] -= dx * k * w; this.y[i] -= dy * k * w;
        if (i > 1) { this.x[i - 1] += dx * k * 0.5; this.y[i - 1] += dy * k * 0.5; }
      }
      // Stiffness: a light pull of each node towards directly below its neighbour, so cloth hangs instead of
      // settling into the bend limit's horizontal curl.
      for (let i = 1; i < this.n; i++) {
        this.x[i] += (this.x[i - 1] - this.x[i]) * STIFF;
        this.y[i] += (this.y[i - 1] - this.seg - this.y[i]) * STIFF;
      }
      // Bend limit: each segment turns at most MAX_BEND from the one above it.
      for (let i = 1; i < this.n; i++) {
        const pdx = i === 1 ? 0 : this.x[i - 1] - this.x[i - 2], pdy = i === 1 ? -1 : this.y[i - 1] - this.y[i - 2];
        const pa = Math.atan2(pdx, -pdy);
        const dx = this.x[i] - this.x[i - 1], dy = this.y[i] - this.y[i - 1];
        let a = Math.atan2(dx, -dy);
        const d = a - pa;
        if (Math.abs(d) > MAX_BEND) {
          a = pa + Math.sign(d) * MAX_BEND;
          this.x[i] = this.x[i - 1] + Math.sin(a) * this.seg; this.y[i] = this.y[i - 1] - Math.cos(a) * this.seg;
        }
      }
      for (let i = 1; i < this.n; i++) {
        const gy = ground.height(this.x[i]) + 0.02;
        if (this.y[i] < gy) {
          this.y[i] = gy;
          this.px[i] = this.px[i] + (this.x[i] - this.px[i]) * 0.4; // friction on the ground
        }
        for (const b of boxes) {
          const px = this.x[i] - b.cx, py = this.y[i] - b.cy;
          const ox = b.hx + 0.05 - Math.abs(px), oy = b.hy + 0.05 - Math.abs(py);
          if (ox > 0 && oy > 0) {
            if (ox < oy) this.x[i] = b.cx + Math.sign(px || 1) * (b.hx + 0.05);
            else this.y[i] = b.cy + Math.sign(py || 1) * (b.hy + 0.05);
          }
        }
      }
    }
  }
}

// Procedural rig: 2D skeleton in the figure's plane, two-bone IK legs on the terrain, spring joints,
// squash on take-off and landing, a Verlet cloak and two trailing ribbons. Simulation runs at 60 Hz;
// rendering interpolates the pose and runs the IK against the interpolated root, so feet stay planted.
export class Player {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  /** Short-range light that the cloak does shadow: slits of light on the ground and cloth self-shadowing. */
  readonly leak: THREE.PointLight;
  private readonly cloakMesh: THREE.Mesh;
  private readonly cloakRest: Float32Array;
  private readonly cloakPos: THREE.BufferAttribute;
  private readonly ribbonGeo: THREE.BufferGeometry[] = [];
  private readonly ribbonPos: Float32Array[] = [];
  private readonly ribbonCol: Float32Array[] = [];
  private readonly torso: THREE.Mesh;
  private readonly neck: THREE.Mesh;
  private readonly head: THREE.Mesh;
  private readonly thighL: THREE.Mesh; private readonly shinL: THREE.Mesh; private readonly footL: THREE.Mesh;
  private readonly thighR: THREE.Mesh; private readonly shinR: THREE.Mesh; private readonly footR: THREE.Mesh;
  private readonly upL: THREE.Mesh; private readonly loL: THREE.Mesh;
  private readonly upR: THREE.Mesh; private readonly loR: THREE.Mesh;
  private readonly coreUniforms = {
    uHot: { value: new THREE.Color() },
    uEdge: { value: new THREE.Color() },
    uInvGroup: { value: new THREE.Matrix4() },
    uTime: worldUniforms.uTime,
  };
  private readonly tmp = new THREE.Color();
  private lum = 0.5;
  private readonly ribbonColour = new THREE.Color(1, 0.6, 0.3);

  // Simulation state. `cur` is the latest tick, `prev` the one before, `view` the interpolated pose.
  private cur = newPose();
  private prev = newPose();
  private view = newPose();
  private readonly sp = {
    lean: new Spring(), head: new Spring(), armL: new Spring(0.3), armR: new Spring(-0.3),
    elbowL: new Spring(0.4), elbowR: new Spring(0.4), squash: new Spring(1), bob: new Spring(), air: new Spring(),
  };
  private readonly cloakChain: Chain;
  private readonly ribbonChains: Chain[];
  private readonly boxes: Box[];
  private seqT = -1;
  private seqKind: 'jump' | 'land' = 'jump';
  private phase = 0;
  private prevVx = 0;
  private facing = 1;

  constructor(seed: number, private readonly ground: Ground) {
    const cloakMat = new THREE.MeshPhysicalMaterial({
      color: 0x15120f, roughness: 0.85, sheen: 1, sheenColor: new THREE.Color(0.45, 0.4, 0.36), sheenRoughness: 0.35,
    });
    // The lining faces the core from a hand's width away: keep it a dim warm glow, not a lamp shade.
    cloakMat.onBeforeCompile = (s) => {
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nattribute float aInner;\nvarying float vInner;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvInner = aInner;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vInner;')
        .replace('#include <opaque_fragment>', 'outgoingLight *= mix(1.0, 0.05, vInner);\n#include <opaque_fragment>');
    };
    const cloakGeo = cloakGeometry(mulberry32(seed ^ 0xc10a));
    this.cloakRest = Float32Array.from(cloakGeo.attributes.position.array as Float32Array);
    this.cloakPos = cloakGeo.attributes.position as THREE.BufferAttribute;
    this.cloakMesh = new THREE.Mesh(cloakGeo, cloakMat);
    this.cloakMesh.castShadow = true;
    // The cloak lives on CLOAK_LAYER only. The main light's shadow camera excludes that layer, so the
    // world is still lit by the player; the moon and the leak light fall back to the camera's layers.
    this.cloakMesh.layers.set(CLOAK_LAYER);
    this.cloakMesh.receiveShadow = true;

    const core = new THREE.ShaderMaterial({
      uniforms: this.coreUniforms,
      vertexShader: 'uniform mat4 uInvGroup;\n' + CORE_VERT,
      fragmentShader: noiseGLSL + CORE_FRAG,
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    });
    const limb = (r: number, len: number) => {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 6, 14), core);
      m.renderOrder = 2; return m;
    };
    this.torso = limb(0.15, TORSO); this.torso.scale.set(1.1, 1, 0.7); // x/z only, never y
    this.neck = limb(0.05, 0.2);
    this.head = new THREE.Mesh(new THREE.SphereGeometry(0.095, 32, 20), core);
    this.head.renderOrder = 2; this.head.scale.set(0.9, 1, 1);
    this.thighL = limb(0.065, LEG); this.shinL = limb(0.06, LEG); this.footL = limb(0.04, 0.13);
    this.thighR = limb(0.065, LEG); this.shinR = limb(0.06, LEG); this.footR = limb(0.04, 0.13);
    this.upL = limb(0.05, ARM_UP); this.loL = limb(0.045, ARM_LO); this.upR = limb(0.05, ARM_UP); this.loR = limb(0.045, ARM_LO);

    // Ribbons: additive strips with vertex colours fading toward the tip.
    const ribbonMat = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let k = 0; k < RIBBONS; k++) {
      const g = new THREE.BufferGeometry();
      this.ribbonPos.push(new Float32Array(RIBBON_NODES * 2 * 3));
      this.ribbonCol.push(new Float32Array(RIBBON_NODES * 2 * 3));
      g.setAttribute('position', new THREE.BufferAttribute(this.ribbonPos[k], 3));
      g.setAttribute('color', new THREE.BufferAttribute(this.ribbonCol[k], 3));
      const idx: number[] = [];
      for (let i = 0; i < RIBBON_NODES - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      g.setIndex(idx);
      this.ribbonGeo.push(g);
      const m = new THREE.Mesh(g, ribbonMat); m.renderOrder = 3; this.group.add(m);
    }

    // Chains start at rest on the terrain at x = 0: the cloak hangs from the shoulders, ribbons trail behind.
    this.boxes = levelBoxes(ground);
    this.cloakChain = new Chain(CLOAK_NODES, CLOAK_SEG, 0, 0);
    this.ribbonChains = [new Chain(RIBBON_NODES, 0.1, 0, 0), new Chain(RIBBON_NODES, 0.1, 0, 0)];
    this.reset(0);

    this.light = new THREE.PointLight(0xffffff, 1, 10, 2);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.camera.near = 0.05;
    this.light.shadow.bias = -0.001;
    this.light.shadow.radius = 4;
    this.light.shadow.camera.layers.set(0);
    this.light.shadow.camera.layers.enable(31);

    this.leak = new THREE.PointLight(0xffffff, 1, 4, 2);
    this.leak.castShadow = true;
    this.leak.shadow.mapSize.set(512, 512);
    this.leak.shadow.camera.near = 0.05;
    this.leak.shadow.bias = -0.002;

    this.group.add(this.cloakMesh, this.torso, this.neck, this.head, this.thighL, this.shinL, this.footL,
      this.thighR, this.shinR, this.footR, this.upL, this.loL, this.upR, this.loR, this.light, this.leak);
    this.group.rotation.y = 0.35; // three-quarter turn towards the direction of travel
    copyPose(this.prev, this.cur);
    copyPose(this.view, this.cur);
    this.setLuminance(0.5);
    this.syncPose(this.view);
  }

  /** Places the figure and its cloth at rest on the terrain at x (used at start and by demos). */
  reset(x: number): void {
    const oy = this.ground.height(x);
    this.cur.rx = x; this.cur.ry = oy + CHAR_FOOT;
    this.cloakChain.reset(x, oy + TOP, CLOAK_SEG);
    this.ribbonChains.forEach((rc, k) => rc.reset(x + (k ? 0.09 : -0.09), oy + TOP - 0.1, 0.1));
    copyPose(this.prev, this.cur); copyPose(this.view, this.cur);
  }

  /** Simulation tick, 1/60 s. `s` is the body state after the controller step. */
  tick(dt: number, s: { x: number; y: number; vx: number; vy: number; grounded: boolean; wall: -1 | 0 | 1; wallSliding: boolean; jumped: boolean; landed: boolean; maxSpeed: number }): void {
    copyPose(this.prev, this.cur);
    const p = this.cur, sp = this.sp;
    const ox = s.x, oy = s.y - CHAR_FOOT; // feet origin, world space
    p.rx = s.x; p.ry = s.y;
    const speed = THREE.MathUtils.clamp(s.vx / s.maxSpeed, -1, 1);
    p.speed = Math.abs(speed);
    // Facing follows travel; a wall slide faces away from the wall. The gait phase always advances with distance.
    if (Math.abs(s.vx) > 0.5) this.facing = Math.sign(s.vx);
    if (s.wallSliding) this.facing = -s.wall;
    // Gait phase advances with distance travelled; stride length grows mildly with speed (see syncPose).
    const spd = THREE.MathUtils.clamp(Math.abs(s.vx) / s.maxSpeed, 0, 1);
    this.phase += Math.abs(s.vx) * dt * (2 * Math.PI) / (0.8 + 0.2 * spd);
    p.phase = this.phase;
    const accel = (s.vx - this.prevVx) / dt; this.prevVx = s.vx;
    sp.air.step(s.grounded ? 0 : 1, 40, 9, dt);
    p.air = sp.air.v;
    const walkAmp = Math.abs(speed) * (1 - p.air);

    sp.lean.step(THREE.MathUtils.clamp(accel * this.facing * 0.02, -0.15, 0.15) + 0.03 * p.speed * (s.grounded ? 1 : 0) + THREE.MathUtils.clamp(-s.vy * 0.015 * this.facing, -0.1, 0.1), 120, 13, dt);
    sp.head.step(-sp.lean.v * 0.6, 90, 9, dt);
    p.lean = sp.lean.v; p.head = sp.head.v;
    const swing = Math.sin(this.phase);
    // Counter-swing. A wall slide reaches the wall-side arm up; in mid-air the arms rise and loosen.
    const armLT = s.wallSliding ? (s.wall === 1 ? 2.5 : -0.3) : s.grounded ? -swing * walkAmp * 2.4 : 1.1;
    const armRT = s.wallSliding ? (s.wall === -1 ? -2.5 : 0.3) : s.grounded ? swing * walkAmp * 2.4 : -0.4;
    sp.armL.step(armLT, 80, 7, dt); sp.armR.step(armRT, 80, 7, dt);
    const elbowT = s.grounded ? -0.3 : 0.6;
    sp.elbowL.step(elbowT, 60, 6, dt); sp.elbowR.step(elbowT, 60, 6, dt);
    p.armL = sp.armL.v; p.armR = sp.armR.v; p.elbowL = sp.elbowL.v; p.elbowR = sp.elbowR.v;
    // Hip sinks at mid-stance (both feet under the hip), rises mid-swing: one dip per half cycle.
    sp.bob.step(s.grounded ? 0.03 * walkAmp * 0.5 * (1 + Math.cos(2 * (this.phase - 2 * Math.PI * 0.7))) : 0, 150, 14, dt);
    p.bob = sp.bob.v;

    // Squash: a short squash at take-off (anticipation, though the launch is not delayed), a stretch while
    // rising, a squash on landing; the spring overshoots and settles.
    if (s.jumped) { this.seqT = 0; this.seqKind = 'jump'; }
    if (s.landed) { this.seqT = 0; this.seqKind = 'land'; }
    let sqTarget = 1;
    if (this.seqT >= 0) {
      this.seqT += dt;
      if (this.seqKind === 'jump') sqTarget = this.seqT < 0.05 ? 0.84 : this.seqT < 0.2 ? 1.12 : 1;
      else sqTarget = this.seqT < 0.07 ? 0.8 : 1;
      if (this.seqT > 0.4) this.seqT = -1;
    }
    sp.squash.step(sqTarget, 320, 16, dt);
    p.squash = sp.squash.v;

    // Cloak and ribbons pin to the shoulders, which follow the torso lean and the hips' bob.
    const hipY = HIP_H - p.bob;
    const sx = this.facing * Math.sin(p.lean) * TORSO, sy = hipY + Math.cos(p.lean) * TORSO; // lean is forward
    this.cloakChain.step(dt, ox + sx, oy + sy, this.ground, this.boxes);
    this.ribbonChains.forEach((rc, k) => rc.step(dt, ox + sx + (k ? 0.09 : -0.09), oy + sy - 0.06, this.ground, this.boxes));
    // Chain x is in world space; the cloth is drawn in the turned, squashed group, so undo both.
    const kx = (this.facing * Math.cos(GROUP_TURN)) / Math.sqrt(p.squash);
    for (let i = 0; i < CLOAK_NODES; i++) {
      p.cloak[i * 2] = (this.cloakChain.x[i] - ox) / kx;
      p.cloak[i * 2 + 1] = this.cloakChain.y[i] - oy;
    }
    this.ribbonChains.forEach((rc, k) => {
      for (let i = 0; i < RIBBON_NODES; i++) {
        const o = (k * RIBBON_NODES + i) * 2;
        p.ribbon[o] = (rc.x[i] - ox) / kx; p.ribbon[o + 1] = rc.y[i] - oy;
      }
    });
  }

  /** Render frame: interpolates the last two ticks by alpha in [0,1), then solves IK and writes the meshes. */
  render(alpha: number): void {
    lerpPose(this.view, this.prev, this.cur, alpha);
    this.syncPose(this.view);
  }

  private syncPose(p: Pose): void {
    const originX = p.rx, originY = p.ry - CHAR_FOOT;
    this.group.position.set(originX, originY, 0);
    const sq = 1 / Math.sqrt(p.squash);
    this.group.scale.set(sq, p.squash, sq); // squash about the feet
    this.group.rotation.y = this.facing > 0 ? GROUP_TURN : Math.PI - GROUP_TURN;
    // Local frame: origin at the root's ground reference, x along the play plane. The group turns by a fixed
    // angle, so a local x maps to world x by cos(turn); ground height is sampled there.
    const cosT = Math.cos(this.group.rotation.y);
    const groundAt = (lx: number) => this.ground.height(originX + lx * cosT) - originY;
    // Stride length L grows mildly with speed; stance covers 60% of the cycle and moves the foot back by 0.6 L
    // in the body frame, so the planted foot matches the body's travel (no slide).
    const L = 0.8 + 0.2 * p.speed;
    const A = 0.3 * L * (1 - p.air) * THREE.MathUtils.clamp(p.speed * 4, 0, 1);
    const liftK = p.speed > 0.05 ? 1 : 0;
    const footOf = (side: number) => {
      // Stance covers 60% of the cycle and moves the foot from +A to -A relative to the hip; swing is the rest,
      // lifted. Feet therefore stay still on the ground while the body travels over them.
      const u = ((p.phase + side * Math.PI) / (2 * Math.PI) % 1 + 1) % 1;
      const base = side ? 0.09 : -0.09;
      let lx: number, lift = 0;
      if (u < 0.4) {
        lx = -A + 2 * A * THREE.MathUtils.smoothstep(u, 0, 0.4);
        lift = 0.12 * Math.sin((Math.PI * u) / 0.4) * liftK * (1 - p.air);
      } else {
        lx = A - (2 * A * (u - 0.4)) / 0.6;
      }
      lx += base;
      return { lx, gy: groundAt(lx) + lift };
    };
    const fL = footOf(0), fR = footOf(1);
    // Hip: as high as the lower foot allows, so both legs reach the ground; tucked in the air.
    const hipY = (1 - p.air) * (Math.min(fL.gy, fR.gy) + HIP_H) + p.air * HIP_H - p.bob;
    const hip = { x: 0, y: hipY };
    const sLean = Math.sin(p.lean), cLean = Math.cos(p.lean);
    const shoulder = { x: hip.x + TORSO * sLean, y: hip.y + TORSO * cLean };
    const headC = { x: shoulder.x + 0.2 * Math.sin(p.lean + p.head), y: shoulder.y + 0.2 * Math.cos(p.lean + p.head) };

    const setSeg = (m: THREE.Mesh, a: { x: number; y: number }, b: { x: number; y: number }) => {
      const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
      m.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, 0.02);
      m.rotation.set(0, 0, Math.atan2(-dx, dy));
    };
    const along = (a: number, len: number, base: { x: number; y: number }) => ({ x: base.x + len * Math.sin(a), y: base.y - len * Math.cos(a) });

    // Legs: analytic two-bone IK, knees forward. Feet reach the ground at their own x; in mid-air they tuck.
    const legs = [
      { f: fL, thigh: this.thighL, shin: this.shinL, foot: this.footL },
      { f: fR, thigh: this.thighR, shin: this.shinR, foot: this.footR },
    ];
    for (const { f, thigh, shin, foot } of legs) {
      const target = { x: f.lx, y: f.gy + (hip.y - 0.42 - f.gy) * p.air };
      const ik = twoBone(hip, target, LEG, LEG);
      setSeg(thigh, hip, ik.knee);
      setSeg(shin, ik.knee, target);
      setSeg(foot, { x: target.x - 0.03, y: target.y }, { x: target.x + 0.09 * cLean, y: target.y - 0.02 });
    }
    // Arms from the shoulder, angles from straight down (positive forward).
    const elL = along(p.armL, ARM_UP, shoulder), handL = along(p.armL + p.elbowL, ARM_LO, elL);
    const elR = along(p.armR, ARM_UP, shoulder), handR = along(p.armR + p.elbowR, ARM_LO, elR);
    setSeg(this.upL, shoulder, elL); setSeg(this.loL, elL, handL);
    setSeg(this.upR, shoulder, elR); setSeg(this.loR, elR, handR);
    setSeg(this.torso, hip, shoulder);
    setSeg(this.neck, shoulder, headC);
    this.head.position.set(headC.x, headC.y + 0.04, 0.05);
    this.light.position.set(hip.x + sLean * 0.5, hip.y + 0.6, 0.02);
    this.leak.position.copy(this.light.position);

    // Cloak skin: each vertex rides the chain point at its height and turns with the segment's angle. Below the
    // waist it bends with the chain; above 1.25 m (the hood) it keeps its rest shape, blending in between.
    const pos = this.cloakPos.array as Float32Array;
    for (let v = 0; v < pos.length / 3; v++) {
      const rx = this.cloakRest[v * 3], ry = this.cloakRest[v * 3 + 1], rz = this.cloakRest[v * 3 + 2];
      const sIdx = THREE.MathUtils.clamp((TOP - ry) / CLOAK_SEG, 0, CLOAK_NODES - 1.000001);
      const i = Math.floor(sIdx), t = sIdx - i;
      const ax = p.cloak[i * 2], ay = p.cloak[i * 2 + 1], bx = p.cloak[(i + 1) * 2], by = p.cloak[(i + 1) * 2 + 1];
      const nx = ax + (bx - ax) * t, ny = ay + (by - ay) * t; // chain point at this height
      const th = Math.atan2(bx - ax, -(by - ay)); // segment angle from straight down
      const rigid = THREE.MathUtils.smoothstep(ry, 0.9, 1.25);
      const ang = th * (1 - rigid);
      const c = Math.cos(ang), sn = Math.sin(ang);
      const restY = TOP - sIdx * CLOAK_SEG;
      const ly = ry - restY;
      const wx = nx + rx * c - ly * sn, wy = ny + rx * sn + ly * c;
      pos[v * 3] = rx + (wx - rx) * (1 - rigid);
      pos[v * 3 + 1] = ry + (wy - ry) * (1 - rigid);
      pos[v * 3 + 2] = rz;
    }
    this.cloakPos.needsUpdate = true;
    this.cloakMesh.geometry.computeVertexNormals();

    // Ribbons: strips with width and brightness tapering toward the tip.
    for (let k = 0; k < RIBBONS; k++) {
      const pa = this.ribbonPos[k], ca = this.ribbonCol[k];
      for (let i = 0; i < RIBBON_NODES; i++) {
        const o = (k * RIBBON_NODES + i) * 2;
        const a = i < RIBBON_NODES - 1 ? o : o - 2, b = i < RIBBON_NODES - 1 ? o + 2 : o;
        let nx = p.ribbon[b] - p.ribbon[a], ny = p.ribbon[b + 1] - p.ribbon[a + 1];
        const nl = Math.hypot(nx, ny) || 1; nx /= nl; ny /= nl;
        const w = 0.035 * (1 - i / RIBBON_NODES);
        const fade = Math.pow(1 - i / RIBBON_NODES, 1.6) * this.lum;
        for (let s = 0; s < 2; s++) {
          const sgn = s ? 1 : -1, vi = (i * 2 + s) * 3;
          pa[vi] = p.ribbon[o] - ny * w * sgn; pa[vi + 1] = p.ribbon[o + 1] + nx * w * sgn; pa[vi + 2] = 0.03;
          ca[vi] = this.ribbonColour.r * fade; ca[vi + 1] = this.ribbonColour.g * fade; ca[vi + 2] = this.ribbonColour.b * fade;
        }
      }
      this.ribbonGeo[k].attributes.position.needsUpdate = true;
      this.ribbonGeo[k].attributes.color.needsUpdate = true;
    }
  }

  /** Debug: hide the cloak to inspect the legs. */
  setCloakVisible(v: boolean): void { this.cloakMesh.visible = v; }

  /** Call after moving the group. */
  updateMatrices(): void {
    this.group.updateMatrixWorld();
    this.coreUniforms.uInvGroup.value.copy(this.group.matrixWorld).invert();
  }

  setLuminance(l: number): void {
    const lum = THREE.MathUtils.clamp(l, 0, 1);
    this.lum = lum;
    // Ember red at a spark, through gold, to a warm white: never the cold white that greys the world.
    const temp = 1500 + 2900 * Math.pow(lum, 0.9);
    this.ribbonColour.copy(kelvin(temp + 600)).multiplyScalar(0.9);
    this.light.color.copy(kelvin(temp, this.tmp));
    this.light.intensity = 4 + 260 * Math.pow(lum, 1.5);
    this.light.distance = 6 + 44 * lum;
    this.light.shadow.camera.far = this.light.distance;
    this.leak.color.copy(this.light.color);
    this.leak.intensity = this.light.intensity * 0.5;
    this.leak.distance = 2.5 + 4 * lum;
    this.leak.shadow.camera.far = this.leak.distance;
    const k = 0.5 + 4 * lum;
    this.coreUniforms.uHot.value.copy(kelvin(temp + 1500, this.tmp)).multiplyScalar(k);
    this.coreUniforms.uEdge.value.copy(kelvin(Math.max(1100, temp - 800), this.tmp)).multiplyScalar(k * 0.7);
  }
}

/** Two-bone IK: knee bends forward (+x). The target is clamped to reach. */
function twoBone(hip: { x: number; y: number }, foot: { x: number; y: number }, l1: number, l2: number): { knee: { x: number; y: number } } {
  const dx = foot.x - hip.x, dy = foot.y - hip.y;
  const d = THREE.MathUtils.clamp(Math.hypot(dx, dy), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
  const ux = dx / (Math.hypot(dx, dy) || 1e-6), uy = dy / (Math.hypot(dx, dy) || 1e-6);
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const bx = hip.x + ux * a, by = hip.y + uy * a;
  // Perpendicular pointing forward (+x) for a leg hanging below the hip.
  const px = -uy, py = ux;
  const sign = px >= 0 ? 1 : -1;
  return { knee: { x: bx + px * h * sign, y: by + py * h * sign } };
}
