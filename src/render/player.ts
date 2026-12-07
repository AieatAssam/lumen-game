import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';
import { mulberry32 } from '../rng';
import { worldUniforms } from './materials';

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

export class Player {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  /** Short-range light that the cloak does shadow: slits of light on the ground and cloth self-shadowing. */
  readonly leak: THREE.PointLight;
  private coreUniforms = {
    uHot: { value: new THREE.Color() },
    uEdge: { value: new THREE.Color() },
    uInvGroup: { value: new THREE.Matrix4() },
    uTime: worldUniforms.uTime,
      };
  private tmp = new THREE.Color();

  constructor(seed = 1) {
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
    const cloak = new THREE.Mesh(cloakGeometry(mulberry32(seed ^ 0xc10a)), cloakMat);
    cloak.castShadow = true;
    // The cloak lives on CLOAK_LAYER only. The main light's shadow camera excludes that layer, so the
    // world is still lit by the player; the moon and the leak light fall back to the camera's layers.
    cloak.layers.set(CLOAK_LAYER);
    cloak.receiveShadow = true;

    const coreMat = new THREE.ShaderMaterial({
      uniforms: this.coreUniforms,
      vertexShader: 'uniform mat4 uInvGroup;\n' + CORE_VERT,
      fragmentShader: noiseGLSL + CORE_FRAG,
      blending: THREE.AdditiveBlending, depthWrite: false, transparent: true,
    });
    const part = (g: THREE.BufferGeometry, x: number, y: number, z: number, rz = 0, sx = 1, sz = 1) => {
      const m = new THREE.Mesh(g, coreMat);
      m.position.set(x, y, z); m.rotation.z = rz; m.scale.set(sx, 1, sz);
      return m;
    };
    const arm = new THREE.CapsuleGeometry(0.05, 0.46, 6, 14);
    const leg = new THREE.CapsuleGeometry(0.065, 0.58, 6, 14);
    const body = [
      part(new THREE.CapsuleGeometry(0.15, 0.42, 10, 24), 0, 1.1, 0.02, 0, 1.1, 0.7),
      part(new THREE.CapsuleGeometry(0.05, 0.08, 4, 12), 0, 1.47, 0.03),
      part(new THREE.SphereGeometry(0.095, 32, 20), 0, 1.6, 0.05, 0, 0.9, 1.0),
      part(arm, -0.19, 1.03, 0.04, -0.1), part(arm, 0.19, 1.03, 0.04, 0.14),
      part(leg, -0.075, 0.43, 0.0, 0.03), part(leg, 0.08, 0.43, 0.03, -0.04),
    ];
    body.forEach((m) => { m.renderOrder = 2; });

    this.light = new THREE.PointLight(0xffffff, 1, 10, 2);
    this.light.position.set(0, 1.18, 0.02);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.camera.near = 0.05;
    this.light.shadow.bias = -0.001;
    this.light.shadow.radius = 4;

    this.light.shadow.camera.layers.set(0);
    this.light.shadow.camera.layers.enable(31);

    this.leak = new THREE.PointLight(0xffffff, 1, 4, 2);
    this.leak.position.copy(this.light.position);
    this.leak.castShadow = true;
    this.leak.shadow.mapSize.set(512, 512);
    this.leak.shadow.camera.near = 0.05;
    this.leak.shadow.bias = -0.002;

    this.group.add(cloak, ...body, this.light, this.leak);
    this.group.rotation.y = 0.35; // three-quarter turn towards the direction of travel
  }

  /** Call after moving the group. */
  updateMatrices(): void {
    this.group.updateMatrixWorld();
    this.coreUniforms.uInvGroup.value.copy(this.group.matrixWorld).invert();
  }

  setLuminance(l: number): void {
    const lum = THREE.MathUtils.clamp(l, 0, 1);
    // Ember red at a spark, through gold, to a warm white: never the cold white that greys the world.
    const temp = 1500 + 2900 * Math.pow(lum, 0.9);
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
