import * as THREE from 'three';
import {
  BloomEffect, BlendFunction, DepthOfFieldEffect, Effect, EffectComposer, EffectPass, LUT3DEffect,
  LookupTexture, NormalPass, Pass, RenderPass, SSAOEffect, ToneMappingEffect, ToneMappingMode, VignetteEffect,
} from 'postprocessing';
import { noiseGLSL } from '../shaders/noise.glsl';
import { VolumetricPass } from './volumetric';

// Lens: adds the bloom texture again weighted by procedural lens dirt (smudges, specks, a wipe
// streak), then applies exposure. Sits after bloom and before tone mapping.
class LensEffect extends Effect {
  constructor(bloom: BloomEffect, exposure: number, dirt: number) {
    super('LensEffect', /* glsl */ `
      ${noiseGLSL}
      uniform sampler2D tBloom;
      uniform float exposure, dirtAmount;
      float speck(vec2 uv, float scale, float seed) {
        vec2 g = uv * scale; vec2 c = floor(g);
        vec2 h = fract(sin(vec2(dot(c, vec2(127.1, 311.7)), dot(c, vec2(269.5, 183.3))) + seed) * 43758.5453);
        float r = mix(0.08, 0.35, h.y);
        float d = length(fract(g) - 0.25 - 0.5 * h);
        return step(0.72, h.x) * smoothstep(r, r * 0.4, d) * (0.4 + 0.6 * h.y);
      }
      void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
        vec2 a = vec2(uv.x * 1.777, uv.y);
        float smudge = smoothstep(-0.1, 0.8, fbm(vec3(a * 2.2, 3.0), 5));
        float wipe = smoothstep(0.35, 0.0, abs(a.y - 0.35 * a.x - 0.1 + 0.08 * snoise(vec3(a * 3.0, 9.0)))) * 0.6;
        float d = 0.25 + smudge + wipe + speck(a, 18.0, 1.0) * 2.0 + speck(a, 41.0, 5.0) * 1.2;
        vec3 bloom = texture(tBloom, uv).rgb;
        outputColor = vec4((inputColor.rgb + bloom * d * dirtAmount) * exposure, inputColor.a);
      }`, {
      blendFunction: BlendFunction.SET,
      uniforms: new Map<string, THREE.Uniform>([
        ['tBloom', new THREE.Uniform(bloom.texture)],
        ['exposure', new THREE.Uniform(exposure)],
        ['dirtAmount', new THREE.Uniform(dirt)],
      ]),
    });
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

export interface PostChain {
  composer: EffectComposer;
  bloom: BloomEffect;
  grain: GrainEffect;
  /** Passes by name, for debug toggling (?off=ssao,dof,...). */
  passes: Record<'normal' | 'ssao' | 'vol' | 'dof' | 'particles' | 'bloom' | 'grade', { enabled: boolean }>;
}

export function createPost(
  renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.PerspectiveCamera,
  volumetric: VolumetricPass, particles: Pass, focusDistance: number, exposure: number, lensDirt: number, saturation: number,
): PostChain {
  const composer = new EffectComposer(renderer, { frameBufferType: THREE.HalfFloatType, multisampling: Number(new URLSearchParams(location.search).get('msaa') ?? 2) });
  composer.addPass(new RenderPass(scene, camera));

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

  // 2. Volumetric light composite
  composer.addPass(volumetric);

  // 3. Depth of field on the play plane
  const dof = new DepthOfFieldEffect(camera, { focusDistance, focusRange: 5, bokehScale: 3.5, resolutionScale: 0.5 });
  const dofPass = new EffectPass(camera, dof);
  composer.addPass(dofPass);

  // GPU particles: after DoF (they defocus themselves) and fog (they fog themselves), before bloom.
  composer.addPass(particles);

  // 4-5. Motion blur, heat distortion: not wired, the frame is static (Milestone 3+).
  // 6. Bloom with lens dirt (+ exposure)
  const bloom = new BloomEffect({ mipmapBlur: true, intensity: 0.9, radius: 0.8, luminanceThreshold: 0.0, luminanceSmoothing: 0.0, levels: 8 });
  bloom.blendMode.opacity.value = 0.06;
  const bloomPass = new EffectPass(camera, bloom, new LensEffect(bloom, exposure, lensDirt));
  composer.addPass(bloomPass);

  // 7-8. Tone mapping, grade, vignette, grain. Chromatic aberration is impact-only: left out.
  const grain = new GrainEffect(0.06);
  const gradePass = new EffectPass(camera,
    new ToneMappingEffect({ mode: ToneMappingMode.AGX }),
    new LUT3DEffect(ashForestLUT(saturation), { tetrahedralInterpolation: true }),
    new VignetteEffect({ offset: 0.25, darkness: 0.62 }),
    grain,
  );
  composer.addPass(gradePass);
  return { composer, bloom, grain, passes: { normal: normalPass, ssao: ssaoPass, vol: volumetric, dof: dofPass, particles, bloom: bloomPass, grade: gradePass } };
}
