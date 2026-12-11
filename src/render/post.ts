import { hdrType, runtime } from './quality';
import * as THREE from 'three';
import { QUALITY, type Quality } from './quality';
import {
  BloomEffect, BlendFunction, FXAAEffect, DepthOfFieldEffect, Effect, EffectAttribute, EffectComposer, EffectPass, LUT3DEffect,
  LookupTexture, NormalPass, Pass, RenderPass, SSAOEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from 'postprocessing';
import { noiseGLSL } from '../shaders/noise.glsl';
import { VolumetricPass } from './volumetric';

// Lens: adds the bloom texture again weighted by procedural lens dirt (smudges, specks, a wipe
// streak), then applies exposure. Sits after bloom and before tone mapping.
/** The mean scene luminance the grade was tuned at: exposure is unchanged there. */
export let EYE_KEY = 0.05;
export const setEyeKey = (k: number) => { EYE_KEY = k; };
class LensEffect extends Effect {
  constructor(bloom: BloomEffect, exposure: number, dirt: number, adapted: { value: THREE.Texture }) {
    super('LensEffect', /* glsl */ `
      ${noiseGLSL}
      uniform sampler2D tBloom;
      uniform float exposure, dirtAmount, uKey;
      uniform sampler2D tAdapted;
      float speck(vec2 uv, float scale, float seed) {
        vec2 g = uv * scale; vec2 c = floor(g);
        vec2 h = fract(sin(vec2(dot(c, vec2(127.1, 311.7)), dot(c, vec2(269.5, 183.3))) + seed) * 43758.5453);
        float r = mix(0.08, 0.35, h.y);
        float d = length(fract(g) - 0.25 - 0.5 * h);
        return step(0.72, h.x) * (1.0 - smoothstep(r * 0.4, r, d)) * (0.4 + 0.6 * h.y);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 a = vec2(uv.x * 1.777, uv.y);
        float smudge = smoothstep(-0.1, 0.8, fbm(vec3(a * 2.2, 3.0), 5));
        float wipe = (1.0 - smoothstep(0.0, 0.35, abs(a.y - 0.35 * a.x - 0.1 + 0.08 * snoise(vec3(a * 3.0, 9.0))))) * 0.6;
        float d = 0.25 + smudge + wipe + speck(a, 18.0, 1.0) * 2.0 + speck(a, 41.0, 5.0) * 1.2;
        vec3 bloom = texture(tBloom, uv).rgb;
        float eye = uKey <= 0.0 ? 1.0 : clamp(uKey / exp(texture(tAdapted, vec2(0.5)).r), 0.7, 1.6); // adaptation, within a band
        outputColor = vec4((inputColor.rgb + bloom * d * dirtAmount) * exposure * eye, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      uniforms: new Map<string, THREE.Uniform>([
        ['tBloom', new THREE.Uniform(bloom.texture)],
        ['exposure', new THREE.Uniform(exposure)],
        ['dirtAmount', new THREE.Uniform(dirt)],
        ['tAdapted', adapted as THREE.Uniform],
        ['uKey', new THREE.Uniform(EYE_KEY)],
      ]),
    });
  }
}

// Auto exposure (the eye adapting): the scene's mean log luminance from 64 taps of the HDR frame into a 1x1 target,
// eased toward on the GPU (no readback, no stall) at different rates for brightening and darkening. LensEffect
// reads the adapted value and scales exposure by key / adapted, within a narrow band: the grade stays as tuned for an
// ordinary scene, and only real swings (a cave, a lightning-lit storm, the ending's flood) move it.
export class ExposurePass extends Pass {
  private readonly meter = new THREE.ShaderMaterial({
    uniforms: { tIn: { value: null } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D tIn;
      void main() {
        float s = 0.0;
        for (int i = 0; i < 8; i++) for (int j = 0; j < 8; j++) {
          vec3 c = texture(tIn, (vec2(i, j) + 0.5) / 8.0).rgb;
          s += log(max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4));
        }
        gl_FragColor = vec4(s / 64.0, 0.0, 0.0, 1.0);
      }`,
    depthTest: false, depthWrite: false,
  });
  private readonly adapt = new THREE.ShaderMaterial({
    uniforms: { tPrev: { value: null }, tCur: { value: null }, uK: { value: new THREE.Vector2() } },
    vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `uniform sampler2D tPrev, tCur; uniform vec2 uK;
      void main() {
        float p = texture(tPrev, vec2(0.5)).r, c = texture(tCur, vec2(0.5)).r;
        gl_FragColor = vec4(uK.y > 0.5 ? c : mix(p, c, c > p ? uK.x : uK.x * 0.5), 0.0, 0.0, 1.0); // darkening adapts slower
      }`,
    depthTest: false, depthWrite: false,
  });
  private readonly cur = new THREE.WebGLRenderTarget(1, 1, { type: hdrType(), depthBuffer: false });
  private a = new THREE.WebGLRenderTarget(1, 1, { type: hdrType(), depthBuffer: false });
  private b = this.a.clone();
  private first = true;
  /** The adapted log luminance (1x1, red). */
  readonly texture = { value: this.a.texture as THREE.Texture };
  constructor() {
    super('ExposurePass'); this.needsSwap = false; this.fullscreenMaterial = this.meter;
    if (hdrType() === THREE.UnsignedByteType) { // no float targets to hold a log value: a fixed eye at the key
      this.enabled = false;
      const t = new THREE.DataTexture(new Float32Array([Math.log(EYE_KEY), 0, 0, 1]), 1, 1, THREE.RGBAFormat, THREE.FloatType); t.needsUpdate = true;
      this.texture.value = t;
    }
  }
  override render(renderer: THREE.WebGLRenderer, input: THREE.WebGLRenderTarget, _out: THREE.WebGLRenderTarget, dt = 1 / 60): void {
    this.meter.uniforms.tIn.value = input.texture;
    this.fullscreenMaterial = this.meter; renderer.setRenderTarget(this.cur); renderer.render(this.scene, this.camera);
    this.adapt.uniforms.tPrev.value = this.a.texture; this.adapt.uniforms.tCur.value = this.cur.texture;
    (this.adapt.uniforms.uK.value as THREE.Vector2).set(1 - Math.exp(-Math.min(dt, 0.1) * 1.6), this.first ? 1 : 0);
    this.fullscreenMaterial = this.adapt; renderer.setRenderTarget(this.b); renderer.render(this.scene, this.camera);
    [this.a, this.b] = [this.b, this.a]; this.texture.value = this.a.texture; this.first = false;
  }
}

// Film grain: luminance-weighted, strongest in the mid-tones like real stock. Deterministic per frame index.
class GrainEffect extends Effect {
  constructor(amount: number) {
    super('GrainEffect', /* glsl */ `
      uniform float amount, frameIndex;
      float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 p = gl_FragCoord.xy + frameIndex * vec2(113.0, 71.0);
        float n = (h(p) + h(p + 17.3) + h(p + 41.9)) / 3.0 - 0.5; // ~triangular
        float l = dot(inputColor.rgb, vec3(0.2126, 0.7152, 0.0722));
        float w = amount * (sqrt(l) * 0.8 + 0.02);
        outputColor = vec4(max(inputColor.rgb + n * w, 0.0), inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      uniforms: new Map<string, THREE.Uniform>([['amount', new THREE.Uniform(amount)], ['frameIndex', new THREE.Uniform(0)]]),
    });
  }
}

// Ash-forest grade, generated as a 3D LUT over display-referred (sRGB) values:
// cool charcoal shadows, ember-warm highlights, restrained saturation, gentle S-curve.
function ashForestLUT(saturation: number, size = 32): LookupTexture {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), g / (size - 1), b / (size - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    c = c.map((v) => l + (v - l) * saturation);
    const sh = Math.max(0, 1 - l * 3), hi = Math.min(1, Math.max(0, (l - 0.35) / 0.65));
    const shadowTint = [-0.006, 0.004, 0.018], highTint = [0.045, 0.012, -0.04];
    c = c.map((v, k) => v + shadowTint[k] * sh + highTint[k] * hi);
    c = c.map((v) => { const x = Math.min(1, Math.max(0, v)); return x + 0.18 * x * (1 - x) * (2 * x - 1); });
    c = c.map((v) => 0.012 + v * 0.985); // lifted black like a print
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return new LookupTexture(data, size);
}

// Drowned-city grade: teal-green shadows and mid-tones, sodium-amber highlights (the lamps and lit windows pull warm),
// a firmer S-curve than the forest, blacks lifted toward teal like a night print.
function cityLUT(saturation: number, size = 32): LookupTexture {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), g / (size - 1), b / (size - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const warm = Math.max(0, c[0] - c[2]) / Math.max(1e-3, Math.max(c[0], c[1], c[2])); // how sodium-orange it is
    c = c.map((v) => l + (v - l) * saturation * (1 + 0.25 * warm));
    const sh = Math.max(0, 1 - l * 2.6), hi = Math.min(1, Math.max(0, (l - 0.3) / 0.7));
    const shadowTint = [-0.016, 0.01, 0.012], highTint = [0.05, 0.022, -0.04];
    c = c.map((v, k) => v + shadowTint[k] * sh * (1 - warm) + highTint[k] * hi * (0.4 + 0.6 * warm));
    c = c.map((v) => { const x = Math.min(1, Math.max(0, v)); return x + 0.24 * x * (1 - x) * (2 * x - 1); });
    c = [0.008 + c[0] * 0.988, 0.013 + c[1] * 0.984, 0.014 + c[2] * 0.982];
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return new LookupTexture(data, size);
}

// Crystal-caverns grade: deep violet shadows, cyan-white highlights, a cool mid-tone, a firm S-curve and blacks lifted
// toward indigo.
function cavernsLUT(saturation: number, size = 32): LookupTexture {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), g / (size - 1), b / (size - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const warm = Math.max(0, c[0] - c[2]) / Math.max(1e-3, Math.max(c[0], c[1], c[2])); // the figure's own warm light
    c = c.map((v) => l + (v - l) * saturation * 1.1);
    const sh = Math.max(0, 1 - l * 2.4), hi = Math.min(1, Math.max(0, (l - 0.3) / 0.7));
    const shadowTint = [0.012, -0.012, 0.03], highTint = [-0.035, 0.018, 0.04];
    c = c.map((v, k) => v + shadowTint[k] * sh + highTint[k] * hi * (1 - 0.7 * warm));
    c = c.map((v) => { const x = Math.min(1, Math.max(0, v)); return x + 0.26 * x * (1 - x) * (2 * x - 1); });
    c = [0.009 + c[0] * 0.986, 0.006 + c[1] * 0.988, 0.017 + c[2] * 0.978];
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return new LookupTexture(data, size);
}

// Storm-peaks grade: slate-blue shadows, near-neutral cold mid-tones, electric white highlights with a hint of blue,
// low saturation except the figure's warm light, a firm S-curve and blacks lifted toward slate.
function peaksLUT(saturation: number, size = 32): LookupTexture {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), g / (size - 1), b / (size - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const warm = Math.max(0, c[0] - c[2]) / Math.max(1e-3, Math.max(c[0], c[1], c[2]));
    c = c.map((v) => l + (v - l) * saturation * (0.7 + 0.5 * warm));
    const sh = Math.max(0, 1 - l * 2.5), hi = Math.min(1, Math.max(0, (l - 0.4) / 0.6));
    const shadowTint = [-0.01, 0.0, 0.02], highTint = [-0.012, 0.0, 0.03];
    c = c.map((v, k) => v + shadowTint[k] * sh + highTint[k] * hi * (1 - warm));
    c = c.map((v) => { const x = Math.min(1, Math.max(0, v)); return x + 0.28 * x * (1 - x) * (2 * x - 1); });
    c = [0.009 + c[0] * 0.985, 0.011 + c[1] * 0.984, 0.016 + c[2] * 0.98];
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return new LookupTexture(data, size);
}

// Core grade: true black shadows (no lift: the void), neutral cold-grey mids, highlights pushed to white-gold; colour
// kept only in the hot light (molten orange, the figure), a strong S-curve.
function coreLUT(saturation: number, size = 32): LookupTexture {
  const data = new Float32Array(size * size * size * 4);
  let i = 0;
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    let c = [r / (size - 1), g / (size - 1), b / (size - 1)];
    const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    const warm = Math.max(0, c[0] - c[2]) / Math.max(1e-3, Math.max(c[0], c[1], c[2]));
    const sh = Math.max(0, 1 - l * 3), hi = Math.min(1, Math.max(0, (l - 0.3) / 0.7));
    // Black and white-gold, orange the accent: colour is kept in the mids only; the brights bleach toward pale gold.
    c = c.map((v) => l + (v - l) * saturation * (0.45 + 0.75 * warm) * (1 - 0.6 * hi) * (1 - 0.5 * sh));
    const shadowTint = [0.0, 0.0, 0.004], highTint = [0.05, 0.025, -0.045];
    c = c.map((v, k) => v + shadowTint[k] * sh + highTint[k] * hi);
    c = c.map((v) => { const x = Math.min(1, Math.max(0, v)); return x + 0.32 * x * (1 - x) * (2 * x - 1); });
    c = c.map((v) => Math.max(0, v * 1.03 - 0.012)); // a deeper black floor
    data[i++] = c[0]; data[i++] = c[1]; data[i++] = c[2]; data[i++] = 1;
  }
  return new LookupTexture(data, size);
}

const RIPPLES = 4;
const RIPPLE_LIFE = 0.45;

// Shockwave refraction: up to four expanding rings in screen space bend the image behind them, with a short
// heat shimmer at each centre. The pass is disabled whenever no ring is alive, so it costs nothing at rest.
class RippleEffect extends Effect {
  readonly rings: THREE.Vector4[]; // xy centre (uv), z age (s), w strength; age >= life means free
  constructor() {
    const rings = Array.from({ length: RIPPLES }, () => new THREE.Vector4(0, 0, RIPPLE_LIFE, 0));
    super('RippleEffect', /* glsl */ `
      uniform vec4 uRings[${RIPPLES}];
      uniform float uAspect;
      uniform vec4 uLens; // Gravity Well: xy centre (uv), z radius (uv height), w strength
      uniform vec4 uGrav[3]; // the core's gravity anomalies, as uLens
      uniform vec2 uHaze; // the core's heat haze: x strength, y time
      vec2 lensOff(vec2 uv, vec4 L) {
        vec2 d = (uv - L.xy) * vec2(uAspect, 1.0);
        float dist = length(d) + 1e-5, R = L.z;
        return -d / dist * L.w * R * R / max(dist, R * 0.45) * exp(-dist * dist / (9.0 * R * R));
      }
      void mainUv(inout vec2 uv) {
        vec2 off = vec2(0.0);
        if (uHaze.x > 1e-4) { // heat haze: rising, wavering shimmer, strongest low in the frame where the molten light is
          float w = uHaze.x * (0.35 + 0.65 * (1.0 - smoothstep(0.0, 0.75, uv.y)));
          vec2 q = vec2(uv.x * uAspect * 38.0, uv.y * 26.0 - uHaze.y * 2.2);
          off += w * vec2(sin(q.y * 1.3 + sin(q.x * 0.7 + uHaze.y * 1.1) * 2.0), cos(q.x * 0.9 + q.y * 0.6 + uHaze.y * 1.7)) * 0.0018;
        }
        for (int i = 0; i < 3; i++) if (uGrav[i].w > 1e-4) off += lensOff(uv, uGrav[i]);
        if (uLens.w > 1e-4) { // gravitational lensing: the image bends in toward the well, an Einstein ring at the rim
          vec2 d = (uv - uLens.xy) * vec2(uAspect, 1.0);
          float dist = length(d) + 1e-5, R = uLens.z;
          off -= d / dist * uLens.w * R * R / max(dist, R * 0.45) * exp(-dist * dist / (9.0 * R * R));
        }
        for (int i = 0; i < ${RIPPLES}; i++) {
          vec4 r = uRings[i];
          float k = r.z / ${RIPPLE_LIFE.toFixed(3)};
          if (k >= 1.0) continue;
          vec2 d = (uv - r.xy) * vec2(uAspect, 1.0);
          float dist = length(d) + 1e-5;
          float radius = 0.015 + 0.34 * (1.0 - pow(1.0 - k, 2.2)) * r.w;
          float x = (dist - radius) / (0.035 + 0.03 * k);
          float ring = x * exp(-x * x);                 // pushes out ahead of the front, pulls in behind it
          float fade = (1.0 - k) * (1.0 - k);
          off += d / dist * ring * 0.035 * r.w * fade;
          // Heat shimmer at the centre, early only.
          float core = exp(-dist * dist * 900.0) * (1.0 - smoothstep(0.0, 0.5, k));
          off += core * 0.004 * r.w * vec2(sin(dist * 300.0 - r.z * 90.0), cos(dist * 260.0 + r.z * 70.0));
        }
        uv -= off / vec2(uAspect, 1.0);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) { outputColor = inputColor; }`, {
      blendFunction: BlendFunction.SET,
      uniforms: new Map<string, THREE.Uniform>([['uRings', new THREE.Uniform(rings)], ['uAspect', new THREE.Uniform(16 / 9)], ['uLens', new THREE.Uniform(new THREE.Vector4())], ['uGrav', new THREE.Uniform([new THREE.Vector4(), new THREE.Vector4(), new THREE.Vector4()])], ['uHaze', new THREE.Uniform(new THREE.Vector2())]]),
    });
    this.rings = rings;
  }
}

// Chromatic aberration on impacts only: red and blue sampled apart along the radius. First effect of the grade
// pass (so it reads the HDR input and tone mapping, LUT, vignette and grain follow); a uniform early-out at rest.
class ImpactCAEffect extends Effect {
  constructor() {
    super('ImpactCAEffect', /* glsl */ `
      uniform float uCA;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        if (uCA < 1e-5) { outputColor = inputColor; return; }
        vec2 d = (uv - 0.5) * uCA * (0.4 + 2.0 * dot(uv - 0.5, uv - 0.5));
        outputColor = vec4(texture(inputBuffer, uv + d).r, inputColor.g, texture(inputBuffer, uv - d).b, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      attributes: EffectAttribute.CONVOLUTION,
      uniforms: new Map<string, THREE.Uniform>([['uCA', new THREE.Uniform(0)]]),
    });
  }
}

// Camera motion blur (high tier): each pixel's world position reprojected into last frame's view, blurred along the
// difference over half a frame's shutter, 8 taps, capped. Depth from the composer; the pass is skipped while the
// camera holds still (most of a side-scroller's frames hold still vertically, few horizontally).
class MotionBlurEffect extends Effect {
  constructor() {
    super('MotionBlurEffect', /* glsl */ `
      uniform mat4 uInvVP, uPrevVP;
      void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
        vec4 w = uInvVP * vec4(vec3(uv, depth) * 2.0 - 1.0, 1.0);
        vec4 p = uPrevVP * vec4(w.xyz / w.w, 1.0);
        vec2 v = (uv - (p.xy / p.w * 0.5 + 0.5)) * 0.5;
        float l = length(v);
        if (l < 2e-4) { outputColor = inputColor; return; }
        v *= min(1.0, 0.025 / l);
        vec3 c = vec3(0.0);
        for (int i = 0; i < 8; i++) c += texture(inputBuffer, uv - v * (float(i) / 7.0 - 0.5)).rgb;
        outputColor = vec4(c / 8.0, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      attributes: EffectAttribute.CONVOLUTION | EffectAttribute.DEPTH,
      uniforms: new Map<string, THREE.Uniform>([['uInvVP', new THREE.Uniform(new THREE.Matrix4())], ['uPrevVP', new THREE.Uniform(new THREE.Matrix4())]]),
    });
  }
}

// Time Dilation: the world drained toward a cold cyan-grey while bright light keeps its colour (the figure, its
// glow, sparks), the frame's edges darkened, and at onset a thin ring of light sweeping out from the figure. After
// tone mapping and the grade, so it reads in display colour; a uniform early-out at rest.
class DilationEffect extends Effect {
  constructor() {
    super('DilationEffect', /* glsl */ `
      uniform vec4 uDil; // x strength 0..1, y ring progress 0..1, zw centre (uv)
      uniform float uAspect;
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        if (uDil.x < 1e-4) { outputColor = inputColor; return; }
        vec3 c = inputColor.rgb;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        vec2 d = (uv - uDil.zw) * vec2(uAspect, 1.0);
        float r = length(d);
        float keep = max(smoothstep(0.5, 0.9, max(c.r, max(c.g, c.b))), exp(-r * r * 60.0)); // bright light and the figure keep their colour
        vec3 cold = vec3(l) * vec3(0.8, 0.93, 1.08);
        c = mix(c, cold, uDil.x * 0.88 * (1.0 - keep));
        float e = length((uv - 0.5) * vec2(uAspect, 1.0));
        c *= 1.0 - uDil.x * 0.4 * smoothstep(0.45, 1.0, e);
        float k = uDil.y, front = 0.05 + 1.6 * (1.0 - pow(1.0 - k, 3.0));
        float x = (r - front) / (0.006 + 0.03 * k);
        c += vec3(0.55, 0.8, 1.15) * exp(-x * x) * (1.0 - k) * 0.5;
        outputColor = vec4(c, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      uniforms: new Map<string, THREE.Uniform>([['uDil', new THREE.Uniform(new THREE.Vector4())], ['uAspect', new THREE.Uniform(16 / 9)]]),
    });
  }
}

/** Impact post effects: ripples (refraction) and chromatic aberration, driven per frame. */
export class Impacts {
  private next = 0;
  private ca = 0;
  constructor(private readonly ripple: RippleEffect, readonly pass: EffectPass, private readonly caEffect: ImpactCAEffect) {}
  /** A ring at screen uv (0..1, y up) with strength ~0.5..1.5, plus an aberration kick. */
  hit(u: number, v: number, strength: number): void {
    const r = this.ripple.rings[this.next]; this.next = (this.next + 1) % RIPPLES;
    r.set(u, v, 0, strength);
    this.ca = Math.min(0.03, this.ca + 0.014 * strength);
  }
  /** Gravity Well lensing at screen uv (y up), radius in screen heights; strength 0 turns it off. */
  lens(u: number, v: number, r: number, strength: number): void { (this.ripple.uniforms.get('uLens')!.value as THREE.Vector4).set(u, v, r, strength); }
  /** The core's standing distortions: heat haze (strength, time) and up to three gravity anomalies (as lens()). */
  haze(strength: number, t: number): void { (this.ripple.uniforms.get('uHaze')!.value as THREE.Vector2).set(strength, t); }
  grav(i: number, u: number, v: number, r: number, strength: number): void { (this.ripple.uniforms.get('uGrav')!.value as THREE.Vector4[])[i].set(u, v, r, strength); }
  /** Ages rings and enables the pass only while one is alive (or a well bends the light, or the core's haze is on). */
  update(dt: number, aspect: number, forceOn = false): void {
    let alive = (this.ripple.uniforms.get('uLens')!.value as THREE.Vector4).w > 1e-4 || (this.ripple.uniforms.get('uHaze')!.value as THREE.Vector2).x > 1e-4;
    for (const r of this.ripple.rings) { r.z = Math.min(RIPPLE_LIFE, r.z + dt); alive ||= r.z < RIPPLE_LIFE; }
    this.ripple.uniforms.get('uAspect')!.value = aspect;
    this.pass.enabled = alive || forceOn;
    this.ca *= Math.exp(-dt * 9); if (this.ca < 1e-4) this.ca = 0;
    this.caEffect.uniforms.get('uCA')!.value = forceOn ? 1e-4 : this.ca;
  }
}

export interface PostChain {
  composer: EffectComposer;
  /** Auto exposure (adapted scene luminance). */
  eye: ExposurePass;
  lens: Effect;
  bloom: BloomEffect;
  grain: GrainEffect;
  impacts: Impacts;
  /** Live grade saturation: rebuilds the grade LUT (cheap, call only while easing). */
  setSaturation: (s: number) => void;
  /** Time Dilation treatment: strength 0..1, onset ring progress 0..1, figure at screen uv (y up). */
  dilation: (k: number, ring: number, u: number, v: number, aspect: number) => void;
  /** SSAO bakes its radius in pixels into a define: its buffer follows the window (call on window resize), not the
   * dynamic render scale, so a scale step does not recompile it. */
  pinSSAO: (width: number, height: number) => void;
  /** Call once per frame before rendering: feeds the motion blur this frame's and last frame's camera. */
  motion: (camera: THREE.Camera, force?: boolean) => void;
  /** Passes by name, for debug toggling (?off=ssao,dof,...). */
  passes: Record<'normal' | 'ssao' | 'vol' | 'dof' | 'particles' | 'motion' | 'bloom' | 'grade' | 'impact' | 'water' | 'fxaa', { enabled: boolean }>;
}

/** The post chain; a throw part way disposes each pass once (one the composer holds, by the composer). A throw part way disposes the composer it had made (and the passes added to it) before rethrowing. */
export function createPost(...a: Parameters<typeof buildPost>): PostChain {
  made = undefined;
  try { return buildPost(...a); } catch (e) { const m = made as EffectComposer | undefined; if (adding && !m?.passes.includes(adding)) adding.dispose(); m?.dispose(); made = undefined; adding = undefined; throw e; }
}
let made: EffectComposer | undefined, adding: Pass | undefined;
function buildPost(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
  volumetric: VolumetricPass, particles: Pass, focusDistance: number, exposure: number, lensDirt: number, saturation: number,
  biome: 'forest' | 'city' | 'caverns' | 'peaks' | 'core' = 'forest', quality: Quality = QUALITY.high, afterRender?: Pass,
): PostChain {
  // Anti-aliasing: FXAA on the graded frame (a fraction of 2x MSAA's cost on the half-float scene target, with the
  // same edges at 1080p); ?aa=msaa for the multisampled scene, ?aa=none.
  const AA = new URLSearchParams(location.search).get('aa') ?? 'fxaa';
  const gradeLUT = biome === 'city' ? cityLUT : biome === 'caverns' ? cavernsLUT : biome === 'peaks' ? peaksLUT : biome === 'core' ? coreLUT : ashForestLUT;
  const composer = made = new EffectComposer(renderer, { frameBufferType: hdrType(), multisampling: AA === 'msaa' ? Number(new URLSearchParams(location.search).get('msaa') ?? 2) : 0 });
  { const add = composer.addPass.bind(composer); composer.addPass = (p: Pass, i?: number) => {
    adding = p; add(p, i);
    const w = window as unknown as { __failPass?: number; __passDisposed?: number }; // checks only: a throw after the composer took the pass
    if (w.__failPass && !--w.__failPass) { const d = p.dispose.bind(p); w.__passDisposed = 0; p.dispose = () => { w.__passDisposed!++; d(); }; throw new Error('test: a pass failing after insertion'); }
    adding = undefined;
  }; } // a pass whose add throws is freed too
  composer.addPass(new RenderPass(scene, camera));
  if (afterRender) composer.addPass(afterRender); // the city's water, drawn over this frame's opaque copy

  // 1. SSAO
  const normalPass = new NormalPass(scene, camera);
  composer.addPass(normalPass);
  const ssao = new SSAOEffect(camera, normalPass.texture, {
    samples: 16, rings: 7, radius: 0.06, intensity: 2.2, bias: 0.02, fade: 0.02, luminanceInfluence: 0.4,
    worldDistanceThreshold: 80, worldDistanceFalloff: 20, worldProximityThreshold: 1.2, worldProximityFalloff: 0.6,
    resolutionScale: 0.5,
  });
  const ssaoPass = new EffectPass(camera, ssao);
  composer.addPass(ssaoPass);
  // SSAO's normal-depth target is 32-bit float in the dependency, whatever extension it checks: without float32
  // targets it would render incomplete, so it stays off (the volumetric shadowing carries the contact darkening).
  normalPass.enabled = ssaoPass.enabled = quality.ssao && runtime.caps.float32;

  // 2. Volumetric light composite
  composer.addPass(volumetric);

  // 3. Depth of field on the play plane
  // The caverns' mid-ground crystals sit 10-40 m back against dark rock: at the full bokeh they melted into flat cut-out
  // cards filled with the kernel's tap pattern. A smaller disc there keeps them soft but faceted.
  const dof = new DepthOfFieldEffect(camera, { focusDistance, focusRange: 5, bokehScale: biome === 'caverns' ? 1.8 : 3.5, resolutionScale: 0.5 });
  const dofPass = new EffectPass(camera, dof);
  composer.addPass(dofPass);
  dofPass.enabled = quality.dof;

  // GPU particles: after DoF (they defocus themselves) and fog (they fog themselves), before bloom.
  composer.addPass(particles);

  // 4. Camera motion blur (high tier).
  const mb = new MotionBlurEffect();
  const mbPass = new EffectPass(camera, mb);
  mbPass.enabled = false;
  composer.addPass(mbPass);
  const vp = new THREE.Matrix4(), prevVP = new THREE.Matrix4(), mbInv = mb.uniforms.get('uInvVP')!.value as THREE.Matrix4, mbPrev = mb.uniforms.get('uPrevVP')!.value as THREE.Matrix4;
  let mbFirst = true;
  const motion = (cam: THREE.Camera, force = false) => {
    cam.updateMatrixWorld(); // before the composer renders: this frame's view, not last frame's
    vp.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
    let moved = 0;
    for (let i = 0; i < 16; i++) moved = Math.max(moved, Math.abs(vp.elements[i] - prevVP.elements[i]));
    mbPass.enabled = quality.motionBlur && (force || (!mbFirst && moved > 1e-5)); // forced on the first frames: it compiles behind the load
    mbPrev.copy(prevVP); mbInv.copy(vp).invert();
    prevVP.copy(vp); mbFirst = false;
  };
  // 5. Heat distortion and shockwave refraction, only while an impact ring is alive.
  const ripple = new RippleEffect();
  const ripplePass = new EffectPass(camera, ripple);
  ripplePass.enabled = false;
  composer.addPass(ripplePass);
  // 6. Bloom with lens dirt (+ exposure)
  const bloom = new BloomEffect({ mipmapBlur: true, intensity: 0.9, radius: 0.8, luminanceThreshold: 0.0, luminanceSmoothing: 0.0, levels: 8 });
  bloom.blendMode.opacity.value = 0.06;
  bloom.luminancePass.enabled = false; // threshold 0 passes everything: the copy is wasted, the blur reads the input directly
  const eye = new ExposurePass();
  composer.addPass(eye);
  const lens = new LensEffect(bloom, exposure, lensDirt, eye.texture);
  const bloomPass = new EffectPass(camera, bloom, lens);
  composer.addPass(bloomPass);

  // 7-8. Tone mapping, grade, vignette, grain; chromatic aberration on impacts only (first, so it reads the HDR input).
  const grain = new GrainEffect(0.06);
  const ca = new ImpactCAEffect();
  const lut = new LUT3DEffect(gradeLUT(saturation), { tetrahedralInterpolation: true });
  const dil = new DilationEffect();
  const dilation = (k: number, ring: number, u: number, v: number, aspect: number) => { (dil.uniforms.get('uDil')!.value as THREE.Vector4).set(k, ring, u, v); dil.uniforms.get('uAspect')!.value = aspect; };
  const gradePass = new EffectPass(camera, ca,
    new ToneMappingEffect({ mode: ToneMappingMode.AGX }),
    lut,
    new VignetteEffect({ offset: 0.25, darkness: 0.62 }),
    dil,
    grain,
  );
  composer.addPass(gradePass);
  const fxaaPass = AA === 'fxaa' ? new EffectPass(camera, new FXAAEffect()) : { enabled: false }; // the last pass draws to the canvas
  if (fxaaPass instanceof EffectPass) composer.addPass(fxaaPass);
  // Saturation eases with Luminance. Swapping LUT textures would redefine the effect (a grade pass recompile) and
  // rebuilding one allocates: instead the grade is baked at load at 12 saturations and the live LUT's data is
  // interpolated in place between the two nearest, then re-uploaded.
  const SAT0 = 0.8, SAT1 = 1.35, NS = 12;
  const bakes = Array.from({ length: NS }, (_, i) => gradeLUT(SAT0 + (SAT1 - SAT0) * i / (NS - 1)).image.data as Float32Array);
  const live = lut.lut as LookupTexture, liveData = live.image.data as Float32Array;
  const setSaturation = (s: number) => {
    const k = Math.min(NS - 1, Math.max(0, (s - SAT0) / (SAT1 - SAT0) * (NS - 1))), i = Math.min(NS - 2, Math.floor(k)), f = k - i;
    const a = bakes[i], b = bakes[i + 1];
    for (let j = 0; j < liveData.length; j++) liveData[j] = a[j] + (b[j] - a[j]) * f;
    live.needsUpdate = true;
  };
  return { composer, eye, lens, bloom, grain, impacts: new Impacts(ripple, ripplePass, ca), setSaturation, dilation, motion, pinSSAO: (w, h) => { ssao.resolution.preferredWidth = Math.round(w / 2); ssao.resolution.preferredHeight = Math.round(h / 2); }, passes: { normal: normalPass, ssao: ssaoPass, vol: volumetric, dof: dofPass, particles, motion: mbPass, water: afterRender ?? { enabled: false }, fxaa: fxaaPass, impact: ripplePass, bloom: bloomPass, grade: gradePass } };
}
