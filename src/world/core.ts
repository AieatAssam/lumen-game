// The core (biome 5): the inside of a dying star-machine at the world's heart. Black and white-gold.
//
// The play strip is a basalt causeway over a molten sea: the sea lies behind the shelf and in front of it under the
// lens, so the light comes up from below. Lava pours in falls from broken conduits overhead into the sea. Far out,
// black shores rise in terraces to colossal columns, and a broken ring stands round the dying star, which still burns
// white-gold through its spots. Gravity anomalies hang in the air: the light bends round them (post lensing) and
// debris turns in slow orbits. Heat haze shimmers over everything (post). Dead hearths on basalt plinths are the
// relightable landmarks.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, range, type Rng } from '../rng';
import { noiseGLSL } from '../shaders/noise.glsl';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { Player } from '../render/player';
import { spawnParams, type Emitter, type Particles } from '../render/particles';
import { wind } from '../render/wind';
import { farGround, LAVA_Y, makeGround, riverY } from './terrain';
import { LevelData, LEVEL_CHUNKS, LEVEL_X0, LEVEL_X1, LIFT_THICK } from './levelgen';
import { chunkBlocksGeometry } from './level';
import type { Dressing, LevelStream } from './stream';
import { CAMERA_DISTANCE, rockGeometry, type World } from './ashForest';

/** A gravity anomaly: centre, and the radius its debris orbits at. */
export interface Anomaly { x: number; y: number; z: number; r: number; tilt: number; spin: number }

export interface Core extends World {
  hemi: THREE.HemisphereLight;
  anomalies: Anomaly[];
  /** Debris orbiting the anomalies nearest the camera, and their accretion rings. */
  debris: THREE.InstancedMesh;
  rings: THREE.Mesh[];
  /** Molten materials whose brightness the level can drive. */
  lava: THREE.ShaderMaterial;
  /** The lifts: one instance each, placed every frame from the game's lift tops. */
  liftMesh: THREE.InstancedMesh;
  /** The dying star's material (uLum: it burns brighter as the world relights). */
  star: THREE.ShaderMaterial;
}

const LAVA_HEAD = /* glsl */ `
  ${noiseGLSL}
  // Molten rock: incandescent from deep red through orange to white-gold with heat (0..1.4).
  vec3 molten(float h) { return mix(mix(vec3(0.45, 0.025, 0.003), vec3(1.0, 0.22, 0.02), smoothstep(0.0, 0.6, h)), vec3(1.0, 0.62, 0.25), smoothstep(0.95, 1.45, h)); }
`;

/** The molten sea: crust plates drifting on incandescent rock, glowing seams, a slow churn. Unlit, writes depth. */
function lavaMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime, uSeedOffset: worldUniforms.uSeedOffset, uBright: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        #ifdef USE_INSTANCING
          w = modelMatrix * instanceMatrix * vec4(position, 1.0);
        #endif
        vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${LAVA_HEAD}
      uniform float uTime, uBright;
      uniform vec3 uSeedOffset;
      varying vec3 vW;
      void main() {
        vec3 p = vec3(vW.x * 0.09 - uTime * 0.04, vW.z * 0.14, uTime * 0.025) + uSeedOffset;
        float n = fbm(p, 4);
        float seam = pow(max(0.0, 1.0 - abs(snoise(p * 1.8 + vec3(0.0, 0.0, uTime * 0.03)))), 10.0);
        float crust = smoothstep(-0.05, 0.4, n);
        // In front of the strip (toward the lens) the river crusts over in big dark plates with bright cracks between
        // them: open molten lava there filled the frame's foot with one bloomed orange band.
        float front = smoothstep(1.5, 5.0, vW.z);
        crust = mix(crust, smoothstep(-0.32, -0.12, n), front);
        float heat = mix(0.8, 0.05, crust) + seam * 0.75 * crust + 0.12 * snoise(p * 6.0) + 0.6 * pow(max(0.0, snoise(p * 0.5 + 3.0)), 3.0) * (1.0 - crust);
        heat = max(heat, 0.0);
        float dist = length(vW - cameraPosition);
        // Atmospheric depth: near water glows; across the sea the light sinks into smoke, so the far band is dark haze
        // with only the hottest seams still burning through, not a flat orange wall.
        float near = exp(-max(0.0, -vW.z - 6.0) * 0.022); // by depth behind the strip: the lethal channels in it stay at full heat
        vec3 c = molten(heat) * heat * heat * 0.45 * uBright * (0.06 + 0.94 * near) * (1.0 + 1.5 * seam * (1.0 - near));
        c = mix(vec3(0.012, 0.005, 0.003) * uBright, c, 0.25 + 0.75 * near);
        gl_FragColor = vec4(c, 1.0);
      }`,
  });
}

/** A lava fall, instanced: a sheet 1 wide pouring from y 0 down to -1 (uv.y 1 at the lip), streaking down. */
function fallMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uTime: worldUniforms.uTime },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying float vSeed;
      void main() {
        vUv = uv; vSeed = 0.0;
        vec4 w = vec4(position, 1.0);
        #ifdef USE_INSTANCING
          w = instanceMatrix * w; vSeed = instanceMatrix[3].x * 0.013;
        #endif
        // The sheet necks in and wavers as it falls.
        w.x += sin(uv.y * 9.0 + vSeed * 40.0) * 0.6 * (1.0 - uv.y);
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      ${LAVA_HEAD}
      uniform float uTime;
      varying vec2 vUv; varying float vSeed;
      void main() {
        float x = vUv.x - 0.5;
        float width = 0.5 - 0.18 * (1.0 - vUv.y);
        float edge = (1.0 - smoothstep(width * 0.55, width, abs(x)));
        float s = fbm(vec3(vUv.x * 9.0, vUv.y * 5.0 + uTime * 1.6, vSeed), 4);
        float streak = smoothstep(-0.2, 0.5, s + 0.25 * snoise(vec3(vUv.x * 30.0, vUv.y * 2.0 + uTime * 3.0, vSeed)));
        // A round column, not a strip: hot down the middle, cooling to the limbs; dark crust rafts ride down it.
        float u = clamp(abs(x) / width, 0.0, 1.0), round = sqrt(max(0.0, 1.0 - u * u));
        float crust = smoothstep(0.15, 0.45, fbm(vec3(vUv.x * 4.0, vUv.y * 3.0 + uTime * 0.9, vSeed + 5.0), 3)) * smoothstep(0.2, 0.8, u + 0.3);
        float heat = (0.3 + 0.9 * streak * round) * (1.0 - 0.85 * crust);
        float a = edge * smoothstep(0.0, 0.04, vUv.y) * (0.55 + 0.45 * streak);
        gl_FragColor = vec4(molten(heat * 1.2) * heat * heat * 1.5 * a, 1.0);
      }`,
  });
}

/** The far sky: the void, a molten haze low on the horizon, faint plasma filaments high up. */
function skyMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: true,
    uniforms: { uTime: worldUniforms.uTime, uSeedOffset: worldUniforms.uSeedOffset },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() { vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition; gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform float uTime; uniform vec3 uSeedOffset;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y, az = atan(d.x, -d.z);
        vec3 col = vec3(0.0009, 0.0008, 0.0008);
        float n = fbm(vec3(az * 3.0, h * 8.0, uTime * 0.01) + uSeedOffset, 4);
        col += vec3(0.05, 0.014, 0.003) * exp(-max(h + 0.01, 0.0) * 22.0) * (0.55 + 0.45 * n); // the sea's glow on the haze
        float fil = pow(max(0.0, 1.0 - abs(snoise(vec3(az * 2.2, h * 5.0, uTime * 0.008) + uSeedOffset * 0.3))), 14.0);
        col += vec3(0.03, 0.022, 0.012) * fil * smoothstep(0.02, 0.25, h);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

/** The dying star: convection cells, great dark spots that drift, a hot limb, white-gold. Unlit, HDR. */
function starMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: worldUniforms.uTime, uLum: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vV = cameraPosition - w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform float uTime, uLum;
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec3 p = vN * 3.0;
        float cells = fbm(p * 5.0 + vec3(0.0, uTime * 0.02, 0.0), 4);
        float spots = smoothstep(0.3, 0.6, fbm(p * 0.45 + vec3(uTime * 0.006, 4.0, 0.0), 3));
        float mu = clamp(dot(vN, normalize(vV)), 0.0, 1.0); // toward the viewer: the limb darkens all round the disc
        float limb = pow(mu, 0.45);
        // White-gold at the centre through gold to a deep ember limb; the granulation and the spots read at every radius.
        vec3 c = mix(vec3(0.8, 0.14, 0.02), mix(vec3(1.0, 0.5, 0.12), vec3(1.0, 0.82, 0.5), limb * limb), limb) * (0.8 + 0.4 * cells);
        c *= mix(1.0, 0.1, spots) * (0.25 + 0.75 * limb);
        gl_FragColor = vec4(c * (0.2 + 0.6 * uLum), 1.0); // under the tone curve's shoulder: the limb and spots stay visible
      }`,
  });
}

/** An accretion ring round an anomaly: a thin band of hot dust, brighter on the inner edge, turning. */
function ringMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
    uniforms: { uTime: worldUniforms.uTime },
    vertexShader: /* glsl */ `varying vec2 vP; void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform float uTime; varying vec2 vP;
      void main() {
        float r = length(vP), a = atan(vP.y, vP.x);
        float band = smoothstep(0.55, 0.62, r) * (1.0 - smoothstep(0.7, 1.0, r));
        float dust = fbm(vec3(cos(a - uTime * 0.25) * 2.0, sin(a - uTime * 0.25) * 2.0, r * 6.0), 3) * 0.5 + 0.5;
        float hot = exp(-(r - 0.62) * 14.0);
        gl_FragColor = vec4(vec3(1.0, 0.72, 0.38) * band * dust * (0.1 + 0.9 * hot) * 0.35, 1.0);
      }`,
  });
}

/** A hearth: a basalt column with a cradle of three ribs holding a dead core at about 2.3 m. */
function hearth(rng: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const col = new THREE.CylinderGeometry(0.42, 0.55, 1.7, 6); col.translate(0, 0.85, 0); parts.push(col.toNonIndexed());
  const cap = new THREE.CylinderGeometry(0.6, 0.45, 0.18, 6); cap.translate(0, 1.75, 0); parts.push(cap.toNonIndexed());
  for (let i = 0; i < 3; i++) {
    const rib = new THREE.TorusGeometry(0.46, 0.035, 5, 12, Math.PI * 0.9);
    rib.rotateZ(-Math.PI * 0.45 - Math.PI / 2); rib.translate(0, 2.3, 0); rib.rotateY((i / 3) * Math.PI * 2 + rng() * 0.2);
    parts.push(rib.toNonIndexed());
  }
  const core = new THREE.IcosahedronGeometry(0.3, 2); core.translate(0, 2.3, 0); parts.push(core.toNonIndexed());
  for (const p of parts) for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k);
  return mergeGeometries(parts)!;
}

/** A broken conduit overhead: a huge pipe stub, end-on to the strip, that a fall pours from. */
function spout(): THREE.BufferGeometry {
  const pipe = new THREE.CylinderGeometry(3.2, 3.2, 26, 10, 1, true); pipe.rotateX(Math.PI / 2); pipe.translate(0, 0, -13);
  const lip = new THREE.TorusGeometry(3.2, 0.5, 6, 12); lip.translate(0, 0, 0);
  const g = mergeGeometries([pipe.toNonIndexed(), lip.toNonIndexed()].map((p) => { p.deleteAttribute('uv'); return p; }))!;
  g.translate(0, 3.2, 0);
  return g;
}

/** Basalt spire: a cluster of hexagonal columns, the tallest in the middle. Base at the origin, about 1 m across. */
function spire(rng: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 7; i++) {
    const a = rng() * 6.28, d = i ? range(rng, 0.25, 0.6) : 0, h = i ? range(rng, 1.5, 3.5) : 4.2;
    const c = new THREE.CylinderGeometry(0.22, 0.24, h, 6); c.translate(Math.cos(a) * d, h / 2, Math.sin(a) * d);
    c.deleteAttribute('uv'); parts.push(c.toNonIndexed());
  }
  return mergeGeometries(parts)!;
}

/** The colossal columns of the far band and the broken ring round the star, merged into one static mesh. */
function megastructures(seed: number): THREE.BufferGeometry {
  const rng = mulberry32(seed ^ 0xc0e);
  const parts: THREE.BufferGeometry[] = [];
  const mid = (LEVEL_X0 + LEVEL_X1) / 2;
  for (let i = 0; i < 12; i++) {
    const x = mid + range(rng, -2600, 2600), z = -range(rng, 1500, 3000), r = range(rng, 15, 40), h = range(rng, 400, 1100);
    if (Math.abs(x - (mid + 150)) < 500) continue; // keep the star clear
    const c = new THREE.CylinderGeometry(r * 0.85, r, h, 6, 8); c.translate(x, LAVA_Y - 30 + h / 2, z);
    parts.push(c.toNonIndexed());
    if (rng() < 0.5) { // a bridge or brace between this column and the dark
      const b = new THREE.BoxGeometry(range(rng, 200, 600), range(rng, 8, 20), range(rng, 10, 24)); b.rotateZ(range(rng, -0.3, 0.3)); b.translate(x, LAVA_Y + range(rng, 120, 500), z);
      parts.push(b.toNonIndexed());
    }
  }
  const ring = new THREE.TorusGeometry(380, 16, 10, 120, Math.PI * 1.55); ring.rotateZ(-0.6); ring.translate(mid + 150, 330, -3600); ring.scale(1, 1, 1);
  parts.push(ring.toNonIndexed());
  const ring2 = new THREE.TorusGeometry(290, 7, 8, 100, Math.PI * 0.9); ring2.rotateX(1.1); ring2.rotateZ(1.9); ring2.translate(mid + 150, 330, -3600);
  parts.push(ring2.toNonIndexed());
  for (const p of parts) for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k);
  const g = mergeGeometries(parts)!;
  g.computeVertexNormals();
  return g;
}

export const STAR_AT = (mid = (LEVEL_X0 + LEVEL_X1) / 2) => new THREE.Vector3(mid + 150, 330, -3600);
const DEBRIS = 26, NEAR_ANOM = 4;

export function buildCore(seed: number): Core {
  const rng = mulberry32(seed ^ 0xc04e);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  worldUniforms.uWetness.value = 0;
  worldUniforms.uRelitColor.value.set(1.0, 0.75, 0.42); // white-gold
  worldUniforms.uLavaY.value = LAVA_Y;
  wind.setBase(0.15, 1, 1.3, 0.5); // heat rising off the sea
  const scene = new THREE.Scene();
  const level = new LevelData(seed, 'core');
  const ground = makeGround(level);

  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1);

  const basalt = proceduralMaterial('basalt', 0.035);
  const basaltBlock = proceduralMaterial('basalt', 0.045);
  const basaltFar = proceduralMaterial('basalt', 0.0);
  const metal = proceduralMaterial('metal', 0.02);
  const lava = lavaMaterial();

  const sky = new THREE.Mesh(new THREE.SphereGeometry(4800, 48, 24), skyMaterial());
  sky.frustumCulled = false; sky.renderOrder = 1; // after the world: early depth rejects what it hides
  scene.add(sky);
  const star = new THREE.Mesh(new THREE.SphereGeometry(120, 48, 24), starMaterial());
  star.position.copy(STAR_AT()); star.rotation.y = 0.3;
  scene.add(star);
  // Its corona: a soft additive halo falling off past the limb, so the disc sits in its own light, not cut out of the sky.
  const corona = new THREE.Mesh(new THREE.PlaneGeometry(560, 560), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    vertexShader: /* glsl */ `varying vec2 vP; void main() { vP = position.xy / 280.0; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `varying vec2 vP; void main() { float r = length(vP) * 2.333; float k = exp(-max(r - 1.0, 0.0) * 4.0) * (1.0 - smoothstep(0.7, 1.0, length(vP))); gl_FragColor = vec4(vec3(1.0, 0.7, 0.4) * k * 0.22, 1.0); }`,
  }));
  // Held 130 m in front of the star's centre along the line to the eye, facing it: the halo stays centred on the disc.
  corona.onBeforeRender = (_r, _s, cam) => { corona.position.copy(cam.position).sub(star.position).setLength(130).add(star.position); corona.quaternion.copy(cam.quaternion); corona.updateMatrixWorld(); };
  corona.frustumCulled = false; corona.renderOrder = 2;
  scene.add(corona);

  // Far ground (the sea floor, black shores), the megastructures, the molten sea over all of it.
  scene.add(farGround(ground, basaltFar, LAVA_Y - 0.05)); // what lies wholly under the lava is never seen
  const mega = new THREE.Mesh(megastructures(seed), basaltFar);
  mega.frustumCulled = false;
  scene.add(mega);
  const mid = (LEVEL_X0 + LEVEL_X1) / 2;
  const seaG = new THREE.PlaneGeometry(LEVEL_X1 - LEVEL_X0 + 3000, 1800, 1, 1); seaG.rotateX(-Math.PI / 2);
  const sea = new THREE.Mesh(seaG, lava);
  sea.position.set(mid, LAVA_Y, 16 - 900); sea.frustumCulled = false;
  scene.add(sea);
  { // lava filling every channel and notch of the level, just under the rims: one merged mesh
    const pos: number[] = [], idx: number[] = [];
    for (let i = 0; i < LEVEL_CHUNKS; i++) for (const p of level.chunk(i).pits) if (p.water !== undefined) {
      const o = pos.length / 3;
      pos.push(p.x0 - 0.2, p.water, 2.6, p.x1 + 0.2, p.water, 2.6, p.x0 - 0.2, p.water, -2.2, p.x1 + 0.2, p.water, -2.2);
      idx.push(o, o + 1, o + 2, o + 1, o + 3, o + 2);
    }
    if (pos.length) {
      const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
      const m = new THREE.Mesh(g, lava); m.frustumCulled = false; scene.add(m);
    }
  }
  { // the molten river in front of the strip, following the ground
    const n = Math.ceil(LEVEL_X1 - LEVEL_X0 + 80), pos: number[] = [], idx: number[] = [];
    for (let i = 0; i <= n; i++) { const x = LEVEL_X0 - 40 + i, y = riverY(level, x); pos.push(x, y, 3.0, x, y, 22); if (i) idx.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx);
    const river = new THREE.Mesh(g, lava); river.frustumCulled = false;
    scene.add(river);
  }

  // Light: the sea lights everything from below and in front (the key light, warm, upward); a faint cold-gold fill
  // from the star above; the hemisphere's ground colour is the molten glow.
  const lightDir = new THREE.Vector3(0.25, -1.0, 0.7).normalize();
  const moon = new THREE.DirectionalLight(new THREE.Color(1.0, 0.45, 0.14), 1.6);
  moon.target.position.set(0, 0, -10);
  moon.position.copy(moon.target.position).addScaledVector(lightDir, 220);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 45, bottom: -45, near: 60, far: 420 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  scene.add(moon, moon.target);
  const hemi = new THREE.HemisphereLight(new THREE.Color(0.03, 0.026, 0.02), new THREE.Color(0.22, 0.06, 0.012), 0.5);
  scene.add(hemi);

  // Gravity anomalies: one every 40-70 m, hanging over the sea behind the strip.
  const anomalies: Anomaly[] = [];
  { const ar = mulberry32(seed ^ 0x6a4); for (let x = 12; x < LEVEL_X1; x += range(ar, 40, 70)) anomalies.push({ x, y: ground.height(x) + range(ar, 3.5, 6), z: -range(ar, 11, 24), r: range(ar, 1.8, 3.2), tilt: range(ar, -0.6, 0.6), spin: range(ar, 0.12, 0.3) * (ar() < 0.5 ? -1 : 1) }); }
  const chunk = rockGeometry(rng); chunk.scale(0.5, 0.5, 0.5);
  const debris = new THREE.InstancedMesh(chunk, basalt, DEBRIS * NEAR_ANOM);
  debris.frustumCulled = false; debris.castShadow = true;
  scene.add(debris);
  const ringG = new THREE.RingGeometry(0.5, 1.0, 64, 1);
  const rings = Array.from({ length: NEAR_ANOM }, () => { const m = new THREE.Mesh(ringG, ringMaterial()); m.frustumCulled = false; scene.add(m); return m; });

  // Streamed kinds.
  const rocks = Array.from({ length: 4 }, () => rockGeometry(rng));
  const spires = Array.from({ length: 3 }, () => spire(rng));
  const bands: Dressing['bands'] = [];
  const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) => bands.push({ key, geo, mat, cap, shadows });
  rocks.forEach((g, i) => band(`rock${i}`, g, basalt, 220, i < 2));
  spires.forEach((g, i) => { band(`spire${i}`, g, basalt, 60, true); band(`spireFar${i}`, g, basaltFar, 140, false); });
  band('hearth', hearth(mulberry32(seed + 43)), basalt, 16, true);
  { const g = new THREE.PlaneGeometry(0.07, 1, 1, 24); g.translate(0, -0.5, 0); band('fall', g, fallMaterial(), 24, false); }
  band('spout', spout(), metal, 24, true);

  const dressing: Dressing = {
    ground: basalt, blocks: basaltBlock, bands,
    *blockGeometry(boxes, groundY, chunkSeed) {
      return yield* chunkBlocksGeometry(boxes, groundY, chunkSeed, false, undefined, 'core');
    },
    *near(d, { rng, ground: g, put, blocked }) {
      // Basalt rubble on the strip's edges and in front, out of focus.
      for (let k = 0; k < 12; k++) {
        const z = k < 3 ? range(rng, 2.5, 5) : range(rng, -1.8, -7), x = range(rng, d.x0, d.x1);
        if (z < 2 && blocked(x, z, 0.6)) continue;
        const s = range(rng, 0.2, 0.8) * (k < 3 ? 1.4 : 1);
        put(`rock${k % rocks.length}`, { x, y: g.groundY(x, z) - s * 0.35, z, s, ry: rng() * 6.28, tilt: range(rng, -0.3, 0.3) });
      }
      yield;
      // Column clusters along the shelf's edge and standing in the sea just behind.
      for (let k = 0; k < 5; k++) {
        const z = -range(rng, 3.5, 14), x = range(rng, d.x0, d.x1);
        if (blocked(x, z, 1.2)) continue;
        put(`spire${k % spires.length}`, { x, y: g.groundY(x, z) - 0.4, z, s: range(rng, 0.6, 1.6), ry: rng() * 6.28, tilt: range(rng, -0.12, 0.12) });
      }
    },
    *mid(d, { rng, ground: g, put }) {
      // Spires out in the sea; now and then a broken conduit overhead pouring a fall.
      for (let k = 0; k < 2; k++) {
        const z = -range(rng, 40, 240), x = range(rng, d.x0, d.x1);
        put(`spireFar${k % spires.length}`, { x, y: Math.max(LAVA_Y - 2, g.groundY(x, z)) - 2, z, s: range(rng, 3, 8), ry: rng() * 6.28, tilt: range(rng, -0.08, 0.08) });
      }
      yield;
      if (rng() < 0.55) {
        const x = range(rng, d.x0, d.x1), z = -range(rng, 45, 160), top = LAVA_Y + range(rng, 45, 80), s = top - LAVA_Y;
        put('spout', { x, y: top - 3.2, z, s: 1, ry: 0 });
        put('fall', { x, y: top, z, s, ry: 0 });
      }
    },
  };

  const nLifts = Array.from({ length: LEVEL_CHUNKS }, (_, i) => level.chunk(i).lifts.length).reduce((a, b) => a + b, 0);
  const liftGeo = new THREE.BoxGeometry(1, LIFT_THICK, 1.8, 4, 1, 2); liftGeo.deleteAttribute('uv'); liftGeo.translate(0, -LIFT_THICK / 2, -0.2);
  const liftMesh = new THREE.InstancedMesh(liftGeo, basaltBlock, Math.max(1, nLifts));
  liftMesh.castShadow = liftMesh.receiveShadow = true; liftMesh.frustumCulled = false; liftMesh.count = nLifts;
  scene.add(liftMesh);

  const player = new Player(seed, ground);
  player.updateMatrices();
  scene.add(player.group);
  return { scene, camera, moon, player, ground, level, dressing, stone: basaltBlock, hemi, anomalies, debris, rings, lava, star: star.material, liftMesh };
}

/** Core particles: embers rising off the sea behind and in front of the strip, ash in the updraft, sparks off the
 * nearest falls' feet. Each frame it turns the debris of the nearest anomalies in their orbits and places the rings;
 * lens() reports the nearest anomalies for the post lensing. */
export function coreFx(fx: Particles, world: Core, stream: LevelStream, clock: () => number): { update(camX: number, camY: number): void; nearest: Anomaly[]; grav: 'light' | 'heavy' | null } {
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.6 : 0.3;
  const embersBack = fx.emitter('ember', spawnParams({ bx: 24, by: 0.4, z: -16, bz: 9, vy: 1.4, velSpread: 0.6, temperature: 1900, brightness: 22, life: 7, size: 0.012 }), 220 * amount);
  const embersFront = fx.emitter('ember', spawnParams({ bx: 9, by: 0.4, z: 9, bz: 4, vy: 1.8, velSpread: 0.6, temperature: 2100, brightness: 18, life: 6, size: 0.012 }), 40 * amount);
  const ash = fx.emitter('ash', spawnParams({ bx: 18, by: 5, z: -4, bz: 10, vy: 0.35, velSpread: 0.25, brightness: 1, life: 12, size: 0.008 }), (2400 * amount) / 12);
  const motes = fx.emitter('mote', spawnParams({ bx: 16, by: 4, z: -3, bz: 8, vy: 0.2, velSpread: 0.2, temperature: 3600, brightness: 6, life: 7, size: 0.006 }), 30 * amount);
  const emitters: [Emitter, number][] = [[ash, 2], [motes, 1.5]];
  // Gravity zones near the camera, telegraphed: in a light one motes drift up out of the ground; in a heavy one
  // cinders streak down.
  const rise = [0, 1].map(() => fx.emitter('mote', spawnParams({ by: 0.2, z: 0, bz: 2.2, vy: 1.1, velSpread: 0.25, temperature: 5200, brightness: 9, life: 3.5, size: 0.007 }), 0, 3));
  const fall = [0, 1].map(() => fx.emitter('spark', spawnParams({ by: 0.2, z: 0, bz: 2.2, vy: -7, velSpread: 0.3, temperature: 1500, brightness: 10, life: 0.7, size: 0.005 }), 0, 4));
  const out = { update: (camX: number, camY: number) => place(camX, camY), nearest: [] as Anomaly[], grav: null as 'light' | 'heavy' | null };
  const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), s = new THREE.Vector3(), tmp = new THREE.Vector3();
  const drng = mulberry32(7);
  const orbit = Array.from({ length: DEBRIS }, () => ({ r: range(drng, 0.75, 1.35), ph: drng() * 6.28, w: range(drng, 0.6, 1.4), inc: range(drng, -0.35, 0.35), size: range(drng, 0.18, 0.7) }));
  const place = (camX: number, camY: number) => {
    for (const [em, dy] of emitters) { em.p.x = camX; em.p.y = camY + dy; }
    embersBack.p.x = camX; embersBack.p.y = LAVA_Y + 0.3;
    let li = 0, hi = 0; out.grav = null;
    for (let i = LevelData.indexAt(camX - 20); i <= LevelData.indexAt(camX + 20); i++) for (const [a, b, k] of world.level.chunk(i).gravity) {
      if (b < camX - 20 || a > camX + 20) continue;
      const e = k < 1 ? rise[li++] : fall[hi++];
      if (!e) continue;
      const mx = (a + b) / 2, y = world.ground.height(mx);
      Object.assign(e.p, { x: mx, bx: (b - a) / 2, y: k < 1 ? y + 0.3 : y + 4.5 });
      e.rate = k < 1 ? 90 : 160; e.active = true;
      if (Math.abs(mx - camX) < (b - a) / 2 + 8) out.grav = k < 1 ? 'light' : 'heavy';
    }
    for (; li < rise.length; li++) rise[li].active = false;
    for (; hi < fall.length; hi++) fall[hi].active = false;
    embersFront.p.x = camX; embersFront.p.y = LAVA_Y + 0.3;
    // Nearest anomalies: debris in slow orbits (inclined, each piece tumbling), an accretion ring each.
    const t = clock();
    const list = world.anomalies.filter((a) => Math.abs(a.x - camX) < 70).sort((a, b) => Math.abs(a.x - camX) - Math.abs(b.x - camX)).slice(0, NEAR_ANOM);
    out.nearest = list;
    for (let k = 0; k < NEAR_ANOM; k++) {
      const a = list[k], ring = world.rings[k];
      ring.visible = !!a;
      if (a) { ring.position.set(a.x, a.y, a.z); ring.rotation.set(0.55, a.tilt * 0.5, a.tilt); ring.scale.setScalar(a.r * 0.9); }
      for (let i = 0; i < DEBRIS; i++) {
        const o = orbit[i];
        if (!a) { m.makeScale(0, 0, 0); world.debris.setMatrixAt(k * DEBRIS + i, m); continue; }
        const ang = o.ph + t * a.spin * o.w / o.r;
        v.set(Math.cos(ang) * a.r * o.r, Math.sin(ang) * a.r * o.r * 0.25, Math.sin(ang) * a.r * o.r);
        v.applyEuler(e.set(o.inc - 0.35, a.tilt, 0)).add(tmp.set(a.x, a.y, a.z));
        q.setFromEuler(e.set(t * 0.3 * o.w + i, t * 0.2 + i * 2.1, 0));
        m.compose(v, q, s.setScalar(o.size));
        world.debris.setMatrixAt(k * DEBRIS + i, m);
      }
    }
    world.debris.instanceMatrix.needsUpdate = true;
    wind.sample(camX, camY, 0, tmp);
    world.player.cloth.wind = tmp.x * 0.8;
  };
  place(world.camera.position.x, world.camera.position.y);
  for (const [em] of emitters) fx.burst(em.type, Math.round(em.rate * em.p.life), { ...em.p, randomAge: true });
  for (const em of [embersBack, embersFront]) fx.burst('ember', Math.round(em.rate * em.p.life), { ...em.p, randomAge: true });
  void stream;
  return out;
}
