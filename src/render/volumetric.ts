import { hdrType } from './quality';
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { mulberry32 } from '../rng';
import { BLOB_SLOTS, worldUniforms } from './materials';

// Volumetric fog. A half-resolution ray march integrates height fog with noise, moon in-scatter
// shadowed by the moon's shadow map (the light shafts) and the
// player's point light marched over its radius and shadowed by its cube shadow map. Beyond the march distance the fog continues analytically.
// A full-resolution composite does a depth-aware (joint bilateral) upsample: scene * T + inscatter.

const VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

const COMMON = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 uProjInv, uCamWorld;
uniform float uNear, uFar;
float linearDepth(float d) { return uNear * uFar / ((uFar - uNear) * d - uFar) * -1.0; }
vec3 viewPos(vec2 uv, float d) { vec4 v = uProjInv * vec4(vec3(uv, d) * 2.0 - 1.0, 1.0); return v.xyz / v.w; }
`;

const MARCH = /* glsl */ `
precision highp sampler3D;
${COMMON}
uniform sampler3D tNoise;
uniform sampler2DShadow tMoonShadow;
uniform samplerCubeShadow tPlayerShadow, tLeakShadow;
uniform float uLeakNear, uLeakFar;
uniform float uPlayerNear, uPlayerFar, uMoonScatter, uFarMoon;
uniform mat4 uMoonShadowMatrix;
uniform vec3 uCamPos, uMoonDir, uMoonColor, uAmbient, uPlayerPos, uPlayerColor, uSeedOffset;
uniform vec4 uHood; // the hero's hood (centre, radius; w < 0 when none): its air gathers none of the core's light
uniform float uPlayerRadius, uGround, uHaze, uTime, uMarchDist;
uniform vec4 uLamps[4];
uniform vec3 uSodium;
uniform vec2 uRes;
varying vec2 vUv;
out vec4 outColor;

const int STEPS = 28;

float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }

// Two layers: a ground mist (scale height 2.5 m) and a thinner haze (scale height 70 m).
float density(vec3 p) {
  float n = texture(tNoise, p * vec3(1.0 / 48.0, 1.0 / 24.0, 1.0 / 48.0) + vec3(uTime * 0.0006, 0.0, uTime * 0.0002)).r;
  return uGround * exp(-max(p.y + 1.0, 0.0) / 2.5) * (0.25 + 1.5 * n * n) + uHaze * exp(-max(p.y, 0.0) / 70.0) * (0.6 + 0.8 * n);
}

// Optical depth of the haze layer from t0 to t1 along o + t*d (the ground mist is negligible far away).
float hazeDepth(vec3 o, vec3 d, float t0, float t1) {
  float H = 70.0;
  if (abs(d.y) < 1e-3) return uHaze * exp(-max(o.y, 0.0) / H) * (t1 - t0);
  return uHaze * H * exp(-o.y / H) * (exp(-d.y * t0 / H) - exp(-d.y * t1 / H)) / d.y;
}

// Optical depth of the ground mist at its mean density (0.25 + 1.5 E[n^2] ~ 0.75), scale height 2.5 m above y = -1.
float mistDepth(vec3 o, vec3 d, float t1) {
  float H = 2.5, y0 = max(o.y + 1.0, 0.0), k = uGround * 0.75;
  if (abs(d.y) < 1e-3) return k * exp(-y0 / H) * t1;
  return k * H * exp(-y0 / H) * (1.0 - exp(-d.y * t1 / H)) / d.y;
}

float moonShadow(vec3 p) {
  vec4 c = uMoonShadowMatrix * vec4(p, 1.0);
  c.xyz /= c.w;
  if (any(lessThan(c.xyz, vec3(0.0))) || any(greaterThan(c.xyz, vec3(1.0)))) return 1.0;
  return texture(tMoonShadow, vec3(c.xy, c.z - 0.001));
}

void main() {
  float d = texture(tDepth, vUv).r;
  vec3 vp = viewPos(vUv, d);
  vec3 wp = (uCamWorld * vec4(vp, 1.0)).xyz;
  vec3 ro = uCamPos;
  float tEnd = length(wp - ro);
  vec3 rd = (wp - ro) / tEnd;

  float cosM = dot(rd, uMoonDir);
  vec3 moonIn = uMoonScatter * (uMoonColor * hg(cosM, 0.6) + uMoonColor * hg(cosM, -0.2) * 0.3);

  // White-noise jitter: hides step banding as unstructured grain that the 3x3 upsample averages down
  // (interleaved gradient noise left a visible checker on dark surfaces).
  vec3 hq = fract(vec3(gl_FragCoord.xyx) * 0.1031); hq += dot(hq, hq.yzx + 33.33);
  float jit = fract((hq.x + hq.y) * hq.z);
#ifdef ANALYTIC
  // Low tier: no march. The haze and the ground mist (at its mean noise density) in closed form, the moon unshadowed.
  float tMax = 0.0;
#else
  float tMax = min(tEnd, uMarchDist);
#endif
  vec3 S = vec3(0.0);
  float T = 1.0;
  float tPrev = 0.0;
#ifndef ANALYTIC
  for (int i = 0; i < STEPS; i++) {
    float f = (float(i) + jit) / float(STEPS);
    float t = tMax * f * f;
    float dt = t - tPrev; tPrev = t;
    vec3 p = ro + rd * t;
    float sig = density(p);
    vec3 L = moonIn * moonShadow(p) + uAmbient;
    float tr = exp(-sig * dt);
    S += T * L * (1.0 - tr); // energy-conserving integration (sigma_s = sigma_t)
    T *= tr;
  }
#endif
  // Remaining segment: analytic haze, unshadowed moon + ambient.
  if (tEnd > tMax) {
    float tau = hazeDepth(ro, rd, tMax, tEnd);
#ifdef ANALYTIC
    tau += mistDepth(ro, rd, tEnd);
#endif
    float tr = exp(-tau);
#ifdef ANALYTIC
    S += T * (moonIn * 0.8 * uFarMoon / 0.35 + uAmbient) * (1.0 - tr); // the whole ray: mostly unshadowed in the open (a cave's vault scaled by uFarMoon)
#else
    S += T * (moonIn * uFarMoon + uAmbient) * (1.0 - tr); // beyond the march: average occlusion (canopy; a cave's vault nearly all)
#endif
    T *= tr;
  }
  // Player light: a dedicated march over the ray's intersection with the light's radius,
  // shadowed by its cube shadow map, so trunks and rocks cut shafts out of the glow.
  vec3 lp = uPlayerPos - ro;
  float b = dot(lp, rd);
  float h2 = dot(lp, lp) - b * b;
  float R = uPlayerRadius;
#ifdef ANALYTIC
  if (h2 < R * R) { // closed-form point in-scatter (as the street lamps), unshadowed
    float hq = max(sqrt(max(h2, 0.0)), 0.8);
    float ang = atan((tEnd - b) / hq) - atan(-b / hq);
    // The hood's air gathers none of the core's light (as the marched branch): drop the angle the ray spends inside it.
    vec3 hc = uHood.xyz - ro;
    float hb = dot(hc, rd), hd2 = dot(hc, hc) - hb * hb;
    if (uHood.w > 0.0 && hd2 < uHood.w * uHood.w) {
      float hs = sqrt(uHood.w * uHood.w - hd2);
      float ha = clamp(hb - hs, 0.0, tEnd), hz = clamp(hb + hs, 0.0, tEnd);
      ang -= atan((hz - b) / hq) - atan((ha - b) / hq);
    }
    float sig = density(uPlayerPos);
    S += uPlayerColor * sig * ang / hq * 0.0796 * (1.0 - smoothstep(0.0, R, sqrt(max(h2, 0.0))));
  }
#else
  if (h2 < R * R) {
    float span = sqrt(R * R - h2);
    float t0 = max(0.0, b - span), t1 = min(tEnd, b + span);
    // Equi-angular sampling: steps are spaced evenly in the angle seen from the light, so they bunch up
    // where the ray passes closest to it and the inverse-square peak is sampled without noise.
    const int PSTEPS = 16;
    float hh = max(sqrt(max(h2, 0.0)), 0.05);
    float th0 = atan((t0 - b) / hh), th1 = atan((t1 - b) / hh);
    for (int i = 0; i < PSTEPS; i++) {
      float th = mix(th0, th1, (float(i) + jit) / float(PSTEPS));
      float t = b + hh * tan(th);
      float dtp = (th1 - th0) / float(PSTEPS) * (hh * hh + (t - b) * (t - b)) / hh;
      vec3 p = ro + rd * t;
      vec3 v = p - uPlayerPos;
      float dist = max(length(v), 0.8); // source has extent (and the cloak shades the core)
      float win = clamp(1.0 - pow(dist / R, 4.0), 0.0, 1.0);
      float att = win * win / (dist * dist);
      vec3 av = abs(v);
      float z = max(max(av.x, av.y), av.z);
      float dp = (uPlayerFar * (z - uPlayerNear)) / (z * (uPlayerFar - uPlayerNear));
#ifdef NO_PLAYER_SHADOW
      float vis = 1.0;
#else
      float vis = z < uPlayerNear ? 1.0 : texture(tPlayerShadow, vec4(v, dp));
      // Close to the figure the leak light's shadow (which includes the cloak) decides what escapes.
      if (z < uLeakFar) {
        float dl = (uLeakFar * (z - uLeakNear)) / (z * (uLeakFar - uLeakNear));
        vis *= mix(texture(tLeakShadow, vec4(v, dl)), 1.0, smoothstep(0.6 * uLeakFar, uLeakFar, z));
      }
#endif
      vis *= smoothstep(uHood.w, uHood.w + 0.1, distance(p, uHood.xyz));
      float sig = density(p);
      S += uPlayerColor * att * vis * sig * dtp * exp(-sig * t) * 0.0796; // isotropic phase 1/4pi
    }
  }
#endif
  // Street lamps (drowned city): closed-form in-scatter of a point source in a locally uniform medium along the
  // whole ray, weighted toward the downward cone under the lamp head. Unshadowed; cheap enough for four.
  for (int i = 0; i < 4; i++) {
    vec4 L = uLamps[i];
    if (L.w <= 0.0) continue;
    vec3 lq = L.xyz - ro;
    float bq = dot(lq, rd);
    float hq = max(sqrt(max(dot(lq, lq) - bq * bq, 0.0)), 0.12);
    float ang = atan((tEnd - bq) / hq) - atan(-bq / hq);
    vec3 pc = ro + rd * clamp(bq, 0.0, tEnd);
    vec3 dv = (pc - L.xyz) / max(length(pc - L.xyz), 1e-3);
    float cone = 0.2 + 0.8 * smoothstep(0.25, 0.85, -dv.y);
    float sig = density(L.xyz - vec3(0.0, 1.5, 0.0));
    S += uSodium * L.w * sig * ang / hq * 0.0796 * cone * exp(-sig * max(bq, 0.0));
  }
  outColor = vec4(S, T);
}`;

const COMPOSITE = /* glsl */ `
${COMMON}
uniform sampler2D tInput, tVol;
uniform vec2 uHalfRes;
uniform float uVolOnly;
uniform vec4 uBlobs[${BLOB_SLOTS}];
varying vec2 vUv;
out vec4 outColor;
void main() {
  float zc = linearDepth(texture(tDepth, vUv).r);
  // 3x3 half-res taps, tent-weighted in space and by depth similarity: upsamples without bleeding
  // across silhouettes and averages away the per-pixel march jitter.
  vec2 fp = vUv * uHalfRes - 0.5;
  vec2 base = floor(fp + 0.5);
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 t = base + vec2(i, j);
    vec2 uv = (t + 0.5) / uHalfRes;
    float zs = linearDepth(texture(tDepth, uv).r);
    vec2 d = abs(t - fp);
    float sw = max(0.0, 1.5 - d.x) * max(0.0, 1.5 - d.y);
    float w = sw / (1e-3 + abs(zc - zs) / zc);
    acc += texture(tVol, uv) * w; wsum += w;
  }
  vec4 v = acc / max(wsum, 1e-6);
  vec4 c = texture(tInput, vUv);
  // A light touching a surface can overflow half float (Inf); bloom would smear it into a black frame. Clamp here.
  vec3 cc = min(c.rgb, vec3(3e4));
  if (any(isnan(cc))) cc = vec3(0.0);
  // Low tier contact shadows (no shadow maps): darken the ground under the figures after the fog, which would
  // otherwise wash a surface shadow out at play distance. Only near the ground plane at each one's feet.
  float sh = 1.0;
  if (uBlobs[0].w > 0.0) {
    vec3 wp = (uCamWorld * vec4(viewPos(vUv, texture(tDepth, vUv).r), 1.0)).xyz;
    for (int i = 0; i < ${BLOB_SLOTS}; i++) {
      vec4 b = uBlobs[i]; if (b.w <= 0.0) break; // filled in order: the first empty slot ends them
      vec3 q = wp - b.xyz; float r = length(vec2(q.x / b.w, q.z / (b.w * 2.6)));
      sh *= 1.0 - 0.8 * (1.0 - smoothstep(0.0, 1.0, r)) * (1.0 - smoothstep(0.1, 0.45, abs(q.y)));
    }
  }
  outColor = vec4((mix(cc * v.a, vec3(0.0), uVolOnly) + v.rgb) * sh, c.a);
}`;

// Tileable 3-octave value-noise FBM baked into a 64^3 texture once at load: the march then pays one
// texture fetch per step for its density variation instead of evaluating simplex noise.
/** Baked once per seed and kept for the document (shared by every biome build; never disposed). */
const bakeNoise3DCache = new Map<string, THREE.Data3DTexture>();
function bakeNoise3D(seed: number, size = 64): THREE.Data3DTexture {
  const key = `${seed}:${size}`, hit = bakeNoise3DCache.get(key);
  if (hit) return hit;
  const t = bakeNoise3DRaw(seed, size); t.userData.keep = true; bakeNoise3DCache.set(key, t); return t;
}
function bakeNoise3DRaw(seed: number, size: number): THREE.Data3DTexture {
  const r = mulberry32(seed);
  const lattice = new Float32Array(32 * 32 * 32).map(() => r());
  const s = (t: number) => t * t * t * (t * (t * 6 - 15) + 10);
  const value = (x: number, y: number, z: number, period: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
    const fx = s(x - xi), fy = s(y - yi), fz = s(z - zi);
    const at = (i: number, j: number, k: number) => lattice[((i % period) * 32 + (j % period)) * 32 + (k % period)];
    const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
    const plane = (k: number) => lerp(lerp(at(xi, yi, k), at(xi + 1, yi, k), fx), lerp(at(xi, yi + 1, k), at(xi + 1, yi + 1, k), fx), fy);
    return lerp(plane(zi), plane(zi + 1), fz);
  };
  const data = new Uint8Array(size * size * size);
  let i = 0;
  for (let z = 0; z < size; z++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    let v = 0, amp = 0.5, norm = 0;
    for (let o = 0, period = 4; o < 3; o++, period *= 2) {
      const f = period / size;
      v += amp * value(x * f, y * f, z * f, period); norm += amp; amp *= 0.5;
    }
    data[i++] = Math.round((v / norm) * 255);
  }
  const t = new THREE.Data3DTexture(data, size, size, size);
  t.format = THREE.RedFormat;
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

export interface FogParams { ground: number; haze: number; ambient: THREE.Color; marchDist: number; moonScatter: number; farMoon?: number }

const NO_HOOD = new THREE.Vector4(0, 0, 0, -1);
export class VolumetricPass extends Pass {
  private half = new THREE.WebGLRenderTarget(1, 1, { type: hdrType(), depthBuffer: false });
  private march: THREE.ShaderMaterial;
  private comp: THREE.ShaderMaterial;
  /** Debug: show only the in-scattered light. */
  set volumeOnly(v: boolean) { this.comp.uniforms.uVolOnly.value = v ? 1 : 0; }

  constructor(
    private cam: THREE.PerspectiveCamera,
    private moon: THREE.DirectionalLight,
    private playerLight: THREE.PointLight,
    private leakLight: THREE.PointLight,
    fog: FogParams,
    seedOffset: THREE.Vector3,
    time: { value: number },
    /** Quality: march at 1/div resolution (2 or 4); 0 = analytic fog only. playerShadow: shafts from the player's light. */
    private div: 0 | 2 | 4 = 2,
    playerShadow = true,
  ) {
    super('VolumetricPass');
    this.needsDepthTexture = true;
    const common = {
      tDepth: { value: null as THREE.Texture | null },
      uProjInv: { value: new THREE.Matrix4() },
      uCamWorld: { value: new THREE.Matrix4() },
      uNear: { value: cam.near },
      uFar: { value: cam.far },
    };
    this.march = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: MARCH,
      defines: { ...(div === 0 ? { ANALYTIC: '' } : {}), ...(playerShadow ? {} : { NO_PLAYER_SHADOW: '' }) },
      depthTest: false, depthWrite: false,
      uniforms: {
        ...common,
        tMoonShadow: { value: null },
        tPlayerShadow: { value: null },
        tLeakShadow: { value: null },
        uLeakNear: { value: 0.05 },
        uLeakFar: { value: 1 },
        uPlayerNear: { value: 0.1 },
        uPlayerFar: { value: 10 },
        uMoonScatter: { value: fog.moonScatter },
        uFarMoon: { value: fog.farMoon ?? 0.35 },
        uMoonShadowMatrix: { value: moon.shadow.matrix },
        uCamPos: { value: new THREE.Vector3() },
        uMoonDir: { value: new THREE.Vector3() },
        uMoonColor: { value: new THREE.Color() },
        uAmbient: { value: fog.ambient },
        uPlayerPos: { value: new THREE.Vector3() },
        uPlayerColor: { value: new THREE.Color() },
        uPlayerRadius: { value: 1 },
        uHood: { value: new THREE.Vector4(0, 0, 0, -1) },
        uGround: { value: fog.ground },
        uHaze: { value: fog.haze },
        uMarchDist: { value: fog.marchDist },
        uSeedOffset: { value: seedOffset },
        tNoise: { value: bakeNoise3D(Math.floor(seedOffset.x * 1e4)) },
        uTime: time,
        uRes: { value: new THREE.Vector2() },
        uLamps: worldUniforms.uLamps,
        uSodium: worldUniforms.uSodium,
      },
    });
    this.comp = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: COMPOSITE,
      depthTest: false, depthWrite: false,
      uniforms: { ...common, tInput: { value: null }, tVol: { value: this.half.texture }, uVolOnly: { value: 0 }, uBlobs: worldUniforms.uBlobs, uHalfRes: { value: new THREE.Vector2(1, 1) } },
    });
    // Both materials must see the same tDepth/camera uniform objects.
    this.comp.uniforms.tDepth = this.march.uniforms.tDepth;
    this.comp.uniforms.uProjInv = this.march.uniforms.uProjInv;
    this.comp.uniforms.uCamWorld = this.march.uniforms.uCamWorld;
    this.fullscreenMaterial = this.march;
  }

  override setDepthTexture(depthTexture: THREE.Texture): void {
    this.march.uniforms.tDepth.value = depthTexture;
  }

  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget, outputBuffer: THREE.WebGLRenderTarget): void {
    const u = this.march.uniforms;
    u.uProjInv.value.copy(this.cam.projectionMatrixInverse);
    u.uCamWorld.value.copy(this.cam.matrixWorld);
    u.uCamPos.value.setFromMatrixPosition(this.cam.matrixWorld);
    u.uMoonDir.value.subVectors(this.moon.position, this.moon.target.position).normalize();
    u.uMoonColor.value.copy(this.moon.color).multiplyScalar(this.moon.intensity);
    u.tMoonShadow.value = this.moon.shadow.map?.depthTexture ?? null;
    this.playerLight.getWorldPosition(u.uPlayerPos.value);
    u.uPlayerColor.value.copy(this.playerLight.color).multiplyScalar(this.playerLight.intensity);
    u.uPlayerRadius.value = this.playerLight.distance;
    u.uHood.value.copy(this.playerLight.userData.hood ?? NO_HOOD);
    const ps = this.playerLight.shadow;
    u.tPlayerShadow.value = ps.map?.depthTexture ?? null;
    u.uPlayerNear.value = ps.camera.near;
    u.uPlayerFar.value = ps.camera.far;
    const ls = this.leakLight.shadow;
    u.tLeakShadow.value = ls.map?.depthTexture ?? null;
    u.uLeakNear.value = ls.camera.near;
    u.uLeakFar.value = ls.camera.far;

    this.fullscreenMaterial = this.march;
    renderer.setRenderTarget(this.half);
    renderer.render(this.scene, this.camera);

    this.comp.uniforms.tInput.value = inputBuffer.texture;
    this.fullscreenMaterial = this.comp;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  private fullW = 1; private fullH = 1;
  /** A tier step in place: the program a fresh load of that tier builds (march at 1/div, or analytic fog only; shafts
   * from the player's light or not) and the buffer resized to match. */
  setTier(div: 0 | 2 | 4, playerShadow: boolean): void {
    this.div = div;
    const d = { ...this.march.defines };
    if (div === 0) d.ANALYTIC = ''; else delete d.ANALYTIC;
    if (playerShadow) delete d.NO_PLAYER_SHADOW; else d.NO_PLAYER_SHADOW = '';
    if (JSON.stringify(d) !== JSON.stringify(this.march.defines)) { this.march.defines = d; this.march.needsUpdate = true; }
    this.setSize(this.fullW, this.fullH);
  }
  get defines(): string[] { return Object.keys(this.march.defines ?? {}).sort(); }
  /** The fog buffer's size (for checks). */
  get bufferSize(): [number, number] { return [this.half.width, this.half.height]; }
  override setSize(width: number, height: number): void {
    this.fullW = width; this.fullH = height;
    const k = this.div || 4; // analytic fog is smooth: a quarter-size buffer is plenty
    const w = Math.max(1, Math.ceil(width / k)), h = Math.max(1, Math.ceil(height / k));
    this.half.setSize(w, h);
    this.march.uniforms.uRes.value.set(w, h);
    this.comp.uniforms.uHalfRes.value.set(w, h);
  }
}
