import { runtime } from './quality';
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { mulberry32, type Rng } from '../rng';
import { wind, windGLSL } from './wind';
import { worldUniforms } from './materials';

// GPU particles. State lives in three RGBA32F textures (ping-ponged, written together through MRT):
//   s0 = position xyz, age      s1 = velocity xyz, brightness      s2 = type (+16 when resting), temperature K, size m, life s
// The CPU never reads them back. Spawning writes small records (slot range + parameters) into a data texture;
// the simulation pass initialises every slot inside a record's range from a hash of (slot, record seed), so
// spawning allocates nothing and is deterministic. Slots come from two ring buffers: a small "ambient" ring
// for long-lived ash and dust, and the rest for bursts, so a burst never eats the ash.
// The simulation runs on a fixed 60 Hz clock with its own accumulator (so it keeps running in menus) and the
// draw interpolates between the last two states. Drawing is one instanced quad per slot, after depth of field
// and before bloom: particles do their own defocus (sprite grows by the circle of confusion), their own fog
// (analytic transmittance matching the volumetric pass), soft depth fade, and emit HDR light into bloom.

export type FxType = 'ember' | 'spark' | 'ash' | 'smoke' | 'mote' | 'dust' | 'ring' | 'rain' | 'splash' | 'snow';
const TYPE_ID: Record<FxType, number> = { ember: 1, spark: 2, ash: 3, smoke: 4, mote: 5, dust: 6, ring: 7, rain: 8, splash: 9, snow: 10 };
const AMBIENT_TYPES = new Set<FxType>(['ash', 'dust', 'snow']);

export type Tier = 'high' | 'medium' | 'low';
export const TIER_CAPACITY: Record<Tier, number> = { high: 200_000, medium: 60_000, low: 15_000 };

export const DT = 1 / 60;
const WIDTH = 512;
const MAX_RECORDS = 96; // spawn records per tick
const REC_TEXELS = 5;
const MAX_STEPS = 4;

/** Spawn parameters. Reuse one object per call site: the frame loop must not allocate. */
export interface SpawnParams {
  /** Centre, metres. */
  x: number; y: number; z: number;
  /** Half extents of the spawn box around the centre. */
  bx: number; by: number; bz: number;
  /** Base velocity, m/s, plus a random velocity inside a ball of radius velSpread. */
  vx: number; vy: number; vz: number; velSpread: number;
  /** Black-body temperature in kelvin (emissive types: ember, spark, mote, ring). Negative: crystal light, -0 violet to -1 cyan. */
  temperature: number;
  /** Emission multiplier (emissive types, log-distributed per particle around it) or opacity (ash, smoke, dust). */
  brightness: number;
  /** Mean lifetime, seconds (each particle gets 70-130 %). */
  life: number;
  /** Radius, metres. */
  size: number;
  /** Starts settled (coals). */
  resting: boolean;
  /** Starts at a random point of its life: fills a volume at once instead of fading in together. */
  randomAge: boolean;
}

export function spawnParams(o: Partial<SpawnParams> = {}): SpawnParams {
  return {
    x: 0, y: 0, z: 0, bx: 0, by: 0, bz: 0, vx: 0, vy: 0, vz: 0, velSpread: 0,
    temperature: 2000, brightness: 1, life: 2, size: 0.01, resting: false, randomAge: false, ...o,
  };
}

/** A continuous emitter. Created at load (pooled); move it by writing p.x/y/z, change rate, toggle active. */
export class Emitter {
  active = true;
  acc = 0;
  constructor(readonly type: FxType, readonly p: SpawnParams, public rate: number, public cluster = 1) {}
}

const SIM_VERT = /* glsl */ `void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const COMMON = /* glsl */ `
uniform sampler2D tDepth;
uniform float uNear, uFar;
float linearDepth(float d) { return uNear * uFar / (uFar - (uFar - uNear) * d); }
uvec3 pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v;
}
vec3 hash3(uint a, uint b, uint c) { return vec3(pcg3d(uvec3(a, b, c))) * (1.0 / 4294967296.0); }
`;

const SIM_FRAG = /* glsl */ `
precision highp float;
precision highp sampler3D;
${COMMON}
${windGLSL}
uniform sampler2D tS0, tS1, tS2, tRec;
uniform sampler3D tCurl;
uniform int uRecCount;
uniform float uDt, uTime, uDepthValid, uCamX, uCamY, uWrapHalf;
uniform mat4 uVP, uInvVP;
uniform vec3 uCamPos;
uniform vec2 uTexel;
layout(location = 0) out vec4 o0;
layout(location = 1) out vec4 o1;
layout(location = 2) out vec4 o2;

vec3 pot(vec3 q) { return texture(tCurl, q).xyz * 2.0 - 1.0; }
// Divergence-free turbulence: curl of a tiling vector-noise potential, drifting slowly.
vec3 curlNoise(vec3 p) {
  vec3 q = p * 0.09 + vec3(uTime * 0.004, -uTime * 0.011, uTime * 0.007);
  const float e = 0.015;
  vec3 dx = vec3(e, 0.0, 0.0), dy = vec3(0.0, e, 0.0), dz = vec3(0.0, 0.0, e);
  vec3 x0 = pot(q - dx), x1 = pot(q + dx), y0 = pot(q - dy), y1 = pot(q + dy), z0 = pot(q - dz), z1 = pot(q + dz);
  return vec3((y1.z - y0.z) - (z1.y - z0.y), (z1.x - z0.x) - (x1.z - x0.z), (x1.y - x0.y) - (y1.x - y0.x)) * (0.5 / e) * 0.07;
}
vec3 ball(vec3 h) {
  float z = h.x * 2.0 - 1.0, a = 6.2831853 * h.y;
  return vec3(sqrt(1.0 - z * z) * vec2(cos(a), sin(a)), z) * pow(h.z, 0.3333);
}
vec3 worldAt(vec2 uv) {
  float d = texture(tDepth, uv).r;
  vec4 w = uInvVP * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0);
  return w.xyz / w.w;
}

void main() {
  ivec2 c = ivec2(gl_FragCoord.xy);
  float fi = float(c.y * ${WIDTH} + c.x);
  vec4 s0 = texelFetch(tS0, c, 0), s1 = texelFetch(tS1, c, 0), s2 = texelFetch(tS2, c, 0);

  // Spawn: a record covers slots [start, start + count).
  for (int r = 0; r < uRecCount; r++) {
    vec4 r0 = texelFetch(tRec, ivec2(0, r), 0);
    if (fi < r0.x || fi >= r0.x + r0.y) continue;
    vec4 r1 = texelFetch(tRec, ivec2(1, r), 0), r2 = texelFetch(tRec, ivec2(2, r), 0);
    vec4 r3 = texelFetch(tRec, ivec2(3, r), 0), r4 = texelFetch(tRec, ivec2(4, r), 0);
    uint k = uint(fi - r0.x), sd = uint(r0.w);
    vec3 h1 = hash3(k, sd, 1u), h2 = hash3(k, sd, 2u), h3 = hash3(k, sd, 3u);
    vec3 pos, vel;
    if (r3.w > 0.5) { // ring in the XZ plane: r3.x radius, r3.y radial speed
      float a = 6.2831853 * (float(k) + h1.x) / r0.y;
      vec3 dir = vec3(cos(a), 0.0, sin(a));
      pos = r1.xyz + dir * r3.x * (0.5 + 1.0 * h1.y) + vec3(0.0, (h1.z - 0.5) * 0.25, 0.0);
      vel = r2.xyz + dir * r3.y * (0.75 + 0.5 * h2.x) + ball(h2) * r2.w;
    } else {
      pos = r1.xyz + (h1 * 2.0 - 1.0) * r3.xyz;
      vel = r2.xyz + ball(h2) * r2.w;
    }
    float life = r1.w * (0.7 + 0.6 * h3.x);
    float flags = r4.w;
    float resting = mod(flags, 2.0);
    float age = flags >= 2.0 ? h3.y * life * 0.95 : 0.0;
    o0 = vec4(pos, age);
    o1 = vec4(vel, r4.y * exp2((h3.z - 0.5) * 3.0));
    o2 = vec4(r0.z + 16.0 * resting, r4.x * (0.9 + 0.2 * h2.z), r4.z * (0.6 + 0.8 * h3.y), life);
    return;
  }

  float type = mod(s2.x, 16.0);
  if (s2.w <= 0.0 || type < 0.5) { o0 = s0; o1 = s1; o2 = vec4(0.0); return; }
  float life = s2.w;
  float age = s0.w + uDt;
  if (age >= life) { o0 = vec4(s0.xyz, life); o1 = s1; o2 = vec4(0.0); return; }
  bool rest = s2.x >= 16.0;
  int t = int(type + 0.5);
  vec3 p = s0.xyz, v = s1.xyz;
  vec3 imp = windImpulse(p, uTime);
  if (rest) {
    // Settled: only a shockwave lifts it again.
    if (dot(imp, imp) < 2.0) { o0 = vec4(p, age); o1 = vec4(0.0, 0.0, 0.0, s1.w); o2 = s2; return; }
    rest = false;
    v = imp * 0.7 + vec3(0.0, 1.0, 0.0);
  }
  vec3 air = vec3(uWindBase.xy * uWindBase.z * windGust(p, uTime), 0.0) + imp;
  vec3 curl = curlNoise(p);
  float f = age / life;
  float k; vec3 target = air, acc = vec3(0.0);
  if (t == 1) { k = 1.4; target += curl * 0.9 * min(s2.y / 2300.0, 1.0); float h = s2.y / 2300.0; acc.y = 4.5 * h * h * h * (1.0 - f) - 1.6; } // ember: hot ones rise, cooled ones sink
  else if (t == 2) { k = 0.25; acc.y = -9.8; }                                               // spark: ballistic
  else if (t == 3) { k = 2.2; target += curl * 0.8 + vec3(0.0, -0.5, 0.0); }                 // ash: flutters down
  else if (t == 4) { k = 0.8; target += curl * 0.7; acc.y = 0.8 * (1.0 - f); }              // smoke: buoyant, slows
  else if (t == 5) { k = 1.5; target = air * 0.3 + curl * 0.8 + vec3(0.0, 0.3, 0.0); }      // mote: drifts up
  else if (t == 6) { k = 2.5; target = air * 0.25 + curl * 0.22; }                          // dust: hangs
  else if (t == 7) { k = 3.2; target = air * 0.2; }                                        // ring: decelerates
  else if (t == 8) { k = 0.9; target = air * 1.6 + vec3(0.0, -8.5, 0.0); }               // rain: terminal fall, slanted by the wind
  else if (t == 10) { k = 1.6; target = air * 1.15 + curl * 1.4 + vec3(0.0, -0.9, 0.0); }    // snow: driven by the wind, tumbling
  else { k = 0.0; acc.y = -9.8; }                                                           // splash: thrown droplets
  v += (target - v) * (1.0 - exp(-k * uDt)) + acc * uDt;
  vec3 pn = p + v * uDt;

  // Collision against last frame's depth buffer: only inside a thin shell behind the visible surface, so
  // nothing collides with a trunk it merely passes behind. Normal from neighbouring depth taps.
  bool splashNow = false;
  if (uDepthValid > 0.5 && (t == 1 || t == 2 || t == 3 || t == 8 || t == 10)) {
    vec4 cc = uVP * vec4(pn, 1.0);
    if (cc.w > 0.5) {
      vec2 uv = cc.xy / cc.w * 0.5 + 0.5;
      if (all(greaterThan(uv, vec2(0.003))) && all(lessThan(uv, vec2(0.997)))) {
        float sdep = linearDepth(texture(tDepth, uv).r);
        if (cc.w > sdep && cc.w < sdep + 0.45) {
          vec3 w0 = worldAt(uv), wx = worldAt(uv + vec2(uTexel.x * 3.0, 0.0)), wy = worldAt(uv + vec2(0.0, uTexel.y * 3.0));
          vec3 nc = cross(wx - w0, wy - w0);
          float nl = length(nc);
          vec3 n = nl > 1e-8 ? nc / nl : vec3(0.0, 1.0, 0.0); // coincident depth samples: no normal to reflect from, take up
          if (dot(n, uCamPos - w0) < 0.0) n = -n;
          if (t == 8) splashNow = true;
          float vn = dot(v, n);
          float e = t == 2 ? 0.42 : 0.12, fr = t == 2 ? 0.2 : 0.7;
          if (vn < 0.0) v = (v - vn * n) * (1.0 - fr) - vn * e * n;
          pn = p + n * 0.004;
          // Embers and ash settle on anything facing up enough; sparks keep bouncing until they die.
          if (t != 2 && n.y > 0.35 && length(v) < 1.5) { rest = true; v = vec3(0.0); }
        }
      }
    }
  }
  // Ash and dust live in a box that follows the camera: wrap across it instead of respawning.
  if (t == 3 || t == 6 || t == 8 || t == 10) {
    float dx = pn.x - uCamX;
    if (abs(dx) > uWrapHalf) {
      pn.x -= sign(dx) * 2.0 * uWrapHalf;
      if (rest) { rest = false; pn.y = uCamY + 2.0 + 6.0 * hash3(uint(fi), uint(age * 60.0), 7u).x; }
    }
  }
  if (pn.y < uCamY - 40.0) { o0 = vec4(pn, life); o1 = vec4(v, s1.w); o2 = vec4(0.0); return; }
  if (splashNow) { // a raindrop that struck a surface becomes a droplet thrown up from it, briefly
    vec3 hr = hash3(uint(fi), uint(age * 600.0), 9u) - 0.5;
    o0 = vec4(pn + vec3(0.0, 0.01, 0.0), 0.0);
    o1 = vec4(vec3(hr.x * 1.6, 0.9 + 1.4 * (hr.y + 0.5), hr.z * 1.0), s1.w * 1.3);
    o2 = vec4(9.0, s2.y, s2.z * 0.7, 0.16 + 0.22 * (hr.z + 0.5));
    return;
  }
  o0 = vec4(pn, age);
  o1 = vec4(v, s1.w);
  o2 = vec4(type + (rest ? 16.0 : 0.0), s2.yzw);
}`;

const DRAW_VERT = /* glsl */ `
precision highp float;
precision highp sampler3D;
${COMMON}
uniform sampler2D tS0, tS0p, tS1, tS2;
uniform sampler2DShadow tMoonShadow;
uniform mat4 uMoonShadowMatrix;
uniform float uAlpha, uDt, uTime, uProjScale, uCocScale, uCocMax, uFocus, uPlayerRange, uShutter, uMinPx;
uniform vec2 uRes, uFog;
uniform vec3 uPlayerPos, uPlayerColor, uMoonDir, uMoonColor, uAmbientUp, uAmbientDown, uSodium;
uniform vec4 uLamps[4];
out vec2 vLocal;
out vec4 vColor;
out vec4 vShape; // seed, spin, tumble, defocus
out vec3 vMisc;  // half length, linear depth, softness
flat out int vType;

vec3 blackbody(float kel) {
  float t = kel / 100.0;
  float r = t <= 66.0 ? 255.0 : 329.698727446 * pow(t - 60.0, -0.1332047592);
  float g = t <= 66.0 ? 99.4708025861 * log(t) - 161.1195681661 : 288.1221695283 * pow(t - 60.0, -0.0755148492);
  float b = t >= 66.0 ? 255.0 : (t <= 19.0 ? 0.0 : 138.5177312231 * log(t - 10.0) - 305.0447927307);
  return pow(clamp(vec3(r, g, b) / 255.0, 0.0, 1.0), vec3(2.2));
}
float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(1.0 + g2 - 2.0 * g * c, 1.5); } // x 4pi: 1 = isotropic
float moonShadow(vec3 p) {
  vec4 c = uMoonShadowMatrix * vec4(p, 1.0);
  c.xyz /= c.w;
  if (any(lessThan(c.xyz, vec3(0.0))) || any(greaterThan(c.xyz, vec3(1.0)))) return 1.0;
  return texture(tMoonShadow, vec3(c.xy, c.z - 0.001));
}

void main() {
  int id = gl_InstanceID;
  ivec2 c = ivec2(id % ${WIDTH}, id / ${WIDTH});
  vec4 s2 = texelFetch(tS2, c, 0);
  float type = mod(s2.x, 16.0);
  vType = int(type + 0.5);
  if (s2.w <= 0.0 || type < 0.5) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  vec4 s0 = texelFetch(tS0, c, 0), q0 = texelFetch(tS0p, c, 0), s1 = texelFetch(tS1, c, 0);
  // Interpolate only when the previous state is the same particle one tick earlier.
  vec3 pos = abs(s0.w - q0.w - uDt) < 1e-3 ? mix(q0.xyz, s0.xyz, uAlpha) : s0.xyz;
  float age = s0.w, life = s2.w, f = clamp(age / life, 0.0, 1.0);
  bool rest = s2.x >= 16.0;
  vec3 vel = s1.xyz;
  float temp = s2.y, size = s2.z, bright = s1.w;
  vec3 hs = hash3(uint(id), 11u, 5u);
  int t = vType;

  // Fade in (seconds) and out (fraction of life): nothing pops.
  vec2 fd = t == 1 ? vec2(0.12, 0.35) : t == 2 ? vec2(0.0, 0.5) : t == 3 ? vec2(1.2, 0.12) : t == 4 ? vec2(0.8, 0.6)
          : t == 5 ? vec2(0.25, 0.6) : t == 6 ? vec2(2.0, 0.25) : t == 7 ? vec2(0.06, 0.7) : t == 8 ? vec2(0.08, 0.02) : t == 10 ? vec2(0.5, 0.15) : vec2(0.0, 0.4);
  float fade = (fd.x > 0.0 ? smoothstep(0.0, fd.x, age) : 1.0) * (1.0 - smoothstep(1.0 - fd.y, 1.0, f));

  vec3 toCam = cameraPosition - pos;
  float dist = length(toCam);
  toCam /= dist;
  bool emissive = t == 1 || t == 2 || t == 5 || t == 7;
  vec4 col;
  if (emissive) {
    float cool = t == 1 ? (rest ? 0.75 - 0.35 * f : 1.0 - 0.45 * f) : t == 2 ? 1.0 - 0.55 * f : t == 5 ? 1.0 - 0.2 * f : 1.0 - 0.5 * f;
    float e = bright * pow(cool, 4.0);
    if (t == 1) e *= 0.75 + 0.25 * sin(uTime * (9.0 + 14.0 * hs.x) + hs.y * 40.0); // flicker
    if (t == 5) e *= 0.6 + 0.4 * sin(uTime * 3.0 + hs.x * 30.0);
    // A negative temperature is crystal light, not heat: -0 violet to -1 cyan (the caverns).
    col = vec4((temp < 0.0 ? mix(vec3(0.6, 0.22, 1.0), vec3(0.12, 0.8, 1.0), min(1.0, -temp)) : blackbody(temp * cool)) * e, 0.0);
  } else {
    // Lit: wrapped-diffuse flakes, forward-scattering smoke and dust. Player point light, moon (shadowed),
    // and a hemisphere ambient.
    vec3 dl = uPlayerPos - pos;
    float d2 = max(dot(dl, dl), t == 3 ? 0.09 : 0.8), dd = sqrt(d2); // smoke and dust: the source has extent
    float win = clamp(1.0 - pow(dd / uPlayerRange, 4.0), 0.0, 1.0);
    float g = t == 3 ? 0.0 : t == 4 ? 0.4 : t == 10 ? 0.45 : t >= 8 ? 0.75 : 0.6;
    vec3 Ep = uPlayerColor * win * win / d2 * hg(dot(-dl / dd, toCam), g);
    vec3 Em = uMoonColor * moonShadow(pos) * hg(dot(-uMoonDir, toCam), g);
    vec3 Ea = mix(uAmbientDown, uAmbientUp, 0.6);
    // Street lamps (drowned city): drops glitter in their cones, strongly forward-scattered.
    for (int i = 0; i < 4; i++) {
      vec4 L = uLamps[i];
      if (L.w <= 0.0) continue;
      vec3 dq = L.xyz - pos;
      float q2 = max(dot(dq, dq), 0.25), qd = sqrt(q2);
      float cone = 0.3 + 0.7 * smoothstep(0.2, 0.7, dq.y / qd);
      Ep += uSodium * L.w * clamp(1.0 - pow(qd / 16.0, 4.0), 0.0, 1.0) / q2 * hg(dot(-dq / qd, toCam), g) * cone;
    }
    float albedo = t == 3 ? 0.08 : t == 4 ? 0.05 : t == 10 ? 0.85 : t >= 8 ? 0.9 : 0.15;
    float op = t == 3 ? 0.95 : t == 4 ? 0.13 : t == 10 ? 0.8 : t >= 8 ? 0.22 : 0.6;
    float a = op * min(bright, 1.0);
    col = vec4(albedo * (Ea + Ep + Em) * 0.3183 * a, a);
  }
  // Fog between particle and lens, matching the volumetric pass's two layers.
  col.rgb *= exp(-dist * (uFog.x * 0.6 * exp(-max(pos.y + 1.0, 0.0) / 2.5) + uFog.y));

  // Smoke grows as it rises.
  if (t == 4) size *= 1.0 + 1.6 * sqrt(f);
  if (t == 7) size *= 1.0 + f;

  vec4 cc = projectionMatrix * viewMatrix * vec4(pos, 1.0);
  if (cc.w < 0.4) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  float shutter = t == 2 ? uShutter * 1.4 : t == 8 ? uShutter * 3.0 : t == 10 ? uShutter * 0.45 : t == 3 || t == 4 || t == 6 ? 0.0 : uShutter;
  vec4 cp = projectionMatrix * viewMatrix * vec4(pos - vel * shutter, 1.0);
  vec2 sc = cc.xy / cc.w * 0.5 * uRes, sp = cp.xy / max(cp.w, 0.4) * 0.5 * uRes;
  vec2 d = sc - sp;
  float L = min(length(d), 0.12 * uRes.y);
  float rTrue = size * uProjScale / cc.w;
  float coc = min(uCocScale * abs(cc.w - uFocus) / cc.w, uCocMax);
  if (t == 4) coc *= 0.3;
  if (t == 8 || t == 9) coc *= 0.12; // rain stays a streak (a defocused drop is nearly invisible, and its disc costs fill)
  float r = max(sqrt(rTrue * rTrue + coc * coc), uMinPx);
  float area = min(1.0, (rTrue * rTrue) / (r * r));
  float halfL = 0.5 * L;
  float spread = 1.0 / (1.0 + 1.27 * halfL / r);
  // Emitters keep their energy as they blur or stretch (4.3: gaussian sprite vs a disc of the same radius);
  // lit sprites keep their coverage.
  if (emissive) col.rgb *= 4.3 * area * spread;
  else col *= min(1.0, (t == 4 ? 1.0 : 1.6) * area * spread);
  col *= fade;
  vColor = col;

  vec2 ax = L > 0.5 ? d / max(L, 1e-4) : vec2(1.0, 0.0);
  vec2 pr = vec2(-ax.y, ax.x);
  vec2 offPx = ax * (position.x * (r + halfL)) + pr * (position.y * r) - ax * halfL;
  gl_Position = vec4(cc.xy + offPx / (0.5 * uRes) * cc.w, cc.z, cc.w);
  vLocal = vec2(position.x * (r + halfL) / r, position.y);
  vShape = vec4(hs.z, hs.x * 6.2831853 + age * (0.6 + 1.6 * hs.y) * (rest ? 0.0 : 1.0),
                rest ? 0.3 : abs(cos(age * (1.2 + 2.0 * hs.x) + hs.y * 9.0)), clamp(coc / r, 0.0, 1.0));
  vMisc = vec3(halfL / r, cc.w, t == 4 ? 1.5 : t == 3 ? 0.08 : 0.2);
}`;

const DRAW_FRAG = /* glsl */ `
precision highp float;
precision highp sampler3D;
${COMMON}
uniform sampler3D tCurl;
uniform float uTime;
in vec2 vLocal;
in vec4 vColor;
in vec4 vShape;
in vec3 vMisc;
flat in int vType;
out vec4 outColor;
void main() {
  vec2 q = vec2(max(abs(vLocal.x) - vMisc.x, 0.0), vLocal.y);
  float r2 = dot(q, q);
  if (r2 > 1.0) discard;
  float shape = (exp(-4.0 * r2) - 0.0183) / 0.9817;
  if (vType == 3) {
    // Ash flake: an irregular tumbling sliver while sharp, a soft disc as it defocuses.
    float s = sin(vShape.y), c = cos(vShape.y);
    vec2 p = mat2(c, -s, s, c) * vLocal;
    p.y /= mix(max(vShape.z, 0.18) * 0.6, 1.0, vShape.w);
    float an = atan(p.y, p.x) + vShape.x * 40.0;
    float rr = length(p) * (1.0 + (1.0 - vShape.w) * (0.12 * sin(2.0 * an) + 0.08 * sin(3.0 * an + 1.7) + 0.05 * sin(7.0 * an)));
    float flake = 1.0 - smoothstep(0.55, 0.95, rr);
    shape = mix(flake, shape, vShape.w);
  } else if (vType == 4) {
    // Smoke: billowing density from the tiling noise volume, sharpened, inside a broad soft falloff.
    float s = sin(vShape.y), c = cos(vShape.y);
    vec2 p = mat2(c, -s, s, c) * vLocal;
    float n = texture(tCurl, vec3(p * 0.45 + vShape.x * 7.0, uTime * 0.02 + vShape.x)).r;
    float n2 = texture(tCurl, vec3(p * 1.1 + vShape.x * 3.0, uTime * 0.04)).g;
    float n3 = texture(tCurl, vec3(p * 2.3 + vShape.x * 5.0, uTime * 0.06)).b;
    float dens = n * 0.55 + n2 * 0.3 + n3 * 0.15;
    // Value noise clusters near 0.5: stretch its contrast, then carve wisps, denser toward the centre.
    dens = 0.5 + (dens - 0.5) * 3.2 + 0.35 * (1.0 - r2) - 0.2;
    shape = (exp(-2.5 * r2) - 0.082) / 0.918 * smoothstep(0.35, 0.85, dens) * 2.0;
  }
  // Soft particles: fade against the scene depth (also hides what is behind geometry).
  float sd = linearDepth(texelFetch(tDepth, ivec2(gl_FragCoord.xy), 0).r);
  float soft = clamp((sd - vMisc.y) / vMisc.z, 0.0, 1.0);
  outColor = vColor * (shape * soft);
}`;

// Tiling 3-channel value-noise volume (two octaves): the vector potential for curl turbulence, and smoke density.
/** Baked once per seed and kept for the document (shared by every biome build; never disposed). */
const bakeCurlCache = new Map<string, THREE.Data3DTexture>();
function bakeCurl(seed: number, size = 32): THREE.Data3DTexture {
  const key = `${seed}:${size}`, hit = bakeCurlCache.get(key);
  if (hit) return hit;
  const t = bakeCurlRaw(seed, size); t.userData.keep = true; bakeCurlCache.set(key, t); return t;
}
function bakeCurlRaw(seed: number, size: number): THREE.Data3DTexture {
  const r = mulberry32(seed);
  const lattice = Float32Array.from({ length: 3 * 16 * 16 * 16 }, () => r());
  const s = (t: number) => t * t * (3 - 2 * t);
  const value = (ch: number, x: number, y: number, z: number, period: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = s(x - xi), fy = s(y - yi), fz = s(z - zi);
    const at = (i: number, j: number, k: number) => lattice[ch * 4096 + ((i % period) * 16 + (j % period)) * 16 + (k % period)];
    const l = (a: number, b: number, t: number) => a + (b - a) * t;
    const pl = (k: number) => l(l(at(xi, yi, k), at(xi + 1, yi, k), fx), l(at(xi, yi + 1, k), at(xi + 1, yi + 1, k), fx), fy);
    return l(pl(zi), pl(zi + 1), fz);
  };
  const data = new Uint8Array(size * size * size * 4);
  let i = 0;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    for (let ch = 0; ch < 3; ch++) {
      const v = 0.67 * value(ch, (x * 4) / size, (y * 4) / size, (z * 4) / size, 4) + 0.33 * value(ch, (x * 8) / size, (y * 8) / size, (z * 8) / size, 8);
      data[i++] = Math.round(v * 255);
    }
    data[i++] = 255;
  }
  const t = new THREE.Data3DTexture(data, size, size, size);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export interface ParticleOptions {
  tier: Tier;
  seed: number;
  camera: THREE.PerspectiveCamera;
  playerLight: THREE.PointLight;
  moon: THREE.DirectionalLight;
  /** Volumetric fog densities (ground mist, haze), so particles fog like the scene. */
  fog: { ground: number; haze: number };
  /** Depth of field focus distance (m) and blur scale (px at 1080p per unit of |d - f| / d). */
  focus: number;
}

interface Ring { start: number; end: number; head: number }

export class Particles extends Pass {
  capacity = 0;
  private drawGeo!: THREE.InstancedBufferGeometry;
  /** A tier step in place: the same allocation a fresh load of that tier makes (capacity, both spawn rings, state
   * buffers, the drawn count); the live particles of the old tier are let go (one frame of no particles). */
  setTier(t: Tier): void { if (t !== this.tier) { this.tier = t; this.alloc(t); this.bindState(); } }
  /** For checks: everything the tier decides. */
  tierState(): Record<string, unknown> { return { tier: this.tier, capacity: this.capacity, rows: this.rows, simulated: [this.targets[0].width, this.targets[0].height], drawn: this.drawGeo.instanceCount, rings: this.rings.map((r) => [r.start, r.end]), death: this.death.length }; }
  get drawCount(): number { return this.drawGeo.instanceCount; }
  tier: Tier;
  readonly wind = wind;
  /** Simulation clock, seconds. */
  time = 0;
  /** Called at the start of every simulation tick with the tick's time: deterministic scripted effects. */
  onTick: ((time: number) => void) | null = null;
  private timeScale = 1;
  private acc = 0;
  private alpha = 1;
  private rows = 0;
  private targets!: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget];
  private cur = 0;
  private readonly simMat: THREE.ShaderMaterial;
  private readonly drawMat: THREE.ShaderMaterial;
  private readonly simScene = new THREE.Scene();
  private readonly drawScene = new THREE.Scene();
  private readonly simCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly recData = new Float32Array(REC_TEXELS * MAX_RECORDS * 4);
  private readonly recTex: THREE.DataTexture;
  private recCount = 0;
  private droppedWarned = false;
  private rings!: [Ring, Ring];
  private death!: Float32Array;
  private readonly emitters: Emitter[] = [];
  private readonly rng: Rng;
  private seedCounter = 0;
  private readonly prevVP = new THREE.Matrix4();
  private readonly ringParams = spawnParams();
  private depthValid = false;
  private readonly size = new THREE.Vector2(1, 1);

  constructor(private readonly gl: THREE.WebGLRenderer, private readonly opts: ParticleOptions) {
    super('ParticlePass');
    this.needsDepthTexture = true;
    this.needsSwap = false;
    this.tier = opts.tier;
    this.rng = mulberry32(opts.seed ^ 0x9e3779b9);
    // No float render targets (some phones): the particles stay off rather than drawing garbage state.
    this.off = !runtime.caps.float32;

    this.recTex = new THREE.DataTexture(this.recData, REC_TEXELS, MAX_RECORDS, THREE.RGBAFormat, THREE.FloatType);
    this.recTex.minFilter = this.recTex.magFilter = THREE.NearestFilter;
    this.recTex.needsUpdate = true;
    const curl = bakeCurl(opts.seed ^ 0x51ed);
    const depth = { value: null as THREE.Texture | null };
    const near = { value: opts.camera.near }, far = { value: opts.camera.far };

    this.simMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: SIM_VERT, fragmentShader: SIM_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        ...wind.uniforms,
        tS0: { value: null }, tS1: { value: null }, tS2: { value: null }, tRec: { value: this.recTex }, tCurl: { value: curl },
        tDepth: depth, uNear: near, uFar: far,
        uRecCount: { value: 0 }, uDt: { value: DT }, uTime: { value: 0 }, uDepthValid: { value: 0 },
        uCamX: { value: 0 }, uCamY: { value: 0 }, uWrapHalf: { value: 18 },
        uVP: { value: this.prevVP }, uInvVP: { value: new THREE.Matrix4() }, uCamPos: { value: new THREE.Vector3() },
        uTexel: { value: new THREE.Vector2(1, 1) },
      },
    });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.simMat);
    quad.frustumCulled = false;
    this.simScene.add(quad);

    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    this.drawGeo = g;
    this.alloc(opts.tier);
    this.drawMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: DRAW_VERT, fragmentShader: DRAW_FRAG,
      depthTest: false, depthWrite: false, transparent: true,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      uniforms: {
        tS0: { value: null }, tS0p: { value: null }, tS1: { value: null }, tS2: { value: null }, tCurl: { value: curl },
        tDepth: depth, uNear: near, uFar: far,
        tMoonShadow: { value: null }, uMoonShadowMatrix: { value: opts.moon.shadow.matrix },
        uAlpha: { value: 1 }, uDt: { value: DT }, uTime: { value: 0 },
        uProjScale: { value: 1 }, uCocScale: { value: 1 }, uCocMax: { value: 1 }, uFocus: { value: opts.focus }, uMinPx: { value: 1.2 },
        uPlayerRange: { value: 1 }, uShutter: { value: 1 / 60 }, uLamps: worldUniforms.uLamps, uSodium: worldUniforms.uSodium,
        uRes: { value: new THREE.Vector2(1, 1) }, uFog: { value: new THREE.Vector2(opts.fog.ground, opts.fog.haze) },
        uPlayerPos: { value: new THREE.Vector3() }, uPlayerColor: { value: new THREE.Color() },
        uMoonDir: { value: new THREE.Vector3() }, uMoonColor: { value: new THREE.Color() },
        uAmbientUp: { value: new THREE.Color(0.05, 0.06, 0.09).multiplyScalar(0.25 * Math.PI) },
        uAmbientDown: { value: new THREE.Color(0.06, 0.025, 0.01).multiplyScalar(0.25 * Math.PI) },
      },
    });
    const mesh = new THREE.Mesh(g, this.drawMat);
    mesh.frustumCulled = false;
    this.drawScene.add(mesh);
    this.bindState();
  }

  /** Everything sized by the tier, made the same way at load and on a tier step. */
  private alloc(tier: Tier): void {
    this.targets?.forEach((t) => t.dispose());
    this.rows = Math.ceil(TIER_CAPACITY[tier] / WIDTH);
    this.capacity = this.rows * WIDTH;
    const ambient = Math.floor(this.capacity * 0.25);
    // Both spawn rings inside the drawn range, always: derived from the capacity just allocated.
    this.rings = [{ start: 0, end: ambient, head: 0 }, { start: ambient, end: this.capacity, head: ambient }];
    this.death = new Float32Array(this.capacity).fill(-1);
    const rt = () => new THREE.WebGLRenderTarget(WIDTH, this.rows, {
      count: 3, type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false,
      minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false,
    });
    this.targets = [rt(), rt()]; this.cur = 0;
    // Start empty: clear both state buffers once.
    if (!this.off) for (const t of this.targets) { this.gl.setRenderTarget(t); this.gl.setClearColor(0x000000, 0); this.gl.clear(true, false, false); }
    this.gl.setRenderTarget(null);
    this.drawGeo.instanceCount = this.capacity;
    this.recCount = 0;
  }

  override setDepthTexture(depthTexture: THREE.Texture): void {
    this.simMat.uniforms.tDepth.value = depthTexture;
  }

  /** Compiles both programs now (load time), so no effect ever compiles mid-play. */
  compile(): void {
    this.gl.compile(this.drawScene, this.opts.camera);
    this.gl.compile(this.simScene, this.simCam);
  }

  setTimeScale(s: number): void { this.timeScale = Math.max(0, s); }

  /** Pushes the shared wind field outwards from (x,y,z): lifts settled ash, scatters smoke. */
  windImpulse(x: number, y: number, z: number, strength: number, frontSpeed = 12): void { wind.impulse(x, y, z, strength, frontSpeed); }

  /** Spawns count particles of a type now (on the next tick). */
  burst(type: FxType, count: number, p: SpawnParams): void { this.push(type, count, p, 0, 0, 0); }

  /** A continuous emitter: rate particles per second, emitted in clusters of `cluster` at jittered intervals. */
  emitter(type: FxType, p: SpawnParams, rate: number, cluster = 1): Emitter {
    const e = new Emitter(type, p, rate, cluster);
    this.emitters.push(e);
    return e;
  }

  /** Shockwave: a ring of hot streaks along the ground plus a wind front that lifts settled ash and smoke. */
  shockwave(x: number, y: number, z: number, strength = 1): void {
    wind.impulse(x, y, z, 16 * strength, 11);
    const p = this.ringParams;
    p.x = x; p.y = y + 0.08; p.z = z; p.vx = 0; p.vy = 0.6; p.vz = 0; p.velSpread = 1.2;
    p.temperature = 3600; p.brightness = 5 * strength; p.life = 0.55; p.size = 0.02;
    this.push('ring', Math.round(420 * strength), p, 1, 0.35, 10 * strength);
    p.vy = 0.8; p.velSpread = 0.5; p.brightness = 0.6; p.life = 2.2; p.size = 0.25;
    this.push('smoke', Math.round(36 * strength), p, 1, 0.4, 4.5 * strength);
  }

  /** Debug (slow, GPU readback): live and resting counts per type id, read from the state textures. */
  debugCounts(): { live: number[]; resting: number[]; vy: number[]; y: number[] } {
    const buf = new Float32Array(WIDTH * this.rows * 4);
    this.gl.readRenderTargetPixels(this.targets[this.cur], 0, 0, WIDTH, this.rows, buf, undefined, 2);
    const live = new Array(16).fill(0), resting = new Array(16).fill(0);
    for (let i = 0; i < buf.length; i += 4) {
      if (buf[i + 3] <= 0) continue;
      const t = Math.round(buf[i] % 16);
      live[t]++;
      if (buf[i] >= 16) resting[t]++;
    }
    // Mean vertical velocity and height per type.
    const vel = new Float32Array(buf.length), pos = new Float32Array(buf.length);
    this.gl.readRenderTargetPixels(this.targets[this.cur], 0, 0, WIDTH, this.rows, vel, undefined, 1);
    this.gl.readRenderTargetPixels(this.targets[this.cur], 0, 0, WIDTH, this.rows, pos, undefined, 0);
    const vy = new Array(16).fill(0), y = new Array(16).fill(0);
    for (let i = 0; i < buf.length; i += 4) {
      if (buf[i + 3] <= 0) continue;
      const t = Math.round(buf[i] % 16);
      vy[t] += vel[i + 1] / live[t]; y[t] += pos[i + 1] / live[t];
    }
    return { live, resting, vy: vy.map((v) => +v.toFixed(2)), y: y.map((v) => +v.toFixed(2)) };
  }

  /** Live particle estimate (counts slots whose spawn + max life is in the future). O(capacity): call sparingly. */
  liveCount(): number {
    let n = 0;
    const d = this.death, t = this.time;
    for (let i = 0; i < d.length; i++) if (d[i] > t) n++;
    return n;
  }

  private push(type: FxType, count: number, p: SpawnParams, shape: number, radius: number, radial: number): void {
    const ring = this.rings[AMBIENT_TYPES.has(type) ? 0 : 1];
    count = Math.min(Math.floor(count), ring.end - ring.start);
    const dieAt = this.time + p.life * 1.3 + 0.1;
    const flags = (p.resting ? 1 : 0) + (p.randomAge ? 2 : 0);
    while (count > 0) {
      if (this.recCount >= MAX_RECORDS) {
        if (!this.droppedWarned) { console.warn('Lumen: particle spawn records full this tick; dropping'); this.droppedWarned = true; }
        return;
      }
      const n = Math.min(count, ring.end - ring.head);
      const o = this.recCount * REC_TEXELS * 4;
      const d = this.recData;
      const sd = (this.opts.seed * 7919 + ++this.seedCounter) & 0xffffff;
      d[o] = ring.head; d[o + 1] = n; d[o + 2] = TYPE_ID[type]; d[o + 3] = sd;
      d[o + 4] = p.x; d[o + 5] = p.y; d[o + 6] = p.z; d[o + 7] = p.life;
      d[o + 8] = p.vx; d[o + 9] = p.vy; d[o + 10] = p.vz; d[o + 11] = p.velSpread;
      d[o + 12] = shape ? radius : p.bx; d[o + 13] = shape ? radial : p.by; d[o + 14] = p.bz; d[o + 15] = shape;
      d[o + 16] = p.temperature; d[o + 17] = p.brightness; d[o + 18] = p.size; d[o + 19] = flags;
      this.death.fill(dieAt, ring.head, ring.head + n);
      this.recCount++;
      ring.head += n;
      if (ring.head >= ring.end) ring.head = ring.start;
      count -= n;
    }
  }

  private bindState(): void {
    const a = this.targets[this.cur], b = this.targets[1 - this.cur];
    const s = this.simMat.uniforms, d = this.drawMat.uniforms;
    s.tS0.value = a.textures[0]; s.tS1.value = a.textures[1]; s.tS2.value = a.textures[2];
    d.tS0.value = a.textures[0]; d.tS1.value = a.textures[1]; d.tS2.value = a.textures[2]; d.tS0p.value = b.textures[0];
  }

  /** One fixed simulation tick. */
  private tick(): void {
    if (this.off) return;
    const dt = DT * this.timeScale;
    if (dt <= 0) return;
    this.onTick?.(this.time);
    wind.time = this.time;
    for (const e of this.emitters) {
      if (!e.active || e.rate <= 0) continue;
      e.acc += e.rate * dt;
      while (e.acc >= e.cluster) {
        this.push(e.type, e.cluster, e.p, 0, 0, 0);
        e.acc -= e.cluster * (0.4 + 1.2 * this.rng());
      }
    }
    const u = this.simMat.uniforms;
    u.uRecCount.value = this.recCount;
    u.uDt.value = dt;
    u.uTime.value = this.time;
    u.uDepthValid.value = this.depthValid && u.tDepth.value ? 1 : 0;
    const cam = this.opts.camera;
    u.uCamX.value = cam.position.x; u.uCamY.value = cam.position.y;
    if (this.recCount) this.recTex.needsUpdate = true;
    this.gl.setRenderTarget(this.targets[1 - this.cur]);
    this.gl.render(this.simScene, this.simCam);
    this.cur = 1 - this.cur;
    this.bindState();
    this.recCount = 0;
    this.time += dt;
    this.drawMat.uniforms.uDt.value = dt;
  }

  /** Advances by real frame time on the fixed clock (at most maxSteps ticks per call; drops the rest). */
  /** True when the GPU cannot render the float state: nothing simulates or draws. */
  readonly off: boolean;
  update(frameDt: number, maxSteps = MAX_STEPS): void {
    if (this.off) return;
    this.acc = Math.min(this.acc + frameDt, DT * maxSteps);
    while (this.acc >= DT) { this.acc -= DT; this.tick(); }
    this.alpha = this.acc / DT;
    this.gl.setRenderTarget(null);
  }

  /** Runs `seconds` of simulation now (load time) so emitters start in their steady state. Clock ends at 0. */
  prewarm(seconds: number): void {
    const n = Math.round(seconds / DT);
    this.time = -n * DT;
    for (let i = 0; i < n; i++) this.tick();
    this.time = 0;
    this.gl.setRenderTarget(null);
  }

  /** Benchmark hook: one simulation pass whose result is discarded (state and clock unchanged). */
  benchStep(): void {
    if (this.off) return;
    const rc = this.recCount;
    this.simMat.uniforms.uRecCount.value = 0;
    this.gl.setRenderTarget(this.targets[1 - this.cur]);
    this.gl.render(this.simScene, this.simCam);
    this.gl.setRenderTarget(null);
    this.recCount = rc;
    // Restore: the discarded target is the previous state the draw interpolates from; refill it.
    this.bindState();
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget): void {
    if (this.off) return;
    const cam = this.opts.camera, d = this.drawMat.uniforms, s = this.simMat.uniforms;
    d.uAlpha.value = this.alpha;
    d.uTime.value = this.time;
    const pl = this.opts.playerLight, moon = this.opts.moon;
    pl.getWorldPosition(d.uPlayerPos.value);
    d.uPlayerColor.value.copy(pl.color).multiplyScalar(pl.intensity);
    d.uPlayerRange.value = pl.distance;
    d.uMoonDir.value.subVectors(moon.position, moon.target.position).normalize();
    d.uMoonColor.value.copy(moon.color).multiplyScalar(moon.intensity);
    d.tMoonShadow.value = moon.shadow.map?.depthTexture ?? null;
    d.uProjScale.value = 0.5 * this.size.y * cam.projectionMatrix.elements[5];
    d.uCocScale.value = 22 * this.size.y / 1080;
    d.uCocMax.value = 26 * this.size.y / 1080;
    d.uMinPx.value = 1.3 * Math.max(1, this.size.y / 1080);
    d.tDepth.value = s.tDepth.value;

    const ac = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(inputBuffer);
    renderer.render(this.drawScene, cam);
    renderer.autoClear = ac;

    // The depth this frame produced is what the next ticks collide against: keep the matching camera.
    this.prevVP.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    s.uInvVP.value.copy(this.prevVP).invert();
    s.uCamPos.value.setFromMatrixPosition(cam.matrixWorld);
    this.depthValid = true;
  }

  override setSize(width: number, height: number): void {
    this.size.set(width, height);
    this.drawMat.uniforms.uRes.value.set(width, height);
    this.simMat.uniforms.uTexel.value.set(1 / width, 1 / height);
  }
}
