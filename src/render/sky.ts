import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';

// Night sky over a burning forest: smoke-dimmed atmosphere, a distant fire glow on the horizon,
// sparse stars through the haze, a moon with limb darkening and maria, and a moonlit cloud deck.
export function createSky(moonDir: THREE.Vector3, seedOffset: { value: THREE.Vector3 }, time: { value: number }): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: true,
    uniforms: { uMoonDir: { value: moonDir }, uSeedOffset: seedOffset, uTime: time },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform vec3 uMoonDir, uSeedOffset;
      uniform float uTime;
      varying vec3 vDir;
      float hash3(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        vec3 zen = vec3(0.0025, 0.0035, 0.007);
        vec3 hor = vec3(0.012, 0.011, 0.012);
        vec3 col = mix(hor, zen, smoothstep(-0.02, 0.35, h));
        float az = atan(d.x, -d.z);
        float fire = exp(-max(h + 0.01, 0.0) * 22.0) * (0.35 + 0.65 * smoothstep(-0.3, 0.6, fbm(vec3(az * 2.5, 0.0, 1.0) + uSeedOffset, 3)));
        col += vec3(0.11, 0.032, 0.008) * fire;

        float cm = dot(d, uMoonDir);
        vec3 moonC = vec3(0.75, 0.82, 1.0);
        col += moonC * (0.03 * exp((cm - 1.0) * 400.0) + 0.008 * exp((cm - 1.0) * 40.0) + 0.0015 * exp((cm - 1.0) * 6.0));

        // Stars on a 3D cell grid, dimmed by haze near the horizon.
        vec3 sp = d * 220.0;
        vec3 cell = floor(sp);
        float s = hash3(cell + uSeedOffset);
        if (s > 0.985) {
          vec3 c = cell + 0.5 + (vec3(hash3(cell + 1.3), hash3(cell + 7.1), hash3(cell + 3.7)) - 0.5) * 0.7;
          float r = length(sp - c);
          float b = pow(hash3(cell + 9.2), 6.0) * 0.6 + 0.02;
          col += vec3(0.9, 0.95, 1.0) * b * exp(-r * r * 30.0) * smoothstep(0.03, 0.3, h);
        }

        // Moon disk.
        float mr = 0.016;
        float md = acos(clamp(cm, -1.0, 1.0));
        if (md < mr * 1.05) {
          vec3 up = normalize(cross(uMoonDir, vec3(0.0, 1.0, 0.0)));
          vec2 q = vec2(dot(d - uMoonDir, up), dot(d - uMoonDir, cross(up, uMoonDir))) / mr;
          float mu = sqrt(max(1.0 - dot(q, q), 0.0));
          float maria = 0.75 + 0.25 * fbm(vec3(q * 2.5, 4.0), 4);
          col += moonC * 9.0 * (0.4 + 0.6 * mu) * maria * (1.0 - smoothstep(0.97, 1.0, length(q)));
        }

        // Cloud deck: projected noise, silver-lit near the moon, fire-lit from below near the horizon.
        if (h > -0.05) {
          vec2 uv = d.xz / (h + 0.12) * 1.2 + uSeedOffset.xy + vec2(uTime * 0.004, 0.0);
          float c = fbm(vec3(uv * 0.8, 2.0), 6);
          float cov = smoothstep(-0.05, 0.45, c);
          float thick = smoothstep(0.0, 0.8, c);
          vec3 lit = moonC * (0.006 + 0.03 * exp((cm - 1.0) * 30.0) * (1.0 - thick)) + vec3(0.06, 0.018, 0.005) * fire * 0.8;
          col = mix(col, lit * (0.6 + 0.4 * (1.0 - thick)), cov * 0.92 * smoothstep(-0.05, 0.06, h));
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(4800, 64, 32), mat);
  sky.frustumCulled = false;
  sky.renderOrder = 1; // opaque, drawn after the world: early depth rejects the sky behind it (its fbm is the costliest shading in the frame)
  return sky;
}

// Drowned-city sky: a low, rain-heavy overcast lit from below by a sodium glow over the drowned districts on the
// horizon, a cold teal zenith, the moon only a smear behind the cloud, and curtains of rain darkening the distance.
export function createCitySky(moonDir: THREE.Vector3, seedOffset: { value: THREE.Vector3 }, time: { value: number }): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: true,
    uniforms: { uMoonDir: { value: moonDir }, uSeedOffset: seedOffset, uTime: time },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform vec3 uMoonDir, uSeedOffset;
      uniform float uTime;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float az = atan(d.x, -d.z);
        vec3 zen = vec3(0.0018, 0.0042, 0.0048);
        vec3 hor = vec3(0.011, 0.016, 0.016);
        vec3 col = mix(hor, zen, smoothstep(-0.02, 0.3, h));
        // Sodium glow of drowned districts, patchy along the horizon, reflected up by the cloud base.
        float districts = 0.3 + 0.7 * smoothstep(-0.2, 0.7, fbm(vec3(az * 3.0, 0.0, 4.0) + uSeedOffset, 3));
        float glow = exp(-max(h + 0.01, 0.0) * 16.0) * districts;
        col += vec3(0.075, 0.035, 0.009) * glow;
        float cm = dot(d, uMoonDir);
        col += vec3(0.5, 0.7, 0.75) * (0.0035 * exp((cm - 1.0) * 60.0) + 0.0012 * exp((cm - 1.0) * 8.0));
        // Overcast deck: dense, slow, its base lit by the city glow and the hidden moon.
        if (h > -0.05) {
          vec2 uv = d.xz / (h + 0.08) * 1.4 + uSeedOffset.xy + vec2(uTime * 0.006, uTime * 0.001);
          float c = fbm(vec3(uv * 0.6, 2.0), 6);
          float c2 = fbm(vec3(uv * 2.2, 5.0 + uTime * 0.01), 3);
          float cov = smoothstep(-0.45, 0.35, c + 0.25 * c2);
          float thin = 1.0 - smoothstep(-0.1, 0.6, c);
          vec3 base = vec3(0.004, 0.007, 0.0075) + vec3(0.05, 0.024, 0.006) * glow * 1.8 + vec3(0.35, 0.5, 0.55) * 0.02 * exp((cm - 1.0) * 14.0) * thin;
          col = mix(col, base * (0.7 + 0.5 * c2), cov * 0.95 * smoothstep(-0.05, 0.05, h));
        }
        // Rain curtains: soft vertical bands toward the horizon.
        float curtain = (1.0 - smoothstep(0.0, 0.25, h)) * (0.5 + 0.5 * fbm(vec3(az * 14.0, uTime * 0.05, 1.0), 2));
        col = mix(col, hor * 1.2 + vec3(0.02, 0.01, 0.003) * glow, curtain * 0.35);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(4800, 64, 32), mat);
  sky.frustumCulled = false;
  sky.renderOrder = 1; // opaque, drawn after the world: early depth rejects the sky behind it (its fbm is the costliest shading in the frame)
  return sky;
}
