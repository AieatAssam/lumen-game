import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';

export const RELIT_SLOTS = 8;

// Uniforms shared by every procedural material, so the world can change as the player relights it.
export const worldUniforms = {
  uSeedOffset: { value: new THREE.Vector3() },
  uTime: { value: 0 },
  uWetness: { value: 0.6 },
  uSoot: { value: 0.85 },
  uGlow: { value: 1.0 },
  uEmberColor: { value: new THREE.Color(1.0, 0.28, 0.04).multiplyScalar(6) },
  /** Relit landmarks near the camera: xyz the fire, w its strength 0..1 (0: unused). See render/relight.ts. */
  uRelit: { value: Array.from({ length: RELIT_SLOTS }, () => new THREE.Vector4()) },
};

export type SurfaceKind = 'bark' | 'ash' | 'rock' | 'char';

// Each surface writes height (for bump), albedo, roughness multiplier and emission from world position P and normal N.
const SURFACES: Record<SurfaceKind, string> = {
  ash: /* glsl */ `
    float big = fbm(P * 0.18, 3);
    float mid = fbm(P * 1.4, 3); // solid 3D noise: no seams on a heightfield, a third of triplanar's cost
    float fine = snoise(P * 11.0);
    float chunks = smoothstep(0.55, 0.75, snoise(P * 4.0 + 5.0));
    lH = big * 0.5 + mid * 0.35 + chunks * 0.08;
    float up = smoothstep(0.35, 0.9, N.y);
    float cover = smoothstep(0.1, 0.55, mid + big * 0.6) * up;
    vec3 charcoal = vec3(0.028, 0.024, 0.021);
    vec3 ashC = vec3(0.13, 0.116, 0.1) * (0.8 + 0.2 * fine);
    lAlbedo = mix(charcoal * (0.7 + 0.6 * mid), ashC, cover * (1.0 - chunks));
    float wet = uWetness * smoothstep(-0.1, -0.45, big) * (1.0 - cover);
    lAlbedo *= 1.0 - 0.55 * wet;
    lRough = mix(0.97, 0.22, wet);
    float e = smoothstep(0.9, 0.97, snoise(P * 1.7 + 13.0) * 0.5 + 0.5) * (1.0 - cover) * smoothstep(0.2, 0.6, fine * 0.5 + 0.5);
    lEmit = uEmberColor * e * uGlow * 0.35 * smoothstep(3.0, 0.5, vLWorld.z); // no ember bokeh in the lower foreground
  `,
  bark: /* glsl */ `
    float n = fbm(P * vec3(5.0, 0.7, 5.0), 4);
    float c = 1.0 - abs(snoise(P * vec3(3.2, 0.45, 3.2)));
    float c2 = 1.0 - abs(snoise(P * vec3(1.3, 4.0, 1.3) + 7.0));
    float cracks = max(pow(c, 10.0), pow(c2, 14.0) * smoothstep(0.0, 0.5, n + 0.3));
    lH = n * 0.45 - cracks * 0.7 + triFbm(P * 9.0, N, 2) * 0.08;
    vec3 charred = vec3(0.022, 0.019, 0.017);
    vec3 grey = vec3(0.1, 0.09, 0.08);
    lAlbedo = mix(grey * (0.6 + 0.4 * n), charred, clamp(uSoot + 0.35 * n + 0.15, 0.0, 1.0));
    lAlbedo *= 1.0 - 0.6 * cracks;
    lRough = 0.9 - 0.35 * smoothstep(0.2, 0.7, n);
    float low = smoothstep(2.2, -0.5, vLWorld.y);
    float patchy = smoothstep(0.4, 0.75, fbm(P * 0.35 + 3.0, 2));
    lEmit = uEmberColor * cracks * low * patchy * uGlow * (0.6 + 0.4 * snoise(P * 2.0));
  `,
  // Creature hide of ash and char: plates of soot-black with grey ash in the hollows, faint ember seams between
  // plates (uHeat), and a crumbling dissolve with hot edges (uDissolve). Sampled in rest space so it does not swim.
  char: /* glsl */ `
    float plates = fbm(P * 2.6, 3);
    float seam = pow(max(0.0, 1.0 - abs(snoise(P * vec3(5.0, 3.6, 5.0) + 3.0))), 60.0) * smoothstep(0.0, 0.6, snoise(P * 1.6 + 7.0)) * (0.4 + 0.6 * smoothstep(-0.3, 0.6, snoise(P * 9.0)));
    float fine = snoise(P * 14.0);
    lH = plates * 0.45 - seam * 0.7 + fine * 0.05;
    vec3 soot = vec3(0.018, 0.016, 0.015) * (0.8 + 0.4 * plates);
    vec3 ashC = vec3(0.11, 0.1, 0.09) * (0.8 + 0.2 * fine);
    lAlbedo = mix(soot, ashC, smoothstep(0.15, 0.6, -plates) * 0.7);
    lRough = 0.9 - 0.25 * smoothstep(0.2, 0.7, plates);
    float pulse = 0.65 + 0.35 * snoise(P * 1.5 + vec3(0.0, uTime * 0.6, 0.0));
    lEmit = uEmberColor * seam * uHeat * pulse;
    if (uDissolve > 0.0) {
      float dn = fbm(P * 4.0 + 11.0, 2) * 0.5 + 0.5 + (uDissolveY - P.y) * 0.8; // the top crumbles first
      if (dn < uDissolve) discard;
      lEmit += uEmberColor * 1.6 * smoothstep(uDissolve + 0.12, uDissolve, dn);
    }
  `,
  rock: /* glsl */ `
    float n = fbm(P * 0.55, 5);
    float d = triFbm(P * 3.2, N, 3);
    lH = n * 0.7 + d * 0.3;
    vec3 base = mix(vec3(0.045, 0.045, 0.05), vec3(0.13, 0.125, 0.12), smoothstep(-0.45, 0.6, n));
    float dust = smoothstep(0.55, 0.95, N.y) * smoothstep(-0.1, 0.4, d);
    base = mix(base, vec3(0.15, 0.145, 0.14), dust);
    float wet = uWetness * smoothstep(-0.15, 0.45, d + (1.0 - abs(N.y)) * 0.35) * (1.0 - dust);
    lAlbedo = base * (1.0 - 0.5 * wet);
    lRough = mix(0.85, 0.1, wet);
  `,
};

const HEADER = /* glsl */ `
${noiseGLSL}
uniform vec3 uSeedOffset;
uniform float uTime, uWetness, uSoot, uGlow, uBump;
uniform vec3 uEmberColor;
uniform vec4 uRelit[${RELIT_SLOTS}];
varying vec3 vLWorld;
varying vec3 vLNormal;
// Triplanar FBM: three axis-aligned slices of the 3D noise blended by the normal.
float triFbm(vec3 p, vec3 n, int oct) {
  vec3 w = pow(abs(n), vec3(4.0)); w /= (w.x + w.y + w.z);
  return w.x * fbm(vec3(p.yz, 17.3), oct) + w.y * fbm(vec3(p.zx, 41.7), oct) + w.z * fbm(vec3(p.xy, 73.1), oct);
}
// The strongest relit fire reaching p (0..1) and the vector to it.
float relitAt(vec3 p, out vec3 toL) {
  float k = 0.0; toL = vec3(0.0, 1.0, 0.0);
  for (int i = 0; i < ${RELIT_SLOTS}; i++) {
    vec4 r = uRelit[i];
    if (r.w <= 0.0) continue;
    vec3 d = r.xyz - p;
    float f = r.w * smoothstep(8.0, 1.5, length(d));
    if (f > k) { k = f; toL = d; }
  }
  return k;
}
`;

// After a relight the soot lifts, warm colour returns, moss and grass come back on surfaces that face up, and the
// fire lights its surroundings: a diffuse term from the fire point as emission (no real light per prop).
const RELIT = /* glsl */ `
  {
    vec3 toL; float rl = relitAt(vLWorld, toL);
    if (rl > 0.001) {
      vec3 lifted = lAlbedo * vec3(2.4, 1.9, 1.45) + vec3(0.035, 0.024, 0.014);
      float grow = smoothstep(0.5, 0.85, N.y) * smoothstep(-0.05, 0.35, fbm(P * 0.9 + 21.0, 2) + 0.25 * snoise(P * 6.0));
      vec3 green = vec3(0.05, 0.11, 0.025) * (0.75 + 0.5 * snoise(P * 9.0));
      lAlbedo = mix(lAlbedo, mix(lifted, green, grow * smoothstep(0.3, 0.9, rl)), rl);
      float dist = max(length(toL), 1.1); // the bowl itself is not lit white
      float face = 0.35 + 0.65 * max(0.0, dot(N, toL / max(dist, 1e-3)));
      lEmit += lAlbedo * vec3(1.0, 0.5, 0.2) * (7.0 * rl * face / (1.0 + dist * dist));
    }
  }
`;

/** Per-material uniforms for 'char' (creatures): seam heat, dissolve amount and the height it starts from, spine bend. */
export interface CharUniforms { uHeat: { value: number }; uDissolve: { value: number }; uDissolveY: { value: number }; uBend: { value: number } }

/**
 * objectSpace: noise follows the mesh (moving creatures) instead of the world. char: this material's creature uniforms;
 * uBend bends the mesh's local x axis into an arc (a spine) in the vertex shader.
 */
export function proceduralMaterial(kind: SurfaceKind, bump = 0.02, params: THREE.MeshStandardMaterialParameters = {}, objectSpace = false, char?: CharUniforms): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0, ...params });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, worldUniforms, { uBump: { value: bump } }, char ?? {});
    if (char) shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uBend;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed.y -= uBend * transformed.x * transformed.x;');
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vLWorld;\nvarying vec3 vLNormal;`)
      .replace('#include <project_vertex>', /* glsl */ `#include <project_vertex>
        vec4 lw = vec4(transformed, 1.0);
        vec3 ln = objectNormal;
        #ifdef USE_INSTANCING
          lw = instanceMatrix * lw;
          ln = mat3(instanceMatrix) * ln;
        #endif
        vLWorld = ${objectSpace ? 'lw.xyz' : '(modelMatrix * lw).xyz'};
        vLNormal = normalize(mat3(modelMatrix) * ln);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HEADER}${kind === 'char' ? 'uniform float uHeat, uDissolve, uDissolveY;' : ''}`)
      .replace('#include <map_fragment>', /* glsl */ `
        vec3 P = vLWorld + uSeedOffset; vec3 N = normalize(vLNormal);
        float lH = 0.0; vec3 lAlbedo = vec3(0.5); float lRough = 1.0; vec3 lEmit = vec3(0.0);
        ${SURFACES[kind]}
        ${kind === 'char' ? '' : RELIT}
        diffuseColor.rgb *= lAlbedo;`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughness * lRough;')
      .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
        {
          // Bump from the procedural height via screen derivatives (Mikkelsen surface gradient).
          vec3 sx = dFdx(-vViewPosition), sy = dFdy(-vViewPosition);
          float hx = dFdx(lH) * uBump, hy = dFdy(lH) * uBump;
          vec3 r1 = cross(sy, normal), r2 = cross(normal, sx);
          float det = dot(sx, r1) * faceDirection;
          vec3 grad = sign(det) * (hx * r1 + hy * r2);
          normal = normalize(abs(det) * normal - grad);
        }`)
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += lEmit;');
  };
  m.customProgramCacheKey = () => `lumen-${kind}-${objectSpace}-${!!char}`;
  return m;
}
