import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { noiseGLSL } from '../shaders/noise.glsl';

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
${noiseGLSL}
${COMMON}
uniform sampler2DShadow tMoonShadow;
uniform samplerCubeShadow tPlayerShadow;
uniform float uPlayerNear, uPlayerFar, uMoonScatter;
uniform mat4 uMoonShadowMatrix;
uniform vec3 uCamPos, uMoonDir, uMoonColor, uAmbient, uPlayerPos, uPlayerColor, uSeedOffset;
uniform float uPlayerRadius, uGround, uHaze, uTime, uMarchDist;
uniform vec2 uRes;
varying vec2 vUv;
out vec4 outColor;

const int STEPS = 28;

float hg(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566 * pow(1.0 + g2 - 2.0 * g * c, 1.5)); }

// Two layers: a ground mist (scale height 2.5 m) and a thinner haze (scale height 70 m).
float density(vec3 p) {
  float n = fbm(p * vec3(0.06, 0.12, 0.06) + vec3(uTime * 0.03, 0.0, uTime * 0.01) + uSeedOffset, 2) * 0.5 + 0.5;
  return uGround * exp(-max(p.y + 1.0, 0.0) / 2.5) * (0.25 + 1.5 * n * n) + uHaze * exp(-max(p.y, 0.0) / 70.0) * (0.6 + 0.8 * n);
}

// Optical depth of the haze layer from t0 to t1 along o + t*d (the ground mist is negligible far away).
float hazeDepth(vec3 o, vec3 d, float t0, float t1) {
  float H = 70.0;
  if (abs(d.y) < 1e-3) return uHaze * exp(-max(o.y, 0.0) / H) * (t1 - t0);
  return uHaze * H * exp(-o.y / H) * (exp(-d.y * t0 / H) - exp(-d.y * t1 / H)) / d.y;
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

  // Interleaved gradient noise jitter: hides step banding as fine grain the upsample softens.
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float tMax = min(tEnd, uMarchDist);
  vec3 S = vec3(0.0);
  float T = 1.0;
  float tPrev = 0.0;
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
  // Remaining segment: analytic haze, unshadowed moon + ambient.
  if (tEnd > tMax) {
    float tau = hazeDepth(ro, rd, tMax, tEnd);
    float tr = exp(-tau);
    S += T * (moonIn * 0.35 + uAmbient) * (1.0 - tr); // beyond the shadow map: average canopy occlusion
    T *= tr;
  }
  // Player light: a dedicated march over the ray's intersection with the light's radius,
  // shadowed by its cube shadow map, so trunks and rocks cut shafts out of the glow.
  vec3 lp = uPlayerPos - ro;
  float b = dot(lp, rd);
  float h2 = dot(lp, lp) - b * b;
  float R = uPlayerRadius;
  if (h2 < R * R) {
    float span = sqrt(R * R - h2);
    float t0 = max(0.0, b - span), t1 = min(tEnd, b + span);
    const int PSTEPS = 16;
    float dtp = (t1 - t0) / float(PSTEPS);
    for (int i = 0; i < PSTEPS; i++) {
      float t = t0 + (float(i) + jit) * dtp;
      vec3 p = ro + rd * t;
      vec3 v = p - uPlayerPos;
      float dist = max(length(v), 0.8); // source has extent (and the cloak shades the core)
      float win = clamp(1.0 - pow(dist / R, 4.0), 0.0, 1.0);
      float att = win * win / (dist * dist);
      vec3 av = abs(v);
      float z = max(max(av.x, av.y), av.z);
      float dp = (uPlayerFar * (z - uPlayerNear)) / (z * (uPlayerFar - uPlayerNear));
      float vis = z < uPlayerNear ? 1.0 : texture(tPlayerShadow, vec4(v, dp));
      float sig = density(p);
      S += uPlayerColor * att * vis * sig * dtp * exp(-sig * t) * 0.0796; // isotropic phase 1/4pi
    }
  }
  outColor = vec4(S, T);
}`;

const COMPOSITE = /* glsl */ `
${COMMON}
uniform sampler2D tInput, tVol;
uniform vec2 uHalfRes;
uniform float uVolOnly;
varying vec2 vUv;
out vec4 outColor;
void main() {
  float zc = linearDepth(texture(tDepth, vUv).r);
  vec2 fp = vUv * uHalfRes - 0.5;
  vec2 base = floor(fp), fr = fp - base;
  vec4 acc = vec4(0.0); float wsum = 0.0;
  for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    vec2 o = vec2(i, j);
    vec2 uv = (base + o + 0.5) / uHalfRes;
    float zs = linearDepth(texture(tDepth, uv).r);
    vec2 bw = mix(1.0 - fr, fr, o);
    float w = bw.x * bw.y / (1e-3 + abs(zc - zs) / zc);
    acc += texture(tVol, uv) * w; wsum += w;
  }
  vec4 v = acc / max(wsum, 1e-6);
  vec4 c = texture(tInput, vUv);
  outColor = vec4(mix(c.rgb * v.a, vec3(0.0), uVolOnly) + v.rgb, c.a);
}`;

export interface FogParams { ground: number; haze: number; ambient: THREE.Color; marchDist: number; moonScatter: number }

export class VolumetricPass extends Pass {
  private half = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
  private march: THREE.ShaderMaterial;
  private comp: THREE.ShaderMaterial;
  /** Debug: show only the in-scattered light. */
  set volumeOnly(v: boolean) { this.comp.uniforms.uVolOnly.value = v ? 1 : 0; }

  constructor(
    private cam: THREE.PerspectiveCamera,
    private moon: THREE.DirectionalLight,
    private playerLight: THREE.PointLight,
    fog: FogParams,
    seedOffset: THREE.Vector3,
    time: { value: number },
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
      depthTest: false, depthWrite: false,
      uniforms: {
        ...common,
        tMoonShadow: { value: null },
        tPlayerShadow: { value: null },
        uPlayerNear: { value: 0.1 },
        uPlayerFar: { value: 10 },
        uMoonScatter: { value: fog.moonScatter },
        uMoonShadowMatrix: { value: moon.shadow.matrix },
        uCamPos: { value: new THREE.Vector3() },
        uMoonDir: { value: new THREE.Vector3() },
        uMoonColor: { value: new THREE.Color() },
        uAmbient: { value: fog.ambient },
        uPlayerPos: { value: new THREE.Vector3() },
        uPlayerColor: { value: new THREE.Color() },
        uPlayerRadius: { value: 1 },
        uGround: { value: fog.ground },
        uHaze: { value: fog.haze },
        uMarchDist: { value: fog.marchDist },
        uSeedOffset: { value: seedOffset },
        uTime: time,
        uRes: { value: new THREE.Vector2() },
      },
    });
    this.comp = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: VERT,
      fragmentShader: COMPOSITE,
      depthTest: false, depthWrite: false,
      uniforms: { ...common, tInput: { value: null }, tVol: { value: this.half.texture }, uVolOnly: { value: 0 }, uHalfRes: { value: new THREE.Vector2(1, 1) } },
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
    const ps = this.playerLight.shadow;
    u.tPlayerShadow.value = ps.map?.depthTexture ?? null;
    u.uPlayerNear.value = ps.camera.near;
    u.uPlayerFar.value = ps.camera.far;

    this.fullscreenMaterial = this.march;
    renderer.setRenderTarget(this.half);
    renderer.render(this.scene, this.camera);

    this.comp.uniforms.tInput.value = inputBuffer.texture;
    this.fullscreenMaterial = this.comp;
    renderer.setRenderTarget(this.renderToScreen ? null : outputBuffer);
    renderer.render(this.scene, this.camera);
  }

  override setSize(width: number, height: number): void {
    const w = Math.max(1, Math.ceil(width / 2)), h = Math.max(1, Math.ceil(height / 2));
    this.half.setSize(w, h);
    this.march.uniforms.uRes.value.set(w, h);
    this.comp.uniforms.uHalfRes.value.set(w, h);
  }
}
