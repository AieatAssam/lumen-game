import { hdrType } from './quality';
// Drowned-city water. Flooded streets and the drowned districts behind them share one material: Gerstner swell in
// the vertex shader, analytic normals plus rain rings and chop in the fragment shader, screen-space reflection and
// refraction against the opaque frame, foam where the water is shallow against the ground or a wall, and ordinary
// PBR lighting on top (so lamps lay glittering streaks across it).
//
// WaterPass runs straight after the scene render. Water meshes stay hidden during the scene render; the pass copies
// the opaque frame's colour and linear depth to a texture, then draws only the water into the same buffer, sampling
// that copy. Reflections and refraction therefore see this frame, with no lag and no feedback through the water.
import * as THREE from 'three';
import { Pass } from 'postprocessing';
import { noiseGLSL } from '../shaders/noise.glsl';
import { worldUniforms } from './materials';

const COPY_FRAG = /* glsl */ `
uniform sampler2D tInput, tDepth;
uniform float uNear, uFar;
varying vec2 vUv;
void main() {
  float d = texture2D(tDepth, vUv).r;
  float lin = uNear * uFar / (uFar - (uFar - uNear) * d);
  gl_FragColor = vec4(texture2D(tInput, vUv).rgb, lin);
}`;

/** Uniforms the water material reads, owned by the pass. */
export const waterUniforms = {
  tScene: { value: null as THREE.Texture | null },
  uProj: { value: new THREE.Matrix4() },
  uSceneTexel: { value: new THREE.Vector2(1, 1) },
};

/** Water material. aDepth (per vertex): metres from the surface down to the ground or bed below it; small values foam.
 * swell: Gerstner amplitude scale (streets small, the open drowned districts larger). */
/** Quality: screen-space reflection on the water (high tier); off, the surface reflects only the environment. Set before the first water material compiles. */
export const waterQuality = { ssr: true };
const waterMats: THREE.MeshStandardMaterial[] = [];
/** For checks: how many water materials are registered (a biome swap clears them). */
export const waterMatCount = (): number => waterMats.length;
/** A biome is torn down: its water materials go with it. */
export function clearWaterMats(): void { waterMats.length = 0; }
/** A tier step in place: SSR on or off on every water material made (each recompiles once). */
export function setWaterSSR(on: boolean): void {
  waterQuality.ssr = on;
  for (const m of waterMats) { const d = { ...m.defines }; if (on) delete d.NO_SSR; else d.NO_SSR = ''; m.defines = d; m.needsUpdate = true; }
}
export function waterMaterial(swell: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color: 0x000000, roughness: 0.06, metalness: 0 });
  waterMats.push(m);
  m.customProgramCacheKey = () => (m.defines && 'NO_SSR' in m.defines ? 'water-nossr' : 'water-ssr') + swell;
  if (!waterQuality.ssr) m.defines = { ...m.defines, NO_SSR: '' };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, waterUniforms, { uTime: worldUniforms.uTime, uSwell: { value: swell }, uSodium: worldUniforms.uSodium });
    const WAVES = /* glsl */ `
      uniform float uTime, uSwell;
      // Four Gerstner waves (direction, steepness, wavelength), mostly running along the street.
      void gerstner(vec2 p, inout vec3 disp, inout vec3 tx, inout vec3 tz) {
        vec4 W[4];
        W[0] = vec4(0.94, 0.34, 0.35, 7.0); W[1] = vec4(-0.6, 0.8, 0.3, 4.3);
        W[2] = vec4(0.2, -0.98, 0.25, 2.9); W[3] = vec4(-0.95, -0.3, 0.2, 1.7);
        for (int i = 0; i < 4; i++) {
          vec2 d = normalize(W[i].xy); float L = W[i].w, k = 6.2831853 / L, c = sqrt(9.8 / k);
          float a = W[i].z / k * uSwell, f = k * (dot(d, p) - c * uTime);
          float sf = sin(f), cf = cos(f);
          disp += vec3(d.x * a * cf, a * sf, d.y * a * cf);
          float q = W[i].z * uSwell;
          tx += vec3(-d.x * d.x * q * sf, d.x * q * cf, -d.x * d.y * q * sf);
          tz += vec3(-d.x * d.y * q * sf, d.y * q * cf, -d.y * d.y * q * sf);
        }
      }`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${WAVES}\nattribute float aDepth;\nvarying float vDepth;\nvarying vec3 vWPos;\nvarying vec3 vWN;`)
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        vec3 wp0 = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vec3 disp = vec3(0.0), tx = vec3(1.0, 0.0, 0.0), tz = vec3(0.0, 0.0, 1.0);
        float calm = smoothstep(0.0, 0.6, aDepth); // swell dies on the shallows
        gerstner(wp0.xz, disp, tx, tz);
        transformed += disp * calm;
        vWN = normalize(mix(vec3(0.0, 1.0, 0.0), normalize(cross(tz, tx)), calm));
        vDepth = aDepth;
        vWPos = wp0 + disp * calm;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${noiseGLSL}\nuniform sampler2D tScene;\nuniform mat4 uProj;\nuniform vec2 uSceneTexel;\nuniform float uTime;\nuniform vec3 uSodium;\nvarying float vDepth;\nvarying vec3 vWPos;\nvarying vec3 vWN;
        vec4 ssr;
        vec3 refracted;
        float foam;`)
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
        {
          // Chop and rain rings on top of the swell normal, all in world space, then into view space.
          vec3 P = vWPos;
          float e = 0.04;
          float c0 = fbm(vec3(P.xz * 1.6, uTime * 0.35), 3), cx = fbm(vec3(P.xz * 1.6 + vec2(e * 1.6, 0.0), uTime * 0.35), 3), cz = fbm(vec3(P.xz * 1.6 + vec2(0.0, e * 1.6), uTime * 0.35), 3);
          vec3 wn = normalize(vWN + vec3(-(cx - c0) / e, 0.0, -(cz - c0) / e) * 0.025);
          vec2 rc = P.xz * 2.2; vec2 ci = floor(rc); vec2 cf = fract(rc) - 0.5;
          for (int k = 0; k < 2; k++) {
            vec2 cc = ci + vec2(float(k) * 0.5);
            float rh = fract(sin(dot(cc, vec2(127.1, 311.7))) * 43758.5453);
            float ph = fract(uTime * 1.1 + rh);
            vec2 dc = fract(rc + float(k) * 0.5) - 0.5 - (vec2(fract(rh * 7.3), fract(rh * 3.1)) - 0.5) * 0.5;
            float rr = length(dc);
            float wave = cos(rr * 55.0 - ph * 18.0) * exp(-rr * 7.0) * (1.0 - ph) * smoothstep(0.0, 0.04, ph) * (1.0 - smoothstep(0.2, 0.45, rr));
            wn.xz += dc / max(rr, 1e-3) * wave * 0.22;
          }
          wn = normalize(wn);
          normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
          // Screen-space reflection, view space, against this frame's opaque colour and depth.
          vec3 vp = -vViewPosition;
          vec3 rd = normalize(reflect(normalize(vp), normal));
          ssr = vec4(0.0);
          #ifndef NO_SSR
          float t = 0.15, hit = 0.0;
          vec2 huv = vec2(0.0);
          for (int i = 0; i < 28; i++) {
            vec3 q = vp + rd * t;
            vec4 c = uProj * vec4(q, 1.0);
            vec2 uv = c.xy / c.w * 0.5 + 0.5;
            if (c.w <= 0.0 || any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) break;
            float sd = texture2D(tScene, uv).a, rz = -q.z;
            if (rz > sd && rz < sd + 0.35 + t * 0.06) { hit = 1.0; huv = uv; break; }
            t *= 1.18;
          }
          if (hit > 0.0) {
            vec2 edge = smoothstep(vec2(0.0), vec2(0.08), huv) * (1.0 - smoothstep(vec2(0.92), vec2(1.0), huv));
            ssr = vec4(texture2D(tScene, huv).rgb, hit * edge.x * edge.y);
          }
          #endif
          // Refraction: the bed seen through the surface, bent by the normal, absorbed with depth.
          vec4 sc = uProj * vec4(vp, 1.0);
          vec2 suv = sc.xy / sc.w * 0.5 + 0.5;
          vec2 ruv = clamp(suv + wn.xz * vec2(0.04, 0.03) * clamp(vDepth, 0.0, 1.0), vec2(0.001), vec2(0.999));
          float bedZ = texture2D(tScene, ruv).a;
          if (bedZ < -vp.z) ruv = suv; // the bent sample landed in front of the water: use the straight one
          float through = max(texture2D(tScene, ruv).a - (-vp.z), 0.0);
          float path = min(vDepth * 1.6 + through * 0.25, 40.0);
          vec3 absorb = exp(-path * vec3(1.9, 0.75, 0.85));
          refracted = texture2D(tScene, ruv).rgb * absorb + vec3(0.0006, 0.0016, 0.0016) * (1.0 - absorb);
        }`)
      .replace('#include <lights_fragment_maps>', /* glsl */ `#include <lights_fragment_maps>
        #ifdef USE_ENVMAP
          radiance = mix(radiance, ssr.rgb, ssr.a);
        #endif`)
      .replace('#include <emissivemap_fragment>', /* glsl */ `
        {
          float NoV = clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
          float F = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
          totalEmissiveRadiance += refracted * (1.0 - F) * (1.0 - foam);
        }`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.7, foam);')
      .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
        {
          // Foam: a broken band where the water is shallow (against the ground, a kerb or a wall).
          float fn = fbm(vec3(vWPos.xz * 3.0, uTime * 0.25), 3) * 0.5 + 0.5;
          foam = (1.0 - smoothstep(0.0, 0.16, vDepth + (fn - 0.5) * 0.12)) * smoothstep(0.35, 0.65, fn + 0.3);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.35, 0.4, 0.4), foam);
        }`);
  };
  m.customProgramCacheKey = () => 'lumen-water';
  return m;
}

/** Copies the opaque frame and draws the water over it (see the file comment). */
export class WaterPass extends Pass {
  readonly copy: THREE.WebGLRenderTarget;
  private readonly copyMat: THREE.ShaderMaterial;
  private readonly hidden: THREE.Object3D[] = [];
  constructor(private readonly worldScene: THREE.Scene, private readonly cam: THREE.PerspectiveCamera, readonly water: THREE.Object3D[]) {
    super('WaterPass');
    this.needsSwap = false;
    this.needsDepthTexture = true;
    this.copy = new THREE.WebGLRenderTarget(1, 1, { type: hdrType(), depthBuffer: false });
    this.copyMat = new THREE.ShaderMaterial({
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 1.0, 1.0); }',
      fragmentShader: COPY_FRAG,
      depthTest: false, depthWrite: false,
      uniforms: { tInput: { value: null }, tDepth: { value: null }, uNear: { value: cam.near }, uFar: { value: cam.far } },
    });
    this.fullscreenMaterial = this.copyMat;
    waterUniforms.tScene.value = this.copy.texture;
    for (const w of water) w.visible = false;
  }
  override setDepthTexture(t: THREE.Texture): void { this.copyMat.uniforms.tDepth.value = t; }
  override setSize(w: number, h: number): void {
    const cw = Math.max(1, Math.ceil(w * 0.75)), ch = Math.max(1, Math.ceil(h * 0.75));
    this.copy.setSize(cw, ch);
    waterUniforms.uSceneTexel.value.set(1 / cw, 1 / ch);
  }
  override render(renderer: THREE.WebGLRenderer, inputBuffer: THREE.WebGLRenderTarget): void {
    this.copyMat.uniforms.tInput.value = inputBuffer.texture;
    this.fullscreenMaterial = this.copyMat;
    renderer.setRenderTarget(this.copy);
    renderer.render(this.scene, this.camera);
    waterUniforms.uProj.value.copy(this.cam.projectionMatrix);
    // Draw only the water into the frame, over its depth. Shadow maps are already current for this frame.
    const kids = this.worldScene.children, hidden = this.hidden;
    hidden.length = 0;
    for (const k of kids) if (k.visible && !(k as THREE.Light).isLight && !this.water.includes(k)) { k.visible = false; hidden.push(k); }
    for (const w of this.water) w.visible = true;
    const sm = renderer.shadowMap.autoUpdate, ac = renderer.autoClear, bg = this.worldScene.background;
    renderer.shadowMap.autoUpdate = false; renderer.autoClear = false; this.worldScene.background = null;
    renderer.setRenderTarget(inputBuffer);
    renderer.render(this.worldScene, this.cam);
    renderer.shadowMap.autoUpdate = sm; renderer.autoClear = ac; this.worldScene.background = bg;
    for (const w of this.water) w.visible = false;
    for (const k of hidden) k.visible = true;
  }
}
