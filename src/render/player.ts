import { TUNING } from '../game/controller';
import { runtime } from './quality';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { clone as cloneRig } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { noiseGLSL } from '../shaders/noise.glsl';
import { mulberry32 } from '../rng';
import { worldUniforms } from './materials';
import type { Ground } from '../world/terrain';
import { CHAR_FOOT } from '../game/physics';
import { surfaceAt, type Box } from '../world/level';
import { Cloth, type Capsule, type ClothBody } from './cloth';
import { COMBAT } from '../game/combat';

// Black-body colour (Tanner Helland's fit), returned in linear sRGB.
export function kelvin(k: number, out = new THREE.Color()): THREE.Color {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return out.setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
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
  uniform vec3 uHot, uEdge, uChest; uniform float uTime;
  varying vec3 vN; varying vec3 vV; varying vec3 vL;
  void main() {
    float f = clamp(dot(normalize(vN), normalize(vV)), 0.0, 1.0);
    float body = smoothstep(0.0, 1.0, f);
    float flow = fbm(vL * vec3(9.0, 2.2, 9.0) + vec3(0.0, -uTime * 0.7, 0.0), 4) * 0.5 + 0.5;
    float veins = pow(max(0.0, 1.0 - abs(snoise(vL * vec3(11.0, 3.0, 11.0) + vec3(0.0, -uTime, 0.0)))), 12.0);
    float hot = exp(-length((vL - uChest) * vec3(1.0, 0.6, 1.0)) * 5.0);
    float e = pow(body, 2.5) * (0.1 + 1.2 * flow * flow + 1.6 * veins) + hot * body * 2.5;
    vec3 c = mix(uEdge, uHot, clamp(hot * 2.0 + veins * 0.5, 0.0, 1.0));
    // Opaque, so crossing limbs never sum to a white blob: each form keeps a dim, cool turning edge that reads
    // against the bright core behind it (head over shoulders, near arm over torso).
    float edge = smoothstep(0.0, 0.55, f);
    gl_FragColor = vec4(c * e * edge + uEdge * 0.05 * (1.0 - edge), 1.0);
  }`;

// The same body of light on the skinned hero model (public/models/hero.glb).
const HERO_VERT = /* glsl */ `
  #include <common>
  #include <skinning_pars_vertex>
  uniform mat4 uInvGroup; uniform float uHeadBone; uniform float uExt[6];
  varying vec3 vN; varying vec3 vV; varying vec3 vL; varying float vHead; varying float vExt;
  void main() {
    #include <skinbase_vertex>
    #include <begin_vertex>
    #include <beginnormal_vertex>
    #include <skinnormal_vertex>
    #include <skinning_vertex>
    // The head's share of this vertex, from its skin weights: the face is darkened by it in the fragment.
    vHead = (abs(skinIndex.x - uHeadBone) < 0.5 ? skinWeight.x : 0.0) + (abs(skinIndex.y - uHeadBone) < 0.5 ? skinWeight.y : 0.0)
      + (abs(skinIndex.z - uHeadBone) < 0.5 ? skinWeight.z : 0.0) + (abs(skinIndex.w - uHeadBone) < 0.5 ? skinWeight.w : 0.0);
    // ...and that of the hands and feet, which fade out.
    vExt = 0.0;
    for (int j = 0; j < 6; j++) vExt += (abs(skinIndex.x - uExt[j]) < 0.5 ? skinWeight.x : 0.0) + (abs(skinIndex.y - uExt[j]) < 0.5 ? skinWeight.y : 0.0)
      + (abs(skinIndex.z - uExt[j]) < 0.5 ? skinWeight.z : 0.0) + (abs(skinIndex.w - uExt[j]) < 0.5 ? skinWeight.w : 0.0);
    vec4 w = modelMatrix * vec4(transformed, 1.0);
    vec4 mv = viewMatrix * w;
    vN = normalize(normalMatrix * objectNormal); vV = normalize(-mv.xyz);
    vL = (uInvGroup * w).xyz;
    gl_Position = projectionMatrix * mv;
  }`;
const HERO_H = 1.98; // standing height of the model, feet to crown
const HERO_CLIPS = ['idle', 'walk', 'run', 'jump', 'fall', 'land', 'strike', 'hurt'] as const;
const HERO_BONES = ['DEF-hips', 'DEF-neck', 'DEF-head', 'DEF-spine001', 'DEF-spine003', ...['L', 'R'].flatMap((s) => ['thigh', 'shin', 'foot', 'toe', 'upper_arm', 'forearm', 'hand'].map((b) => `DEF-${b}${s}`))];
type Clip = 'idle' | 'walk' | 'run' | 'jump' | 'fall' | 'land' | 'strike' | 'dash' | 'wallslide' | 'hurt';

// The swing's arc of light: a ring sector whose brightness trails behind a moving head, fading to nothing.
const ARC_VERT = /* glsl */ `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ARC_FRAG = /* glsl */ `
  uniform float uHead, uFade; uniform vec3 uColor; varying vec2 vP;
  void main() {
    float a = atan(vP.y, vP.x);            // radians, the head sweeps from ARC_A0 down to ARC_A1
    float r = length(vP);
    float behind = a - uHead;              // the trail lies above the head (where it has been)
    float trail = behind < 0.0 ? smoothstep(-0.12, 0.0, behind) : exp(-behind * 3.6);
    float band = smoothstep(0.62, 0.92, r) * (1.0 - smoothstep(0.95, 1.1, r));
    float rc = (r - 0.96) * 30.0; float core = exp(-rc * rc);
    float head = exp(-behind * 9.0) * step(0.0, behind);
    gl_FragColor = vec4(uColor * trail * (band * 0.12 + core * (1.6 + 3.0 * head)) * uFade, 1.0);
  }`;
const ARC_A0 = 2.0, ARC_A1 = -0.45; // world angles of the swing's start (up and behind) and end (forward, low)

export const CLOAK_LAYER = 1;
/** Offset inertialisation: an unplanted foot's target may move FOOT_CAP + FOOT_CAP_K x the body's ground speed (m/s) relative
 *  to the body; a faster jump is absorbed and eased out. Above a normal walk or run swing, so only a discontinuity is caught. */
export const FOOT_CAP = 2.5, FOOT_CAP_K = 1, FOOT_EASE = 0.1, HIP_DROP = 0.12;
/** The most an unplanted ankle may move against the body in one frame: it grows with the body's speed up to a run, never past
 *  it (a dash's speed does not widen it). */
export const footCap = (speed: number, dt: number): number => (FOOT_CAP + FOOT_CAP_K * Math.min(speed, TUNING.maxSpeed)) * dt; // the review's rule: 2.5 m/s plus the body's speed
const WALL_GAP = 0.12;
const TURN = 0.35; // three-quarter turn of the figure towards its direction of travel
const LEG = 0.42, ARM_UP = 0.3, ARM_LO = 0.27, TORSO = 0.52, HIP_H = 0.82, NECK = 0.2;
const LEG_Z = 0.07, ARM_Z = 0.15; // far-side limbs sit behind the body plane, near-side limbs in front
/** The hero's cloak colliders: [skin group (a vertex's main bone), from bone, to bone]. */
const LIMBS: [string, string, string][] = [
  ['DEF-hips', 'DEF-hips', 'DEF-neck'], ['DEF-spine003', 'DEF-hips', 'DEF-neck'], ['DEF-neck', 'DEF-neck', 'DEF-head'], ['DEF-head', 'DEF-head', 'HEAD-top'],
  ...(['L', 'R'] as const).flatMap((s): [string, string, string][] => [
    [`DEF-thigh${s}`, `DEF-thigh${s}`, `DEF-shin${s}`], [`DEF-shin${s}`, `DEF-shin${s}`, `DEF-foot${s}`],
    [`DEF-upper_arm${s}`, `DEF-upper_arm${s}`, `DEF-forearm${s}`], [`DEF-forearm${s}`, `DEF-forearm${s}`, `DEF-hand${s}`], [`DEF-hand${s}`, `DEF-hand${s}`, `DEF-f_middle02${s}`],
  ]),
];
/** Clearance of the cloak over the skin (m). */
export const CLOAK_MARGIN = 0.033; // far-side limbs sit behind the body plane, near-side limbs in front

type Key = 'rx' | 'ry' | 'lean' | 'head' | 'armL' | 'armR' | 'elbowL' | 'elbowR' | 'squash' | 'cyc' | 'air' | 'rise' | 'wallK'
  | 'S' | 'D' | 'H' | 'runK' | 'idle' | 'turn' | 'crouch';
const KEYS: Key[] = ['rx', 'ry', 'lean', 'head', 'armL', 'armR', 'elbowL', 'elbowR', 'squash', 'cyc', 'air', 'rise', 'wallK', 'S', 'D', 'H', 'runK', 'idle', 'turn', 'crouch'];
type Pose = Record<Key, number>;
const newPose = (): Pose => Object.fromEntries(KEYS.map((k) => [k, 0])) as Pose;
function lerpPose(out: Pose, a: Pose, b: Pose, t: number): void { for (const k of KEYS) out[k] = a[k] + (b[k] - a[k]) * t; }

export interface V2 { x: number; y: number }
/** Joint positions in the figure's local frame (feet origin, +x forward). */
interface Skeleton {
  hip: V2; shoulder: V2; headC: V2;
  knee: [V2, V2]; foot: [V2, V2]; toe: [V2, V2];
  elbow: [V2, V2]; hand: [V2, V2];
}

/** Damped spring; c below 2*sqrt(k) overshoots. */
export class Spring {
  v: number; vel = 0;
  constructor(v = 0) { this.v = v; }
  step(target: number, k: number, c: number, dt: number): number {
    this.vel += (k * (target - this.v) - c * this.vel) * dt;
    this.v += this.vel * dt;
    return this.v;
  }
}
const approach = (v: number, t: number, step: number) => (v < t ? Math.min(v + step, t) : Math.max(v - step, t));
const mix = THREE.MathUtils.lerp;
const sstep = THREE.MathUtils.smoothstep;
const frac = (x: number) => x - Math.floor(x);
/** 0..1, smooth from stride to stride: a hash per cycle, eased between neighbours. */
function strideNoise(c: number): number {
  const h = (n: number) => frac(Math.sin(n * 127.1 + 311.7) * 43758.5453);
  const n = Math.floor(c), f = frac(c);
  return mix(h(n), h(n + 1), f * f * (3 - 2 * f));
}

/**
 * Gait for one foot at cycle position u (0..1): stance while u < D, the foot moving back at exactly the ground
 * speed (cadence = speed * D / S, so planted feet do not slide), then a swing forward with a lift arc.
 */
function gaitFoot(u: number, S: number, D: number, H: number): { x: number; lift: number } {
  if (u < D) return { x: S / 2 - (S * u) / D, lift: 0 };
  const s = (u - D) / (1 - D);
  return { x: -S / 2 + S * s * s * (3 - 2 * s), lift: H * Math.sin(Math.PI * Math.pow(s, 0.75)) };
}

// Procedural rig: a 2D skeleton in the figure's plane, drawn as soft capsules of light; distance-driven gait
// with planted feet and two-bone IK legs; spring joints for follow-through; a simulated cloth cloak.
// Simulation runs at 60 Hz; rendering interpolates the pose and the cloth between ticks.
export class Player {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  /** Short-range light that the cloak does shadow: slits of light on the ground and cloth self-shadowing. */
  readonly leak: THREE.PointLight;
  readonly cloth: Cloth;
  private readonly cloakMesh: THREE.Mesh;
  private readonly torso: THREE.Mesh; private readonly neck: THREE.Mesh; private readonly head: THREE.Mesh;
  private readonly thigh: THREE.Mesh[]; private readonly shin: THREE.Mesh[]; private readonly footM: THREE.Mesh[];
  private readonly upper: THREE.Mesh[]; private readonly lower: THREE.Mesh[];
  private readonly coreUniforms = {
    uHot: { value: new THREE.Color() },
    uEdge: { value: new THREE.Color() },
    uInvGroup: { value: new THREE.Matrix4() },
    uChest: { value: new THREE.Vector3(0, 1.22, 0.04) },
    uTime: worldUniforms.uTime,
  };
  private readonly tmp = new THREE.Color();
  private readonly boxes: Box[];

  private cur = newPose(); private prev = newPose(); private view = newPose();
  private readonly sp = {
    lean: new Spring(), head: new Spring(), air: new Spring(),
    armL: new Spring(), armR: new Spring(), elbowL: new Spring(0.15), elbowR: new Spring(0.15),
    squash: new Spring(1), crouch: new Spring(),
  };
  private seqT = -1; private seqKind: 'jump' | 'land' = 'jump';
  /** Facing: +1 right, -1 left. Public for attacks and dashes. */
  facing = 1; private prevVx = 0; private prevVy = 0;
  /** Attack swing: seconds left, and a short light that flashes at the strike. */
  private atkT = 0; private atkAge = 1; private flashPeak = 0;
  /** World-space light for strikes and hits. Not parented to the figure: add it to the scene. */
  readonly flash: THREE.PointLight;
  /** World-space arc of the swing. Add it to the scene. */
  readonly arc: THREE.Mesh;
  private readonly arcU = { uHead: { value: ARC_A0 }, uFade: { value: 0 }, uColor: { value: new THREE.Color() } };
  private arcX = 0; private arcY = 0; private arcPrevX = 0; private arcPrevY = 0; private arcFace = 1;
  /** Flare Dash: seconds since it started (-1 idle) and its direction. */
  private dashAge = -1; private flashAge = 1;
  /** Health and hurt dimming, 0..1 of the figure's light, set by Game each tick. */
  dimK = 1;
  private lightBase = 1;
  private readonly skel: Skeleton = {
    hip: { x: 0, y: 0 }, shoulder: { x: 0, y: 0 }, headC: { x: 0, y: 0 },
    knee: [{ x: 0, y: 0 }, { x: 0, y: 0 }], foot: [{ x: 0, y: 0 }, { x: 0, y: 0 }], toe: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
    elbow: [{ x: 0, y: 0 }, { x: 0, y: 0 }], hand: [{ x: 0, y: 0 }, { x: 0, y: 0 }],
  };

  /** The rigged hero, once loaded; until then (or if loading fails) the procedural figure is drawn. */
  private hero: THREE.Object3D | null = null;
  private mixer: THREE.AnimationMixer | null = null;
  private actions = new Map<Clip, THREE.AnimationAction>();
  private clip: Clip | null = null;
  /** Clip weights, eased towards their targets (the crossfade). */
  private weights = new Map<Clip, number>();
  /** Locomotion: one phase shared by walk and run, advanced by ground distance; metres per cycle of each clip. */
  private runK = 0; private phase = 0; private walkDist = 1; private runDist = 1;
  private model: THREE.Object3D | null = null; private modelY = 0;
  /** Foot locks: on while the foot is planted, its world position, and the offset left to ease out after release. */
  /** Foot locks: planted, the world spot held, and after release the world offset from the clip still easing out; a
   *  released foot waits for the clip to lift it clear before it may plant again. */
  private lock = [0, 1].map(() => ({ on: false, wait: false, w: new THREE.Vector3(), off: new THREE.Vector3() }));
  /** Bone transforms at rest, and as this tick's clips left them: every pass of IK and layers starts from one of these,
   *  so nothing accumulates on bones that no clip animates. */
  private rest: [THREE.Object3D, THREE.Quaternion, THREE.Vector3][] = []; private clipPose: [THREE.Quaternion, THREE.Vector3][] = [];
  private readonly low = runtime.tier === 'low';
  private ghost: { root: THREE.Group; form: { value: number }; bones: THREE.Object3D[] } | null = null; private onGround = true;
  /** Each foot as last drawn (world): a foot that plants is held there, not where this tick would put it. */
  private drawn: (THREE.Vector3 | null)[] = [null, null];
  /** Offset inertialisation per foot: the offset that keeps the drawn foot continuous through a jump in its target, which then decays. */
  private foff = [new THREE.Vector3(), new THREE.Vector3()]; private prevRel: (THREE.Vector3 | null)[] = [null, null]; private prevDrawn: (THREE.Vector3 | null)[] = [null, null]; private hipDrop = 0; private still = 0;
  /** Per foot: the walk and run clips' own swing since the last drawn frame (its peak speed per cycle, and the phase covered),
   *  the last tick's rate, and this frame's cap. */
  private cPeak = [0, 0]; private cDp = 0; private lastStep = [0, 0]; private capNow = [0, 0]; private ph0 = 0;
  /** Per locomotion clip, per foot: the foot's speed in the clip against phase (m per cycle). */
  private readonly swing = new Map<Clip, number[][]>();
  private readonly tm = new THREE.Matrix4();
  /** Drawn frames: sim time of the last one, its dt, and the body's ground speed over it. */
  private simT = 0; private simPrev = 0; private fT = NaN; private fdt = 0; private fspeed = 0; private fRx = NaN;
  private footRest = 0.08; private minFoot = 0; private readonly frame = new THREE.Object3D(); private readonly frameInv = new THREE.Matrix4();
  private readonly neckY = { value: 1.5 }; private readonly form = { value: 1 };
  /** Pose layers over the clips, each eased 0..1: the dash's streak, the look's pitch and turn, the hurt flinch. */
  private breath = 0; private dashK = 0; private lookP = new Spring(); private lookY = new Spring(); private lookAt: V2 | null = null; private hurtT = 0;
  private procedural: THREE.Object3D[] = [];
  /** Hero bones that stand in for the skeleton's joints, so the cloak hangs from and collides with the model. */
  private bones: Record<string, THREE.Object3D> = {};
  private readonly tv = new THREE.Vector3(); private readonly invRoot = new THREE.Matrix4();

  constructor(seed: number, private readonly ground: Ground) {
    const cloakMat = new THREE.MeshPhysicalMaterial({
      color: 0x15120f, roughness: 0.85, sheen: 1, sheenColor: new THREE.Color(0.45, 0.4, 0.36), sheenRoughness: 0.35,
      side: THREE.DoubleSide,
    });
    // The lining faces the core from a hand's width away: keep it a dim warm glow, not a lamp shade.
    cloakMat.onBeforeCompile = (s) => {
      // Height on the figure (the cloth lives in the figure's frame): inside the hood the lining stays dark, so the face
      // opening reads as a hollow.
      s.vertexShader = s.vertexShader.replace('#include <common>', '#include <common>\nvarying float vClothY;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvClothY = position.y;');
      s.fragmentShader = s.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vClothY;');
      s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', 'outgoingLight *= gl_FrontFacing ? 1.0 : 0.06 * (1.0 - smoothstep(1.48, 1.62, vClothY));\n' +
        // The lining's turning edge catches the core: a thin warm line traces the cloak's open front and hem.
        'if (!gl_FrontFacing) { float lr = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 4.0); outgoingLight += vec3(1.0, 0.72, 0.42) * lr * 0.9 * (1.0 - 0.85 * smoothstep(1.48, 1.62, vClothY)); }\n' +
        // A cool rim where the cloth turns away from the eye: the shoulders, hood and folds hold their shape against the dark.
        'if (gl_FrontFacing) { float rim = pow(1.0 - abs(dot(normalize(normal), normalize(vViewPosition))), 3.0); outgoingLight += vec3(0.55, 0.6, 0.7) * rim * 0.45; }\n#include <opaque_fragment>');
    };
    this.cloth = new Cloth(mulberry32(seed ^ 0xc10a));
    this.cloakMesh = new THREE.Mesh(this.cloth.geometry, cloakMat);
    this.cloakMesh.frustumCulled = false;
    this.cloakMesh.castShadow = this.cloakMesh.receiveShadow = true;
    // The cloak lives on CLOAK_LAYER only. The main light's shadow camera excludes that layer, so the
    // world is still lit by the player; the moon and the leak light fall back to the camera's layers.
    this.cloakMesh.layers.set(CLOAK_LAYER);

    const core = new THREE.ShaderMaterial({
      uniforms: this.coreUniforms,
      vertexShader: 'uniform mat4 uInvGroup;\n' + CORE_VERT,
      fragmentShader: noiseGLSL + CORE_FRAG,
    });
    // Capsules are built at their bone length and never scaled along it, so caps stay round and joints close.
    const limb = (r: number, len: number) => {
      const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 6, 14), core);
      m.renderOrder = 2; return m;
    };
    this.torso = limb(0.15, TORSO); this.torso.scale.set(1.2, 1, 0.75);
    this.neck = limb(0.05, NECK);
    this.head = new THREE.Mesh(new THREE.SphereGeometry(0.112, 32, 20), core);
    this.head.renderOrder = 2; this.head.scale.set(0.9, 1, 1);
    this.thigh = [limb(0.065, LEG), limb(0.065, LEG)];
    this.shin = [limb(0.06, LEG), limb(0.06, LEG)];
    this.footM = [limb(0.04, 0.13), limb(0.04, 0.13)];
    this.upper = [limb(0.05, ARM_UP), limb(0.05, ARM_UP)];
    this.lower = [limb(0.045, ARM_LO), limb(0.045, ARM_LO)];

    this.boxes = ground.boxes; // live: the stream keeps it to the loaded chunks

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

    this.flash = new THREE.PointLight(0xfff0d0, 0, 7, 2);
    this.arc = new THREE.Mesh(new THREE.RingGeometry(0.5, 1.15, 48, 1, ARC_A1 - 0.1, ARC_A0 - ARC_A1 + 0.5),
      new THREE.ShaderMaterial({ uniforms: this.arcU, vertexShader: ARC_VERT, fragmentShader: ARC_FRAG, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, side: THREE.DoubleSide }));
    this.arc.renderOrder = 3; this.arc.frustumCulled = false;
    this.group.add(this.cloakMesh, this.torso, this.neck, this.head, ...this.thigh, ...this.shin, ...this.footM,
      ...this.upper, ...this.lower, this.light, this.leak);
    this.procedural = [this.cloakMesh, this.torso, this.neck, this.head, ...this.thigh, ...this.shin, ...this.footM, ...this.upper, ...this.lower];
    this.setLuminance(0.5);
    this.reset(0);
    // Low loads a lighter hero (2.5k triangles, two influences); a tier change mid-run keeps the model already loaded.
    if (typeof window !== 'undefined') this.loadHero(core);
  }

  private loadHero(core: THREE.ShaderMaterial): void {
    // The head glows far less than the body: under the hood it reads as a face in shadow, not a bloom blob.
    // On a respawn the body gathers out of light from the feet up: unformed parts are discarded, the forming front burns.
    const frag = core.fragmentShader.replace('uniform vec3 uHot', 'uniform float uNeckY, uForm; varying float vHead; uniform vec3 uHot')
      .replace('uniform float uNeckY, uForm; varying float vHead;', 'uniform float uNeckY, uForm; varying float vHead, vExt;')
      // A body of light, not lit skin: no shading by the facing (one smooth light, no dark turning edge at the seams). A white-gold
      // core runs down the chest and spine and falls off to a warm glow at the limbs; a soft halo brightens the silhouette.
      .replace('float edge = smoothstep(0.0, 0.55, f);', 'float edge = 1.0;')
      .replace('float e = pow(body, 2.5) * (0.1 + 1.2 * flow * flow + 1.6 * veins) + hot * body * 2.5;', `float r = length(vL.xz);
    float torso = smoothstep(uNeckY - 0.75, uNeckY - 0.45, vL.y) * (1.0 - smoothstep(uNeckY - 0.05, uNeckY + 0.05, vL.y));
    float core = exp(-r * r * 45.0) * torso;
    float halo = pow(1.0 - f, 2.0);
    float e = 0.4 + 2.6 * core + 1.0 * hot + 1.1 * halo;`)
      .replace('vec3 c = mix(uEdge, uHot, clamp(hot * 2.0 + veins * 0.5, 0.0, 1.0));', 'vec3 c = mix(uEdge, uHot, clamp(core * 1.5 + hot * 1.5, 0.0, 1.0));')
      .replace('gl_FragColor = vec4(c * e * edge', `e *= 1.0 - 0.8 * smoothstep(uNeckY - 0.02, uNeckY + 0.1, vL.y);
    float front = uForm * 2.6 - vL.y - 0.35 * snoise(vL * 7.0);
    if (front < 0.0) discard;
    e += 6.0 * (1.0 - smoothstep(0.0, 0.12, front)) * step(uForm, 0.999);
    // The head is true shadow inside the hood, as dark as the lining: nothing of the body's light, only a faint warm rim at the chin.
    float hm = smoothstep(0.15, 0.6, vHead);
    // Hands and feet thin into soft light: flat, a little dimmer and warmer, with no shading to pick out knuckles or toes.
    float xt = smoothstep(0.1, 0.8, vExt);
    e = mix(e, 0.75, xt);
    e *= 1.0 - 0.95 * hm; c *= 1.0 - 0.9 * hm;
    c = mix(c, vec3(1.0, 0.9, 0.62), 0.3);
    c = mix(c, vec3(1.0, 0.82, 0.55), 0.5 * xt);
    gl_FragColor = vec4(c * e * edge * (1.0 - hm) + vec3(1.0, 0.8, 0.5) * 0.08 * hm * pow(1.0 - f, 3.0) * (1.0 - smoothstep(uNeckY + 0.04, uNeckY + 0.12, vL.y))`);
    const mat = new THREE.ShaderMaterial({ uniforms: { ...this.coreUniforms, uNeckY: this.neckY, uForm: this.form, uHeadBone: { value: -1 }, uExt: { value: [-1, -1, -1, -1, -1, -1] } }, vertexShader: HERO_VERT, fragmentShader: frag });
    new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).load(new URL(this.low ? 'models/hero-low.glb' : 'models/hero.glb', document.baseURI).href,
      (gltf) => this.attachHero(gltf, mat), undefined, (e) => console.warn('hero model failed to load; keeping the procedural figure', e));
  }

  /** Puts a loaded hero in place of the procedural figure. An asset missing a clip or bone is refused (the fallback stays). */
  attachHero(gltf: { scene: THREE.Group; animations: THREE.AnimationClip[] }, mat: THREE.Material = new THREE.MeshBasicMaterial()): void {
    {
      const model = gltf.scene;
      const names = new Set<string>(); model.traverse((o) => names.add(o.name));
      const missing = [...HERO_CLIPS.filter((c) => !gltf.animations.some((a) => a.name === c)), ...HERO_BONES.filter((b) => !names.has(b))];
      if (missing.length) { console.warn('hero model is missing', missing.join(', '), '; keeping the procedural figure'); return; }
      model.traverse((o) => { if ((o as THREE.Mesh).isMesh) { const m = o as THREE.Mesh; m.material = mat; m.frustumCulled = false; m.renderOrder = 2; } });
      // The head's index in the skeleton, for the head mask in the shader.
      const hu = (mat as THREE.ShaderMaterial).uniforms?.uHeadBone;
      if (hu) model.traverse((o) => { const sk = (o as THREE.SkinnedMesh).isSkinnedMesh ? (o as THREE.SkinnedMesh).skeleton : null; if (sk) { hu.value = sk.bones.findIndex((b) => b.name === 'DEF-head'); (mat as THREE.ShaderMaterial).uniforms.uExt.value = ['handL', 'handR', 'footL', 'footR', 'toeL', 'toeR'].map((n) => sk.bones.findIndex((b) => b.name === `DEF-${n}`)); } });
      model.updateMatrixWorld(true);
      const box = new THREE.Box3().setFromObject(model);
      const root = new THREE.Group();
      model.scale.setScalar(HERO_H / (box.max.y - box.min.y));
      model.position.y = -box.min.y * model.scale.y;
      model.rotation.y = Math.PI / 2; // glTF faces +z; the figure faces +x
      root.add(model);
      this.model = model; this.modelY = model.position.y;
      this.mixer = new THREE.AnimationMixer(model);
      // three strips the dots from node names (DEF-shin.L -> DEF-shinL): key the bones by their original names
      model.traverse((o) => { this.bones[o.name] = o; if ((o as THREE.Bone).isBone) this.rest.push([o, o.quaternion.clone(), o.position.clone()]); });
      this.clipPose = this.rest.map(([, q, v]) => [q.clone(), v.clone()]);
      for (const c of gltf.animations) { const a = this.mixer.clipAction(c); a.play(); a.setEffectiveWeight(0); this.actions.set(c.name as Clip, a); this.weights.set(c.name as Clip, 0); }
      for (const c of ['jump', 'land', 'strike'] as Clip[]) { const a = this.actions.get(c); if (a) { a.setLoop(THREE.LoopOnce, 1); a.clampWhenFinished = true; } }
      for (const c of ['walk', 'run'] as Clip[]) this.actions.get(c)!.timeScale = 0; // timed by the phase, not the clock
      this.hero = root; this.torso0 = 0;
      this.minFoot = Infinity;
      this.walkDist = this.strideOf('walk'); this.runDist = this.strideOf('run');
      this.footRest = this.minFoot; // a foot this close to its lowest point in the gait is on the ground
      this.weights.set('idle', 1); this.clip = 'idle';
      this.actions.get('idle')!.setEffectiveWeight(1);
      this.mixer.update(0); // no bind pose on the first frame, even before the first tick
      for (const o of this.procedural) if (o !== this.cloakMesh) o.visible = false;
      this.group.add(root);
      // The body left behind at a death: a frozen copy of the figure that burns away into light, top first.
      const ghost = cloneRig(root) as THREE.Group, gmat = (mat as THREE.ShaderMaterial).isShaderMaterial ? (mat as THREE.ShaderMaterial).clone() : mat;
      ghost.traverse((o) => { if ((o as THREE.Mesh).isMesh) (o as THREE.Mesh).material = gmat; });
      ghost.visible = false; ghost.matrixAutoUpdate = false;
      this.ghost = { root: ghost, form: (gmat as THREE.ShaderMaterial).uniforms?.uForm ?? { value: 1 }, bones: [] };
      ghost.traverse((o) => { if ((o as THREE.Bone).isBone) this.ghost!.bones.push(o); });
      this.boneSkeleton();
      this.fitLimbs(root);
    }
  }

  /** The radius each cloak collider needs to cover the skin of its limb, measured once from the rest pose (the bind pose's
   *  bones, the same segments the colliders use), so the capsules follow the real body width instead of a guessed one. */
  private fitLimbs(root: THREE.Object3D): void {
    root.updateMatrixWorld(true); this.boneSkeleton();
    const rinv = root.matrixWorld.clone().invert(), v = new THREE.Vector3(), w = new THREE.Vector3();
    const seg: Record<string, [THREE.Vector3, THREE.Vector3]> = {};
    for (const [name, a, b] of LIMBS) seg[name] = [this.joint(a, new THREE.Vector3()), this.joint(b, new THREE.Vector3())];
    const r: Record<string, number[]> = {}, hinv = this.bones['DEF-head'].matrixWorld.clone().invert(), hu = new THREE.Vector3();
    let top = 0;
    root.traverse((o) => {
      const sm = o as THREE.SkinnedMesh;
      if (!sm.isSkinnedMesh) return;
      sm.skeleton.update();
      const pos = sm.geometry.attributes.position, si = sm.geometry.attributes.skinIndex, sw = sm.geometry.attributes.skinWeight;
      const M = new THREE.Matrix4().copy(sm.matrixWorld).premultiply(rinv);
      for (let i = 0; i < pos.count; i++) {
        const j = [si.getX(i), si.getY(i), si.getZ(i), si.getW(i)], wt = [sw.getX(i), sw.getY(i), sw.getZ(i), sw.getW(i)];
        let best = 0; for (let q = 1; q < 4; q++) if (wt[q] > wt[best]) best = q;
        const name = sm.skeleton.bones[j[best]]?.name, sg = name && seg[name];
        if (!sg) continue;
        sm.applyBoneTransform(i, v.fromBufferAttribute(pos, i)); w.copy(v).applyMatrix4(M);
        if (name === 'DEF-head') top = Math.max(top, hu.copy(v).applyMatrix4(sm.matrixWorld).applyMatrix4(hinv).y);
        // distance from the point to the segment A-B (figure frame, with each end's z)
        const [A, B] = sg, abx = B.x - A.x, aby = B.y - A.y, abz = B.z - A.z;
        const t = THREE.MathUtils.clamp(((w.x - A.x) * abx + (w.y - A.y) * aby + (w.z - A.z) * abz) / (abx * abx + aby * aby + abz * abz || 1), 0, 1);
        const dx = w.x - (A.x + abx * t), dy = w.y - (A.y + aby * t), dz = w.z - (A.z + abz * t);
        if (t > 0 && t < 1) (r[name!] ??= []).push(Math.hypot(dx, dy, dz)); // the shaft only: the next capsule covers the joint
      }
    });
    // A high percentile, not the farthest vertex: blend-weighted vertices at a joint (fingers counted as forearm, the jaw as
    // neck) would double a limb; the mesh check keeps the cloak off the skin those few stray past.
    this.headLen = top; this.boneSkeleton();
    for (const [n, d] of Object.entries(r)) { d.sort((a, b) => a - b); this.limbR[n] = d[Math.min(d.length - 1, Math.floor(d.length * 0.99))]; }
  }

  /** Reads the skeleton's joints off the posed hero, in the figure's local frame (index 0 is the far side). */
  private boneSkeleton(): void {
    const root = this.hero!, k = this.skel;
    root.updateMatrixWorld(true);
    this.invRoot.copy(root.matrixWorld).invert();
    const at = (name: string, out: V2) => { const b = this.bones[name]; if (!b) return; this.tv.setFromMatrixPosition(b.matrixWorld).applyMatrix4(this.invRoot); out.x = this.tv.x; out.y = this.tv.y; };
    this.rel('DEF-spine003', this.coreUniforms.uChest.value).z += 0.04;
    at('DEF-hips', k.hip); this.neckY.value = this.rel('DEF-neck', this.tv).y; at('DEF-neck', k.shoulder); at('DEF-head', k.headC); k.headC.y += 0.1;
    (['L', 'R'] as const).forEach((side, i) => {
      at(`DEF-shin${side}`, k.knee[i]); at(`DEF-foot${side}`, k.foot[i]); at(`DEF-toe${side}`, k.toe[i]);
      at(`DEF-forearm${side}`, k.elbow[i]); at(`DEF-hand${side}`, k.hand[i]);
    });
  }

  /** Root-local position of a cloak collider's end: a bone, or HEAD-top, the crown up the head bone's own axis (the
   *  skin's top, measured at load). Uses invRoot as last set. */
  private joint(name: string, out: THREE.Vector3): THREE.Vector3 {
    if (name === 'HEAD-top') return out.set(0, this.headLen || 0.2, 0).applyMatrix4(this.bones['DEF-head'].matrixWorld).applyMatrix4(this.invRoot);
    return this.rel(name, out);
  }

  /** Root-local position of a bone (the figure's frame: feet origin, +x forward, unmirrored). */
  private rel(name: string, out: THREE.Vector3): THREE.Vector3 {
    return out.setFromMatrixPosition(this.bones[name].matrixWorld).applyMatrix4(this.invRoot);
  }

  /** Ground covered in one cycle of a locomotion clip: how far the planted (lower) foot travels back. */
  private strideOf(c: Clip): number {
    const a = this.actions.get(c)!, root = this.hero!, n = 240, T = a.getClip().duration;
    const v = new THREE.Vector3(), feet: { x: number; y: number }[][] = [[], []], at: THREE.Vector3[][] = [[], []];
    a.setEffectiveWeight(1);
    for (let i = 0; i <= n; i++) {
      a.time = (i / n) * T; this.mixer!.update(0); root.updateMatrixWorld(true);
      this.invRoot.copy(root.matrixWorld).invert();
      ['DEF-footL', 'DEF-footR'].forEach((b, k) => { this.rel(b, v); feet[k].push({ x: v.x, y: v.y }); at[k].push(v.clone()); });
    }
    a.setEffectiveWeight(0); a.time = 0;
    // Each foot's own speed in the clip against phase (m per cycle), for the foot filter's cap: from the clip alone.
    this.swing.set(c, at.map((p) => p.slice(0, n).map((q, i) => q.distanceTo(p[i + 1]) * n)));
    // Ground speed of the clip = how fast a planted foot moves back: summed over the samples where a foot is down,
    // per unit of phase in contact. One cycle covers that speed times one whole phase.
    const low = Math.min(...feet.flat().map((s) => s.y));
    this.minFoot = Math.min(this.minFoot, low);
    let dx = 0, dp = 0;
    for (const f of feet) for (let i = 1; i <= n; i++) if (f[i].y < low + 0.035 && f[i - 1].y < low + 0.035) { dx += f[i - 1].x - f[i].x; dp += 1 / n; }
    return Math.max(0.3, dp > 0 ? dx / dp : 1);
  }

  /** Picks the clips for this tick from the movement state and crossfades to them. Walk and run share one phase
   *  that advances with the ground covered, so planted feet hold still at any speed. */
  private animate(dt: number, s: { vx: number; vy: number; grounded: boolean; wallSliding: boolean }): void {
    const v = Math.abs(s.vx);
    let want: Clip | 'loco';
    if (this.hurtT > 0) want = 'hurt';
    else if (this.atkT > 0) want = 'strike';
    else if (s.wallSliding) want = 'fall'; // the airborne clip, with the back arm reaching up the wall (see layers)
    else if (!s.grounded) want = s.vy > 0.5 && this.clip !== 'fall' ? 'jump' : 'fall';
    else if (this.seqKind === 'land' && this.seqT >= 0 && this.seqT < 0.2 && v < 1) want = 'land';
    else want = v > 0.04 ? 'loco' : 'idle'; // the walk steps down to a crawl: its phase follows the ground covered
    const dashing = this.dashAge >= 0 && this.dashAge < this.dashLen;
    if (dashing) want = 'loco'; // the dash is a full sprint, stretched by the squash
    // Walk and run share the phase but not the foot placement at it: the blend between them eases (a dash or a sudden
    // stop would otherwise swing a planted foot across in a tick).
    const runK = this.runK = approach(this.runK, dashing ? 1 : sstep(v, 1.6, 3.8), dt / 0.4);
    // Cadence tops out at a sprint, and the stride holds through a dash streak: the body glides, the feet skim with it.
    this.ph0 = this.phase;
    if (s.grounded) this.phase = frac(this.phase + (1 - this.dashK) * Math.min(v, TUNING.maxSpeed * 1.05) / (mix(this.walkDist, this.runDist, runK) * Math.cos(TURN)) * dt);
    for (const c of ['walk', 'run'] as Clip[]) { const a = this.actions.get(c)!; a.time = this.phase * a.getClip().duration; }
    const clip: Clip = want === 'loco' ? (runK > 0.5 ? 'run' : 'walk') : want;
    if (clip !== this.clip && (clip === 'jump' || clip === 'land' || clip === 'strike' || clip === 'hurt')) {
      const a = this.actions.get(clip)!;
      a.reset();
      if (clip === 'strike') a.timeScale = a.getClip().duration / COMBAT.attackTime;
    }
    this.clip = clip;
    const fast = clip === 'strike' || clip === 'hurt' || dashing;
    for (const [c, a] of this.actions) {
      const target = want === 'loco' ? (c === 'run' ? runK : c === 'walk' ? 1 - runK : 0) : c === want ? 1 : 0;
      const w = approach(this.weights.get(c)!, target, dt / (fast ? 0.05 : 0.15));
      this.weights.set(c, w); a.setEffectiveWeight(w);
    }
    // Start from last tick's clip pose, not rest: the mixer only writes a channel whose value changed, so a held
    // channel must already hold its value (from rest it would show the bind pose for a tick).
    this.rest.forEach(([o], i) => { o.quaternion.copy(this.clipPose[i][0]); o.position.copy(this.clipPose[i][1]); });
    this.mixer!.update(dt);
    this.rest.forEach(([o], i) => { this.clipPose[i][0].copy(o.quaternion); this.clipPose[i][1].copy(o.position); });
    // The walk and run clips' own foot speed this tick, from their tables at the phase covered and their weights: the cap
    // never clips it. Nothing posed after the clips (the turn, the layers, the IK, the filter) can raise it.
    const dp = frac(this.phase - this.ph0);
    if (dp < 0.5) this.cDp += dp;
    [0, 1].forEach((k) => {
      let peak = 0;
      for (let j = 0; j <= 4; j++) for (const c of ['walk', 'run'] as Clip[]) {
        const tab = this.swing.get(c)?.[k]; if (!tab) continue;
        peak = Math.max(peak, (this.weights.get(c) ?? 0) * tab[Math.floor(frac(this.ph0 + dp * j / 4) * tab.length) % tab.length]);
      }
      // Over the ticks since the last drawn frame: the highest speed at any phase covered, and the phase covered.
      if (dp < 0.5) { this.cPeak[k] = Math.max(this.cPeak[k], peak); this.lastStep[k] = peak * dp / dt; }
    });
  }

  /** Plants the model's feet. The pelvis drops to the lower foot's ground and sinks on a landing. A foot that touches down
   *  is locked where it landed, in world space, and held there by two-bone IK until the clip lifts it (or the leg
   *  would overstretch); a released foot eases back to the clip. Feet out of contact are lifted to their own ground.
   *  Each tick decides the locks (commit); each frame solves again for the interpolated pose without changing them, so a
   *  planted foot holds between ticks too. */
  private legIK(p: Pose, k: number, commit = true): void {
    const model = this.model!, root = this.hero!;
    model.position.y = this.modelY;
    root.updateMatrixWorld(true);
    this.invRoot.copy(root.matrixWorld).invert();
    this.place(p, this.frame); this.frame.updateMatrix(); this.frame.matrix.multiply(this.heroLocal(p.turn, this.tm)); // the body's own frame
    const G = this.frame.matrix, Gi = this.frameInv.copy(G).invert();
    const toRoot = (w: THREE.Vector3) => w.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(Gi)), toWorld = (r: THREE.Vector3) => r.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(G));
    const originY = p.ry - CHAR_FOOT;
    const f = [this.rel('DEF-footL', new THREE.Vector3()), this.rel('DEF-footR', new THREE.Vector3())];
    if (commit) this.clipFoot = [f[0].y, f[1].y];
    const groundAt = (v: THREE.Vector3) => { const w = v.clone().applyMatrix4(G); return this.surface(w.x, originY) - originY; };
    const d = f.map((v) => k > 0.001 ? THREE.MathUtils.clamp(groundAt(v), -0.4, 0.4) : 0);
    const dip = Math.max(0, p.crouch) * 0.8 * k;
    const base = Math.max(0, -Math.min(d[0], d[1])) * k + dip;
    let drop = base;
    // A held foot (locked, or released and still easing back) the leg cannot reach pulls the pelvis down until it can (the
    // leg never straightens past 99%), but only a few cm past what the terrain needs: a lock that wants more lets go.
    const SAG = 0.04, letGo = [false, false];
    (['L', 'R'] as const).forEach((side, i) => {
      const L = this.lock[i];
      if (!L.on && L.off.lengthSq() < 1e-6) return;
      const want = L.on ? this.held(L.w, f[i], d[i] * k, G, Gi) : f[i].clone().add(toRoot(L.off)), hip = this.rel(`DEF-thigh${side}`, new THREE.Vector3()), knee = this.rel(`DEF-shin${side}`, new THREE.Vector3());
      const len = (hip.distanceTo(knee) + knee.distanceTo(f[i])) * 0.99, dx = want.x - hip.x, dz = want.z - hip.z;
      const need = (hip.y - want.y) - Math.sqrt(Math.max(0, len * len - dx * dx - dz * dz));
      if (commit && L.on && need > base + SAG * 0.5) letGo[i] = true; // the tick lets go early, so frames between ticks still reach
      else drop = Math.max(drop, need);
    });
    drop = Math.min(drop, base + SAG);
    model.position.y = this.modelY - drop;
    root.updateMatrixWorld(true);
    (['L', 'R'] as const).forEach((side, i) => {
      const L = this.lock[i];
      const cur = this.rel(`DEF-foot${side}`, new THREE.Vector3());
      const delta = new THREE.Vector3(0, (d[i] * k + drop), 0); // free foot: lifted onto its own ground
      if (!L.on) delta.add(toRoot(L.off));
      const shown = cur.y + delta.y - d[i] * k; // the shown foot's height over its own ground
      // Down when the shown foot reaches the ground; up only once the clip's foot is well clear (the heel peels in between).
      // Mid-turn a low foot plants sooner, so the body pivots over it instead of sweeping it round.
      const contact = this.onGround && this.dashK < 0.5 && (L.on ? f[i].y < this.footRest + (this.fspeed > 3 ? 0.1 : 0.08) : shown < this.footRest + 0.06);
      if (commit && L.wait && (f[i].y > this.footRest + 0.08 || !this.onGround)) L.wait = false; // lifted clear, or off the ground
      if (commit && contact && !L.on && !L.wait) { L.on = true; L.off.set(0, 0, 0); L.w.copy(this.drawn[i] ?? cur.clone().add(delta).applyMatrix4(G)); } // held where it was last drawn
      if (L.on) {
        delta.subVectors(this.held(L.w, cur, d[i] * k + drop, G, Gi), cur);
        // Let go once the clip lifts the foot, or once the held spot is 60 cm from the clip's foot along the ground in
        // world space (the root frame squeezes depth during a turn).
        const gap = cur.clone().add(delta).applyMatrix4(G).sub(cur.clone().applyMatrix4(G));
        if (commit && (!contact || Math.hypot(gap.x, gap.z) > 0.6)) letGo[i] = true;
      }
      if (commit && !L.on) { // height first, so the heel peels with the clip; along the ground only once the clip's foot is in its swing
        const clear = this.onGround ? sstep(f[i].y, this.footRest + 0.08, this.footRest + 0.16) : 1; // in the air it eases out too
        const n = L.off.length(), cut = Math.min(0.25 * clear * n, 0.06); // eased out, a few cm a tick at most
        if (n > 0) L.off.multiplyScalar((n - cut) / n);
      }
      if (delta.lengthSq() > 2.5e-5) this.twoBoneIK(this.bones[`DEF-thigh${side}`], this.bones[`DEF-shin${side}`], this.bones[`DEF-foot${side}`], delta);
      // A foot let go keeps where the leg actually put it (not a spot it could not reach), as an offset from the clip.
      if (letGo[i]) { root.updateMatrixWorld(true); this.release(L, toWorld(this.rel(`DEF-foot${side}`, new THREE.Vector3()).sub(cur))); }
    });
  }

  /** The clip's own foot heights (root frame, before IK) as this tick left them. */
  private clipFoot = [0, 0];

  /** Unlocks a foot where it is shown: its offset from the clip then eases out over the next ticks (height is the clip's). */
  private release(L: { on: boolean; wait: boolean; off: THREE.Vector3 }, world: THREE.Vector3): void { L.on = false; L.wait = true; L.off.set(world.x, 0, world.z); }

  /** Root-frame target for a locked foot: its locked world x and z (the turn mixes depth into world x), its height
   *  from the clip plus `lift`, so the heel still peels while the foot holds its place. */
  private held(w: THREE.Vector3, clip: THREE.Vector3, lift: number, G: THREE.Matrix4, Gi: THREE.Matrix4): THREE.Vector3 {
    const t = clip.clone(); t.y += lift; t.applyMatrix4(G);
    t.x = w.x; t.z = w.z;
    return t.applyMatrix4(Gi);
  }

  /** Rotates a bone by `angle` about a root-frame axis (z: in the figure's plane, + tips +x up; y: turns +x away from the eye). */
  private turn(name: string, axis: THREE.Vector3, angle: number): void {
    const o = this.bones[name]; if (!o || Math.abs(angle) < 1e-4) return;
    const g = new THREE.Quaternion(); new THREE.Matrix4().multiplyMatrices(this.invRoot, o.matrixWorld).decompose(this.tv, g, new THREE.Vector3());
    o.quaternion.multiply(g.clone().invert().multiply(new THREE.Quaternion().setFromAxisAngle(axis, angle)).multiply(g));
    o.updateMatrixWorld(true);
  }

  /** Pose layers the clips lack: the dash's streak (body pitched into it, arms swept back), the back hand reaching up
   *  a wall, and the head turning towards whatever is nearest. */
  private layers(dt: number, p: Pose): void {
    const root = this.hero!;
    root.updateMatrixWorld(true); this.invRoot.copy(root.matrixWorld).invert();
    const Z = new THREE.Vector3(0, 0, 1), Y = new THREE.Vector3(0, 1, 0);
    const streak = this.dashAge >= COMBAT.dashWindup && this.dashAge < this.dashLen;
    this.dashK = approach(this.dashK, streak ? 1 : 0, dt / (streak ? 0.06 : 0.18)); // into the dash pose at once; out of it over 180 ms, never in one frame
    const dk = this.dashK * this.dashK * (3 - 2 * this.dashK);
    if (dk > 0) {
      this.turn('DEF-spine001', Z, -0.3 * dk); this.turn('DEF-spine003', Z, -0.25 * dk);
      for (const sd of ['L', 'R']) { this.turn(`DEF-upper_arm${sd}`, Z, -1.3 * dk); this.turn(`DEF-forearm${sd}`, Z, 0.3 * dk); }
    }
    if (p.wallK > 0.01) { this.turn('DEF-upper_armR', Z, 2.6 * p.wallK); this.turn('DEF-forearmR', Z, 0.4 * p.wallK); this.turn('DEF-spine003', Z, 0.12 * p.wallK); }
    // Look: pitch towards the target; one behind turns the head over the shoulder, towards the eye.
    let pitch = 0, yaw = 0;
    const t = this.lookAt;
    if (t && this.dashK < 0.5 && this.atkT <= 0) {
      const dx = (t.x - p.rx) * this.facing, dy = t.y - (p.ry - CHAR_FOOT + 1.6);
      pitch = THREE.MathUtils.clamp(Math.atan2(dy, Math.abs(dx)), -0.5, 0.45);
      yaw = dx < 0 ? -0.9 : 0;
    }
    // At rest: a slow breath lifts the chest and shoulders, and now and then the head glances back over the shoulder.
    this.breath += dt;
    const rest = p.idle * (1 - p.air) * (1 - dk);
    if (rest > 0.01 && !t) {
      const b = Math.sin(this.breath * 1.6) * rest;
      this.turn('DEF-spine003', Z, -0.035 * b); this.turn('DEF-neck', Z, 0.02 * b);
      // A relaxed stance: the weight rests on one leg (the hips drop to it, the spine counters it).
      // Only standing still (not creeping), so a held foot is never dragged by the shift.
      this.still = approach(this.still, this.fspeed < 0.02 ? 1 : 0, dt * 3);
      const settled = rest ** 4 * this.still;
      this.turn('DEF-hips', Z, 0.035 * settled); this.turn('DEF-spine001', Z, -0.03 * settled);
      for (const sd of ['L', 'R']) this.turn(`DEF-forearm${sd}`, Z, -0.4 * rest); // the arms hang loose at the sides
      for (const sd of ['L', 'R']) this.turn(`DEF-shoulder${sd}`, Z, 0.03 * b);
      yaw += -0.7 * rest * sstep(Math.sin(this.breath * 0.37), 0.85, 0.97);
    }
    if (this.hero && p.turn < 0) yaw = -yaw; // facing left the body shows its other side: the eye is towards -z
    this.lookP.step(pitch, 60, 13, dt); this.lookY.step(yaw, 60, 13, dt);
    this.turn('DEF-neck', Y, this.lookY.v * 0.4); this.turn('DEF-head', Y, this.lookY.v * 0.6);
    this.turn('DEF-head', Z, this.lookP.v);
  }

  /** The nearest enemy, for the head to follow (null: look ahead). Set by Game every few ticks. */
  look(x: number | null, y = 0): void { this.lookAt = x === null ? null : { x, y }; }

  /** A hit: the flinch clip and a recoil away from the blow. */
  hurt(fromX: number): void {
    this.hurtT = 0.3; this.sp.lean.vel -= 2.5 * Math.sign((this.cur.rx - fromX) * this.facing || 1); this.sp.crouch.vel += 0.4;
  }

  /** Moves the foot of a thigh-shin-foot chain by `delta` (root frame), keeping the knee in its plane. */
  private twoBoneIK(a: THREE.Object3D, b: THREE.Object3D, c: THREE.Object3D, delta: THREE.Vector3): void {
    const A = this.rel(a.name, new THREE.Vector3()), B = this.rel(b.name, new THREE.Vector3()), C = this.rel(c.name, new THREE.Vector3());
    const T = C.clone().add(delta);
    const lab = B.distanceTo(A), lcb = C.distanceTo(B), lat = THREE.MathUtils.clamp(T.distanceTo(A), 0.01, lab + lcb - 0.001);
    const ang = (u: THREE.Vector3, w: THREE.Vector3) => Math.acos(THREE.MathUtils.clamp(u.clone().normalize().dot(w.clone().normalize()), -1, 1));
    const AC = C.clone().sub(A), AB = B.clone().sub(A), BA = A.clone().sub(B), BC = C.clone().sub(B), AT = T.clone().sub(A);
    const acab0 = ang(AC, AB), babc0 = ang(BA, BC);
    const acab1 = Math.acos(THREE.MathUtils.clamp((lcb * lcb - lab * lab - lat * lat) / (-2 * lab * lat), -1, 1));
    const babc1 = Math.acos(THREE.MathUtils.clamp((lat * lat - lab * lab - lcb * lcb) / (-2 * lab * lcb), -1, 1));
    const ax0 = AC.clone().cross(AB).normalize();
    if (ax0.lengthSq() < 0.5) return;
    const r0 = new THREE.Quaternion().setFromAxisAngle(ax0, acab1 - acab0);
    const r1 = new THREE.Quaternion().setFromAxisAngle(ax0, babc1 - babc0);
    // A rotation r in the root frame, applied to a bone: local *= inv(g) * r * g, g the bone's root-frame rotation.
    const relQ = (o: THREE.Object3D) => { const m = new THREE.Matrix4().multiplyMatrices(this.invRoot, o.matrixWorld); const q = new THREE.Quaternion(); m.decompose(new THREE.Vector3(), q, new THREE.Vector3()); return q; };
    const ga = relQ(a), gb = relQ(b), gc0 = relQ(c);
    const apply = (o: THREE.Object3D, g: THREE.Quaternion, r: THREE.Quaternion) => o.quaternion.multiply(g.clone().invert().multiply(r).multiply(g));
    apply(a, ga, r0); apply(b, gb, r1);
    a.updateMatrixWorld(true);
    // Then swing the whole leg about the hip so the (now correctly long) hip-foot line points at the target.
    const AC2 = this.rel(c.name, new THREE.Vector3()).sub(A), ax1 = AC2.clone().cross(AT).normalize();
    if (ax1.lengthSq() > 0.5) { apply(a, relQ(a), new THREE.Quaternion().setFromAxisAngle(ax1, ang(AC2, AT))); a.updateMatrixWorld(true); }
    // The foot keeps its root-frame rotation: flat on the ground, not tilted by the knee's new bend.
    c.quaternion.multiply(relQ(c).invert().multiply(gc0));
  }

  /** Places the figure standing at rest on the terrain at x, cloak hanging still. */
  reset(x: number): void {
    const p = this.cur;
    Object.assign(p, newPose(), { rx: x, ry: this.ground.height(x) + CHAR_FOOT, squash: 1, idle: 1, turn: 1, S: 0.3, D: 0.6, armL: 0.06, armR: -0.04, elbowL: 0.15, elbowR: 0.15 });
    const g = this.ghost;
    if (g && this.drawn[0] && this.group.parent) { // a respawn, not the first placement: leave the old body to burn away
      this.hero!.updateMatrixWorld(true);
      this.rest.forEach(([o], i) => { g.bones[i].quaternion.copy(o.quaternion); g.bones[i].position.copy(o.position); });
      g.root.matrix.copy(this.hero!.matrixWorld); g.root.matrixWorldNeedsUpdate = true;
      if (g.root.parent !== this.group.parent) this.group.parent.add(g.root);
      g.root.visible = true; g.form.value = 1;
      let gm: THREE.ShaderMaterial | undefined;
      g.root.traverse((o) => { if ((o as THREE.Mesh).isMesh) gm = (o as THREE.Mesh).material as THREE.ShaderMaterial; });
      gm?.uniforms?.uInvGroup?.value.copy(g.root.matrix).invert(); // its light and its burn read the body where it fell
    }
    for (const L of this.lock) { L.on = false; L.wait = false; L.off.set(0, 0, 0); }
    this.drawn = [null, null]; this.foff = [new THREE.Vector3(), new THREE.Vector3()]; this.prevRel = [null, null]; this.prevDrawn = [null, null]; this.cPeak = [0, 0]; this.cDp = 0; this.lastStep = [0, 0]; this.hipDrop = 0; this.fT = NaN; this.fRx = NaN;
    this.facing = 1; this.form.value = 0; this.hurtT = 0; this.dashK = 0;
    if (!this.mixer) this.solve(p, this.skel);
    this.cloth.reset(this.clothBody(p), { ox: p.rx, oy: p.ry - CHAR_FOOT, facing: 1, turn: TURN });
    Object.assign(this.prev, p); Object.assign(this.view, p);
    this.syncPose(this.view, 0);
  }

  /** Simulation tick, 1/60 s. `s` is the body state after the controller step. */
  tick(dt: number, s: { x: number; y: number; vx: number; vy: number; grounded: boolean; wall: -1 | 0 | 1; wallSliding: boolean; jumped: boolean; landed: boolean; maxSpeed: number }): void {
    Object.assign(this.prev, this.cur);
    const p = this.cur, sp = this.sp;
    p.rx = s.x; p.ry = s.y;
    const v = Math.abs(s.vx);

    // Facing: the way the figure moves; on a wall, its back to the wall. Turning takes about a seventh of a second.
    if (s.wallSliding) this.facing = -s.wall;
    else if (v > 0.02) this.facing = Math.sign(s.vx); // even a creep faces where it goes (the feet lock along it)
    this.simPrev = this.simT; this.simT += dt;
    const lastTurn = p.turn;
    p.turn = THREE.MathUtils.clamp(p.turn + Math.sign(this.facing - p.turn) * Math.min(Math.abs(this.facing - p.turn), dt * 2 / 0.12), -1, 1); // 180 degrees in 120 ms
    if (Math.sign(p.turn) !== Math.sign(lastTurn) && p.turn !== 0) this.cloth.flip();

    // Gait parameters from ground speed: a walk (long stance, low feet) blends into a run (short stance, flight
    // phase, high heel recovery). Stride S is in local units (world distance / cos of the turn).
    p.runK = sstep(v, 1.6, 3.8);
    p.D = mix(0.6, 0.31, p.runK);
    p.S = mix(0.3, 0.82, sstep(v, 0, 2.6));
    p.H = mix(0.06, 0.24, p.runK);
    if (s.grounded) p.cyc += ((v / Math.cos(TURN)) * p.D / p.S) * dt;
    p.idle = approach(p.idle, s.grounded && v < 0.25 ? 1 : 0, dt * 5);

    p.air = sp.air.step(s.grounded ? 0 : 1, 110, 18, dt);
    p.rise = approach(p.rise, s.vy > 0.5 ? 1 : 0, dt * 7);
    p.wallK = approach(p.wallK, s.wallSliding ? 1 : 0, dt * 8);
    // On a wall the drawn body stands a hand off it (the back towards it), so the cloak hangs between them, not crushed flat.
    p.rx = s.x + this.facing * WALL_GAP * p.wallK;

    // Landing sinks into the knees in proportion to the fall; take-off extends.
    if (s.landed) { sp.crouch.vel += 0.075 * Math.min(18, Math.abs(this.prevVy)); sp.lean.vel += 0.03 * Math.min(18, Math.abs(this.prevVy)); }
    if (s.jumped) sp.crouch.vel -= 0.6;
    p.crouch = sp.crouch.step(0, 170, 15, dt);
    if (s.jumped) { this.seqT = 0; this.seqKind = 'jump'; }
    if (s.landed) { this.seqT = 0; this.seqKind = 'land'; }
    let sq = 1;
    if (this.seqT >= 0) {
      this.seqT += dt;
      sq = this.seqKind === 'jump' ? (this.seqT < 0.08 ? 1.07 : 1) : this.seqT < 0.06 ? 0.93 : 1;
      if (this.seqT > 0.3) this.seqT = -1;
    }
    if (this.dashAge >= 0) sq = this.dashAge < COMBAT.dashWindup ? 0.8 : this.dashAge < this.dashLen ? 0.62 : 1;
    p.squash = sp.squash.step(sq, 260, 18, dt);

    // Lean: into the run, into acceleration, back on take-off, forward when dropping; flat against a wall.
    const accel = (s.vx - this.prevVx) / dt;
    this.prevVx = s.vx; this.prevVy = s.vy;
    const groundLean = 0.04 + 0.16 * p.runK * (v / s.maxSpeed) + THREE.MathUtils.clamp(accel * this.facing * 0.012, -0.22, 0.22);
    const airLean = mix(0.1, -0.06, p.rise);
    const leanT = mix(mix(groundLean, airLean, p.air), -0.08, p.wallK);
    let leanTarget = leanT;
    if (this.atkT > 0 && COMBAT.attackTime - this.atkT < COMBAT.attackStrike) leanTarget -= 0.22; // coil back before the strike
    if (this.dashAge >= 0 && this.dashAge < COMBAT.dashWindup) leanTarget -= 0.3;
    else if (this.dashAge >= 0 && this.dashAge < this.dashLen) leanTarget = 0.75;
    p.lean = sp.lean.step(leanTarget, 70, 11, dt);
    p.head = sp.head.step(-0.7 * p.lean, 90, 12, dt); // the head stays near level

    // Arms swing against the legs as a smooth pendulum, a beat behind them (left arm forward with the right leg);
    // the forearm lags the upper arm through softer springs. Amplitude varies a little from stride to stride.
    const lagC = p.cyc - 0.05;
    const nL = Math.cos(2 * Math.PI * lagC), nR = -nL;
    const amp = mix(0.3, 0.75, p.runK) * (1 - p.idle) * (1 + 0.12 * (strideNoise(p.cyc) - 0.5));
    const elb = mix(0.25, 1.25, p.runK);
    let aL = -amp * nL + 0.06 * p.idle, aR = -amp * nR - 0.04 * p.idle;
    let eL = mix(elb + 0.35 * Math.max(0, aL), 0.15, p.idle), eR = mix(elb + 0.35 * Math.max(0, aR), 0.15, p.idle);
    // Air: arms rise on the way up, open out for balance on the way down. Wall: the back hand reaches up the wall.
    aL = mix(aL, mix(1.0, 1.8, p.rise), p.air); aR = mix(aR, mix(-0.9, 0.7, p.rise), p.air);
    eL = mix(eL, mix(0.35, 0.6, p.rise), p.air); eR = mix(eR, mix(0.3, 0.8, p.rise), p.air);
    aL = mix(aL, -2.5, p.wallK); aR = mix(aR, 0.55, p.wallK); eL = mix(eL, 0.2, p.wallK); eR = mix(eR, 0.9, p.wallK);
    // Swing: the right arm pulls back (anticipation), snaps forward at the strike, then the spring carries it through.
    // Swing: the near arm coils up and back with the body (anticipation), snaps down through the arc at the strike,
    // and a soft spring carries it on past the target (follow-through) before the gait takes it back.
    this.atkT = Math.max(0, this.atkT - dt); this.atkAge += dt;
    let armK = 150, armC = 15, elbK = 0.45; // loose shoulders, looser elbows: follow-through
    if (this.atkT > 0) {
      const t = COMBAT.attackTime - this.atkT;
      elbK = 1;
      if (t < COMBAT.attackStrike) { aR = 3.5; eR = 1.5; aL = -0.6; eL = 0.9; armK = 260; }
      else if (t < COMBAT.attackStrike + 0.1) { aR = 0.35; eR = 0.1; aL = 0.9; eL = 0.4; armK = 900; armC = 34; }
      else { aR = 0.7; eR = 0.35; armK = 120; armC = 13; }
      if (Math.abs(t - COMBAT.attackStrike) < dt / 2) { sp.lean.vel += 2.4; sp.crouch.vel += 0.5; }
    }
    // Flare Dash: gather low and back, then stretch flat into the streak, arms swept behind; the springs overshoot on exit.
    if (this.dashAge >= 0) {
      this.dashAge += dt;
      const streak = this.dashAge >= COMBAT.dashWindup && this.dashAge < this.dashLen;
      if (streak) { aL = aR = -1.9; eL = eR = 0.3; }
      if (this.dashAge > this.dashLen + 0.3) this.dashAge = -1;
    }
    const dashing = this.dashAge >= 0 && this.dashAge < this.dashLen;
    const glow = dashing && this.dashAge >= COMBAT.dashWindup ? 1.4 : 1;
    this.light.intensity = this.lightBase * this.dimK * glow; this.leak.intensity = this.light.intensity * 0.5;
    p.armL = sp.armL.step(aL, armK, armC, dt); p.armR = sp.armR.step(aR, armK, armC, dt);
    this.flashAge += dt; this.flash.intensity = this.flashPeak * Math.exp(-this.flashAge * 16);
    p.elbowL = sp.elbowL.step(eL, armK * elbK, armC * Math.sqrt(elbK), dt); p.elbowR = sp.elbowR.step(eR, armK * elbK, armC * Math.sqrt(elbK), dt);
    // The arc's head follows the swing: still during the coil, a fast sweep at the strike, then it fades in place.
    {
      const t = this.atkAge - COMBAT.attackStrike;
      this.arcU.uHead.value = mix(ARC_A0, ARC_A1, sstep(t, 0, 0.075));
      this.arcU.uFade.value = this.atkAge < COMBAT.attackTime + 0.1 ? sstep(t, -0.02, 0.01) * Math.exp(-Math.max(0, t - 0.05) * 22) : 0;
      this.arcPrevX = this.arcX; this.arcPrevY = this.arcY;
      this.arcX = p.rx + this.facing * 0.05; this.arcY = p.ry - CHAR_FOOT + 1.05; // pivot at the chest of the lunge; the sweep ends forward at knee height
      this.arcFace = this.facing;
    }

    // Cloak hangs from this tick's skeleton, collides with it, the ground and the walls.
    if (!this.mixer) this.solve(p, this.skel); // the hero's joints come from its bones instead
    if (this.mixer) {
      if (this.ghost?.root.visible) { const f = this.ghost.form; f.value = Math.max(0, f.value - dt / 0.7); if (f.value <= 0) this.ghost.root.visible = false; }
      this.hurtT = Math.max(0, this.hurtT - dt); this.form.value = Math.min(1, this.form.value + dt / 0.7);
      this.onGround = s.grounded; this.animate(dt, s); this.legIK(p, (1 - p.air)); this.layers(dt, p); this.boneSkeleton();
    }
    this.cloth.step(dt, this.clothBody(p), { ox: p.rx, oy: p.ry - CHAR_FOOT, facing: Math.sign(p.turn) || 1, turn: TURN }, this.ground, this.boxes);
  }

  /** Starts the swing (anticipation, strike light, lean into the blow). Called by Game on an attack press. */
  punch(): void {
    this.atkT = COMBAT.attackTime; this.atkAge = 0;
    this.sp.crouch.vel += 0.25; // sinks into the coil
  }

  /** Lights the flash at a world point; it decays with the swing clock. */
  flashAt(x: number, y: number, peak: number): void {
    this.flash.position.set(x, y, 0.4); this.flashPeak = peak; this.flashAge = 0;
  }

  /** Starts the Flare Dash pose. dir is the dash direction. */
  private dashLen: number = COMBAT.dashTime;
  dash(dir: number, len: number = COMBAT.dashTime): void { this.dashLen = len; this.dashAge = 0; this.facing = dir; this.sp.crouch.vel += 0.6; }

  /** Freezes the pose for hit-stop: the next render shows exactly this tick. */
  freeze(): void { Object.assign(this.prev, this.cur); this.arcPrevX = this.arcX; this.arcPrevY = this.arcY; }

  /** Render frame: interpolates the last two ticks by alpha in [0,1) and writes the meshes. */
  render(alpha: number): void {
    lerpPose(this.view, this.prev, this.cur, alpha);
    const t = this.simPrev + alpha * (this.simT - this.simPrev);
    this.fdt = Number.isNaN(this.fT) ? 0 : Math.max(0, t - this.fT); this.fT = t;
    if (this.fdt > 0) this.fspeed = Math.abs(this.view.rx - this.fRx) / this.fdt;
    this.fRx = this.view.rx;
    if (this.mixer) { this.rest.forEach(([o], i) => { o.quaternion.copy(this.clipPose[i][0]); o.position.copy(this.clipPose[i][1]); }); this.legIK(this.view, 1 - this.view.air, false); this.layers(0, this.view); } // the feet, for this frame's pose
    this.syncPose(this.view, alpha);
    if (this.mixer) { this.group.updateMatrixWorld(true); this.footFilter(); this.drawn = [0, 1].map((k) => new THREE.Vector3().setFromMatrixPosition(this.bones[k ? 'DEF-footR' : 'DEF-footL'].matrixWorld)); }
    // The drawn legs are the filtered ones, not the tick's: the cloak is drawn out of this frame's capsules.
    if (this.hero) this.cloth.render(alpha, this.limbR['DEF-hips'] !== undefined ? this.limbCapsules(this.heroLocal(this.view.turn, this.tm3)) : undefined);
  }

  /** Solves the skeleton for a pose, in the figure's local frame. */
  private solve(p: Pose, k: Skeleton): void {
    const originX = p.rx, originY = p.ry - CHAR_FOOT;
    const tau = p.turn;
    const groundAt = (lx: number) => this.surface(originX + lx * tau * Math.cos(TURN * tau), originY) - originY;
    const u0 = frac(p.cyc);
    const gait = [gaitFoot(u0, p.S, p.D, p.H), gaitFoot(frac(p.cyc + 0.5), p.S, p.D, p.H)];
    const idleX = [-0.06, 0.1];
    const gx = gait.map((g, i) => mix(g.x, idleX[i], p.idle));
    const lift = gait.map((g) => g.lift * (1 - p.idle));
    const gy = gx.map(groundAt);

    // Pelvis: lowest just after each foot lands (the knee takes the load), surging back at the catch and forward
    // at push-off; the torso pitches with it a beat later and the head counters both to stay level. Stance knees
    // never lock straight. A small stride-to-stride variation keeps it from looking machined.
    const go = (1 - p.idle) * (1 - p.air);
    const nz = 1 + 0.25 * (strideNoise(p.cyc) - 0.5);
    const step2 = 4 * Math.PI * (u0 - p.D / 2);
    const w = Math.cos(step2);
    const bob = go * nz * (p.runK * -0.05 * w + (1 - p.runK) * 0.018 * w);
    const hipGround = Math.min(gy[0], gy[1]) + mix(0.78, mix(0.75, 0.69, p.runK), 1 - p.idle) + bob - p.crouch;
    const hipY = mix(hipGround, 0.8 - p.crouch, p.air);
    k.hip.x = 0.03 * p.runK + go * mix(0.012, 0.03, p.runK) * Math.sin(step2); k.hip.y = hipY;
    const lean = p.lean + go * nz * mix(0.025, 0.05, p.runK) * Math.cos(step2 - 0.9);
    const sL = Math.sin(lean), cL = Math.cos(lean);
    k.shoulder.x = k.hip.x + TORSO * sL; k.shoulder.y = hipY + TORSO * cL;
    const headA = p.lean + p.head - 0.8 * (lean - p.lean);
    k.headC.x = k.shoulder.x + NECK * Math.sin(headA); k.headC.y = k.shoulder.y + NECK * Math.cos(headA);

    // Feet in the air, relative to the hip: knees up on the rise, legs reaching down on the fall, one foot
    // braced back against the wall in a slide.
    const airFoot = [
      { x: mix(mix(0.14, 0.24, p.rise), -0.22, p.wallK), y: mix(mix(-0.7, -0.52, p.rise), -0.58, p.wallK) },
      { x: mix(mix(-0.08, -0.2, p.rise), 0.1, p.wallK), y: mix(mix(-0.77, -0.66, p.rise), -0.77, p.wallK) },
    ];
    const us = [u0, frac(p.cyc + 0.5)];
    for (let i = 0; i < 2; i++) {
      // Foot roll: heel strikes with the toe up (more in a walk), rolls flat, then the heel peels up and the foot
      // pivots on a planted toe to push off; early in the swing the toe still trails down.
      const u = us[i];
      let roll: number, peel = 0;
      if (u < p.D) {
        const q = u / p.D;
        roll = q < 0.18 ? -mix(0.35, 0.15, p.runK) * (1 - q / 0.18) : q > 0.6 ? mix(0.6, 1.0, p.runK) * sstep(q, 0.6, 1) : 0;
      } else {
        const sw = (u - p.D) / (1 - p.D);
        roll = mix(mix(0.6, 1.0, p.runK), 0.9, sstep(sw, 0, 0.35));
        peel = 0.12 * Math.sin(mix(0.6, 1.0, p.runK)) * (1 - sstep(sw, 0, 0.3));
      }
      roll *= go;
      const groundToe = { x: gx[i] + 0.12, y: gy[i] };
      let fx: number, fy: number;
      if (roll > 0 && u < p.D) { fx = groundToe.x - 0.12 * Math.cos(roll); fy = groundToe.y + 0.12 * Math.sin(roll); }
      else { fx = gx[i]; fy = gy[i] + lift[i] + peel * go; }
      fx = mix(fx, k.hip.x + airFoot[i].x, p.air);
      fy = mix(fy, hipY + airFoot[i].y, p.air);
      k.foot[i].x = fx; k.foot[i].y = fy;
      twoBone(k.hip, k.foot[i], LEG, LEG, k.knee[i]);
      const a = mix(u < p.D ? roll : Math.max(roll, Math.min(1, lift[i] * 6)), 0.8, p.air);
      k.toe[i].x = k.foot[i].x + 0.12 * Math.cos(a); k.toe[i].y = k.foot[i].y - 0.12 * Math.sin(a);
    }
    const along = (a: number, len: number, base: V2, out: V2) => { out.x = base.x + len * Math.sin(a); out.y = base.y - len * Math.cos(a); };
    const arms: [number, number][] = [[p.armL, p.elbowL], [p.armR, p.elbowR]];
    arms.forEach(([a, e], i) => { along(a + p.lean, ARM_UP, k.shoulder, k.elbow[i]); along(a + e + p.lean, ARM_LO, k.elbow[i], k.hand[i]); });
  }

  /** Height the feet stand on at world x: terrain, or the top of a level box the feet are at or above. */
  private surface(wx: number, feetY: number): number { return surfaceAt(this.ground, wx, feetY); }

  /** The drape is fitted to the hero's own torso as first posed (its idle at spawn), not the stick figure's: only a stretch or squash from that moves the hood, kept within 15%. */
  private torso0 = 0;
  /** Fitted skin radius of each limb about its cloak collider axis (see fitLimbs). */
  private limbR: Record<string, number> = {};
  private readonly capA = new THREE.Vector3(); private readonly capB = new THREE.Vector3();
  /** Head bone origin to crown along its axis, in its own units (fitLimbs). */
  private headLen = 0;
  private torsoK(len: number): number { if (!(len > 0)) return 1; if (!(this.torso0 > 0)) this.torso0 = len; return Math.min(1.15, Math.max(0.85, len / this.torso0)); }

  private clothBody(p: Pose): ClothBody {
    // The skeleton is in the body's frame; the cloak hangs in the group's, which the hero's root turns and mirrors against.
    const k = this.skel, H = this.heroLocal(p.turn, new THREE.Matrix4()), v = new THREE.Vector3();
    const g = (a: V2, z = 0) => v.set(a.x, a.y, z).applyMatrix4(H).clone();
    const cap = (a: V2, b: V2, z: number, r: number): Capsule => { const A = g(a, z), B = g(b, z); return { ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, r }; };
    const hip = g(k.hip), sh = g(k.shoulder), hd = g(k.headC);
    return {
      hipX: hip.x, hipY: hip.y, lean: this.hero ? Math.atan2(sh.x - hip.x, sh.y - hip.y) : p.lean,
      head: this.hero ? Math.atan2(hd.x - sh.x, hd.y - sh.y) - Math.atan2(sh.x - hip.x, sh.y - hip.y) : p.head, shapeK: 1 - 0.6 * p.air, // looser in the air, so it bends and billows instead of holding the drape
      torsoK: this.hero ? this.torsoK(Math.hypot(k.shoulder.x - k.hip.x, k.shoulder.y - k.hip.y)) : 1,
      colliders: this.hero && this.limbR['DEF-hips'] !== undefined ? this.limbCapsules(H) : [
        cap(k.hip, k.shoulder, 0, 0.2),
        cap(k.hip, k.knee[0], -LEG_Z, 0.1), cap(k.knee[0], k.foot[0], -LEG_Z, 0.085),
        cap(k.hip, k.knee[1], LEG_Z, 0.1), cap(k.knee[1], k.foot[1], LEG_Z, 0.085),
        cap(k.shoulder, k.elbow[0], -ARM_Z, 0.07), cap(k.elbow[0], k.hand[0], -ARM_Z, 0.065),
        cap(k.shoulder, k.elbow[1], ARM_Z, 0.07), cap(k.elbow[1], k.hand[1], ARM_Z, 0.065),
      ],
    };
  }

  /** The hero's cloak colliders: one capsule per limb between its posed bones (this tick's, in 3D), its fitted skin radius
   *  plus a margin, in the group's frame. */
  private limbCapsules(H: THREE.Matrix4): Capsule[] {
    const A = this.capA, B = this.capB, out: Capsule[] = [];
    for (const [name, a, b] of LIMBS) {
      const r = this.limbR[name];
      if (r === undefined) continue;
      this.joint(a, A).applyMatrix4(H); this.joint(b, B).applyMatrix4(H);
      out.push({ ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, r: r + CLOAK_MARGIN, head: name === 'DEF-head' || name === 'DEF-neck' || name.startsWith('DEF-upper_arm') });
    }
    return out;
  }

  /** The figure's placement for a pose: at the feet, turned, squashed about the feet; the turn flattens through the profile. */
  private place(p: Pose, o: THREE.Object3D): void {
    o.position.set(p.rx, p.ry - CHAR_FOOT, 0);
    const sq = 1 / Math.sqrt(p.squash);
    // The procedural figure flattens through its profile to turn; the hero turns for real (see heroLocal), so its group
    // only mirrors, at the turn's midpoint, which the cloak (symmetric front to back) does not show.
    const tau = this.hero ? (p.turn < 0 ? -1 : 1) : Math.abs(p.turn) < 0.04 ? 0.04 * (Math.sign(p.turn) || 1) : p.turn;
    o.rotation.set(0, TURN * p.turn, 0);
    o.scale.set(tau * sq, p.squash, sq);
  }

  /** The hero's own placement in the group. The group (and the cloak in it) turns a few degrees and mirrors at the turn's
   *  midpoint; the hero's root undoes that mirror and adds a yaw, so in the world the body turns as a plain rotation, through
   *  its back to the eye (turn 1: facing right, three-quarter; 0: back to the eye; -1: facing left, its other side seen). */
  private heroLocal(turn: number, out: THREE.Matrix4): THREE.Matrix4 {
    if (!this.hero) return out.identity();
    const sx = turn < 0 ? -1 : 1, u = THREE.MathUtils.clamp(turn, -1, 1);
    return out.makeRotationY(sx * (1 - u) * Math.PI / 2).multiply(this.tm2.makeScale(sx, 1, 1));
  }
  private readonly tm2 = new THREE.Matrix4(); private readonly tm3 = new THREE.Matrix4();

  /** Last stage of a drawn frame, after the clips, the pose layers, the turn and the leg IK: each ankle's final position
   *  relative to the body (world axes) may move at most the cap this frame; a faster jump is absorbed into an offset that
   *  eases out (about 100 ms, never faster than the cap), and the leg is re-solved to the filtered spot. A planted foot is
   *  held in world space and is exempt (its height still eases). */
  private footFilter(): void {
    const root = this.hero!;
    root.updateMatrixWorld(true); this.invRoot.copy(root.matrixWorld).invert();
    const body = new THREE.Vector3().setFromMatrixPosition(root.matrixWorld);
    const sides = ['L', 'R'] as const, anks: THREE.Vector3[] = [];
    sides.forEach((side, i) => {
      const ank = new THREE.Vector3().setFromMatrixPosition(this.bones[`DEF-foot${side}`].matrixWorld); anks.push(ank);
      const rel = ank.clone().sub(body), pr = this.prevRel[i], off = this.foff[i];
      // The cap never clips the clips' own foot motion (a run's swing outpaces the rule): at least 1.15 x their speed this
      // tick, from the clips alone, so only a transition's jump is absorbed.
      const clipStep = this.cDp > 0 ? this.cPeak[i] * this.cDp : this.lastStep[i] * this.fdt; // a frame with no tick in it: the last tick's rate
      const cap = this.capNow[i] = Math.max(footCap(this.fspeed, this.fdt), 1.15 * clipStep);
      if (pr && this.fdt > 0) {
        let moved = 0;
        if (this.lock[i].on) { off.x = 0; off.z = 0; } else {
          const dl = rel.clone().sub(pr), n = dl.length();
          if (n > cap) off.sub(dl.multiplyScalar(1 - cap / n));
          moved = Math.min(n, cap);
        }
        const step = off.clone().multiplyScalar(1 - Math.exp(-this.fdt / FOOT_EASE)), room = Math.max(0, cap - moved);
        if (step.length() > room) step.setLength(room);
        off.sub(step);
        // Bound the drawn step itself, so a spot the leg fell short of last frame cannot be made up in one jump.
        const pd = this.prevDrawn[i];
        if (pd && !this.lock[i].on) { const m = rel.clone().add(off).sub(pd); if (m.length() > cap) off.copy(pd).add(m.setLength(cap)).sub(rel); }
      }
      if (!pr || this.fdt > 0) this.prevRel[i] = rel;
    });
    // A filtered spot past the leg's reach (mid-turn the hips swing round the body's axis) lowers the hips until both reach;
    // the dip eases out over about 100 ms.
    let need = 0;
    sides.forEach((side, i) => {
      if (this.foff[i].lengthSq() < 1e-8 && !this.lock[i].on) return;
      const hip = new THREE.Vector3().setFromMatrixPosition(this.bones[`DEF-thigh${side}`].matrixWorld), knee = new THREE.Vector3().setFromMatrixPosition(this.bones[`DEF-shin${side}`].matrixWorld);
      const t = this.target(i, anks[i]), len = (hip.distanceTo(knee) + knee.distanceTo(anks[i])) * 0.98, dx = t.x - hip.x, dz = t.z - hip.z;
      need = Math.max(need, (hip.y - t.y) - Math.sqrt(Math.max(0, len * len - dx * dx - dz * dz)));
    });
    this.hipDrop = Math.min(HIP_DROP, Math.max(need > 0 ? need + 0.01 : 0, this.hipDrop * Math.exp(-this.fdt / FOOT_EASE))); // a few cm at most
    if (this.hipDrop > 1e-4) {
      const model = this.model!; model.position.y -= this.hipDrop / Math.max(0.1, root.matrixWorld.elements[5]);
      root.updateMatrixWorld(true);
    }
    sides.forEach((side, i) => {
      const bone = this.bones[`DEF-foot${side}`], ank = anks[i], off = this.foff[i];
      if (off.lengthSq() > 1e-8 || this.hipDrop > 1e-4 || this.lock[i].on) { // a planted foot is always aimed: at rest it crept 3 cm as the hips settled
        // Re-solve the leg to the filtered spot (a planted foot to where it was held). A spot past the leg's reach is drawn
        // short; then aim again nearer last frame's, so the miss is not a jump. The offset becomes what was drawn.
        const pd = this.prevDrawn[i], want = this.target(i, ank), now = new THREE.Vector3(), cap = this.capNow[i];
        for (let it = 0; it < 8; it++) {
          now.setFromMatrixPosition(bone.matrixWorld);
          this.twoBoneIK(this.bones[`DEF-thigh${side}`], this.bones[`DEF-shin${side}`], bone, want.clone().applyMatrix4(this.invRoot).sub(now.applyMatrix4(this.invRoot)));
          root.updateMatrixWorld(true);
          now.setFromMatrixPosition(bone.matrixWorld);
          if (!pd || this.lock[i].on || this.fdt <= 0) break;
          const m = now.clone().sub(body).sub(pd);
          if (m.length() <= cap + 0.001) break;
          want.copy(pd).add(body); if (it === 0) want.add(m.setLength(cap));
        }
        off.copy(now).sub(ank);
      }
      if (!this.prevDrawn[i] || this.fdt > 0) this.prevDrawn[i] = ank.clone().sub(body).add(off);
    });
    if (this.fdt > 0) { this.cPeak = [0, 0]; this.cDp = 0; } // the next frame takes the ticks after this one
    this.group.updateMatrixWorld(true);
  }

  /** Where the last stage aims a foot: a planted one at its held spot along the ground (the earlier solve may have fallen
   *  short of it), an unplanted one at its filtered spot. */
  private target(i: number, ank: THREE.Vector3): THREE.Vector3 {
    const t = ank.clone().add(this.foff[i]), L = this.lock[i];
    if (L.on) { t.x = L.w.x; t.z = L.w.z; }
    return t;
  }

  private syncPose(p: Pose, alpha: number): void {
    this.place(p, this.group);
    if (this.hero) { const sx = p.turn < 0 ? -1 : 1; this.hero.rotation.y = sx * (1 - THREE.MathUtils.clamp(p.turn, -1, 1)) * Math.PI / 2; this.hero.scale.x = sx; }
    const k = this.skel;
    if (!this.hero) this.solve(p, k);
    const setSeg = (m: THREE.Mesh, a: V2, b: V2, z: number) => {
      m.position.set((a.x + b.x) / 2, (a.y + b.y) / 2, z);
      m.rotation.set(0, 0, Math.atan2(-(b.x - a.x), b.y - a.y));
    };
    const zs = [-LEG_Z, LEG_Z], az = [-ARM_Z, ARM_Z];
    for (let i = 0; i < 2; i++) {
      setSeg(this.thigh[i], k.hip, k.knee[i], zs[i]);
      setSeg(this.shin[i], k.knee[i], k.foot[i], zs[i]);
      setSeg(this.footM[i], k.foot[i], k.toe[i], zs[i]);
      setSeg(this.upper[i], k.shoulder, k.elbow[i], az[i]);
      setSeg(this.lower[i], k.elbow[i], k.hand[i], az[i]);
    }
    setSeg(this.torso, k.hip, k.shoulder, 0.02);
    setSeg(this.neck, k.shoulder, k.headC, 0.03);
    this.head.position.set(k.headC.x, k.headC.y + 0.04, 0.05);
    if (this.hero) this.light.position.copy(this.coreUniforms.uChest.value).setZ(0.02).applyMatrix4(this.heroLocal(this.view.turn, new THREE.Matrix4())); // the light comes from the chest's core
    else this.light.position.set(k.hip.x + Math.sin(p.lean) * 0.5, k.hip.y + 0.6, 0.02);
    this.leak.position.copy(this.light.position);
    // The fog gathers none of the core's light inside the hood (it reaches that air through the collar and lit the face).
    const hood = (this.light.userData.hood ??= new THREE.Vector4()) as THREE.Vector4;
    this.head.updateWorldMatrix(true, false); hood.setFromMatrixPosition(this.head.matrixWorld).setW(0.35);
    if (!this.hero) this.cloth.render(alpha); // the hero's after its feet settle (render)
    
    this.arc.position.set(mix(this.arcPrevX, this.arcX, alpha), mix(this.arcPrevY, this.arcY, alpha), 0.25);
    this.arc.scale.set(this.arcFace, 1, 1);
    this.arc.visible = this.arcU.uFade.value > 0.002;
  }

  /** Debug: hide the cloak to inspect the body. */
  setCloakVisible(v: boolean): void { this.cloakMesh.visible = v; }

  /** Call after moving the group. */
  updateMatrices(): void {
    this.group.updateMatrixWorld();
    this.coreUniforms.uInvGroup.value.copy((this.hero ?? this.group).matrixWorld).invert(); // the body's own frame, so its light flows with it through a turn
  }

  /** Light radius multiplier from the shrine's upgrades. */
  radiusK = 1;

  setLuminance(l: number): void {
    const lum = THREE.MathUtils.clamp(l, 0, 1);
    // Ember red at a spark, through gold, to a warm white: never the cold white that greys the world.
    const temp = 1500 + 2900 * Math.pow(lum, 0.9);
    this.light.color.copy(kelvin(temp, this.tmp));
    this.lightBase = 4 + 260 * Math.pow(lum, 1.5);
    this.light.intensity = this.lightBase * this.dimK;
    this.light.distance = (6 + 44 * lum) * this.radiusK;
    this.light.shadow.camera.far = this.light.distance;
    this.leak.color.copy(this.light.color);
    this.leak.intensity = this.light.intensity * 0.5;
    this.leak.distance = 2.5 + 4 * lum;
    this.leak.shadow.camera.far = this.leak.distance;
    const k = 0.5 + 4 * lum;
    this.coreUniforms.uHot.value.copy(kelvin(temp + 1500, this.tmp)).multiplyScalar(k);
    this.coreUniforms.uEdge.value.copy(kelvin(Math.max(1100, temp - 800), this.tmp)).multiplyScalar(k * 0.7);
    this.arcU.uColor.value.copy(kelvin(temp + 600, this.tmp)).multiplyScalar(3 + 10 * lum);
    this.flash.color.copy(kelvin(temp + 1200, this.tmp));
  }
}

/** Two-bone IK in the plane: the knee bends forward (+x). The target is clamped to reach. */
export function twoBone(hip: V2, foot: V2, l1: number, l2: number, knee: V2, bend = 1): void {
  const dx = foot.x - hip.x, dy = foot.y - hip.y, len = Math.hypot(dx, dy) || 1e-6;
  const d = THREE.MathUtils.clamp(len, Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
  const ux = dx / len, uy = dy / len;
  const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const sign = (-uy >= 0 ? 1 : -1) * bend;
  knee.x = hip.x + ux * a - uy * h * sign; knee.y = hip.y + uy * a + ux * h * sign;
  // A foot out of reach is pulled in along the leg, so the leg straightens instead of detaching.
  if (len > d) { foot.x = hip.x + ux * d; foot.y = hip.y + uy * d; }
}
