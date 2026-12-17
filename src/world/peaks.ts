// The storm peaks (biome 4): a path along exposed ridges above the clouds, in a gale. Slate and electric white.
//
// The play strip runs along a crest: in front of it the ground falls away under the lens, behind it a cliff drops
// into a valley filled with cloud. Crags stand on the cliff lip and in the valley; beyond, ridgelines recede in
// layers to the far band, under a storm deck with cells towering on the horizon. Lightning strikes all the time
// (render/storm.ts): each flash lights every band through the key light. The wind is visible: driven snow, spindrift
// off the lips, prayer-flag lines and the cloak straining, cables hanging from broken pylons. Snow lies on everything
// that faces up and settles out of the air. Beacons on cairns are the relightable landmarks; rope bridges span the
// chasms.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32, range, type Rng } from '../rng';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { Player } from '../render/player';
import { spawnParams, type Emitter, type Particles } from '../render/particles';
import { createPeaksSky, Lightning } from '../render/storm';
import { wind } from '../render/wind';
import { farGround, makeGround } from './terrain';
import { LevelData, LEVEL_X0, LEVEL_X1 } from './levelgen';
import { gustAt } from '../game/controller';
import { chunkBlocksGeometry } from './level';
import type { Dressing, LevelStream } from './stream';
import { CAMERA_DISTANCE, ridgeGeometry, rockGeometry, type World } from './ashForest';

export interface Peaks extends World {
  lightning: Lightning;
  /** The far ranges' silhouettes (unlit): a flash brightens them toward the sky's white. */
  ranges: { mat: THREE.MeshBasicMaterial; base: THREE.Color }[];
  /** Base key-light intensity and hemisphere, the flash adds to them. */
  hemi: THREE.HemisphereLight;
  /** Cloud sea layers' material uniforms. */
  clouds: THREE.ShaderMaterial;
}

/** A cairn: flat stones stacked, the top one small. Base at the origin. */
function cairn(rng: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  let y = 0;
  const n = 4 + Math.floor(rng() * 4);
  for (let i = 0; i < n; i++) {
    const r = 0.45 * (1 - i / (n + 1.5)) * range(rng, 0.8, 1.15), h = r * range(rng, 0.35, 0.55);
    const g = rockGeometry(rng); g.scale(r, h, r * range(rng, 0.8, 1.1));
    g.rotateY(rng() * 6.28); g.translate(range(rng, -0.05, 0.05), y + h * 0.6, range(rng, -0.05, 0.05));
    parts.push(g); y += h * 1.4;
  }
  const g = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return g;
}

/** A beacon: a cairn plinth with an iron fire basket on three legs, its bowl at about 2 m. */
function beacon(rng: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const plinth = cairn(rng); plinth.scale(1.7, 1.4, 1.7); parts.push(plinth.index ? plinth.toNonIndexed() : plinth);
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * 6.28, leg = new THREE.CylinderGeometry(0.03, 0.04, 1.1, 6);
    leg.rotateZ(0.18); leg.translate(0.18, 1.35, 0); leg.rotateY(a); parts.push(leg.toNonIndexed());
  }
  const cage = new THREE.CylinderGeometry(0.34, 0.2, 0.36, 8, 1, true); cage.translate(0, 1.98, 0); parts.push(cage.toNonIndexed());
  const rod = new THREE.CylinderGeometry(0.012, 0.02, 1.6, 5); rod.translate(0.32, 2.4, 0); parts.push(rod.toNonIndexed()); // the lightning rod
  for (const p of parts) { for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k); }
  return mergeGeometries(parts)!;
}

/** A lattice mast, snapped part way up: four legs tapering, cross bracing every bay, one leg bent at the break. */
function pylon(rng: Rng, h: number): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const w0 = h * 0.09, w1 = h * 0.025, broken = h * range(rng, 0.55, 0.85);
  const strut = (a: THREE.Vector3, b: THREE.Vector3, r: number) => {
    const d = new THREE.Vector3().subVectors(b, a), l = d.length();
    const c = new THREE.CylinderGeometry(r, r, l, 4, 1, true);
    c.translate(0, l / 2, 0);
    c.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize()));
    c.translate(a.x, a.y, a.z);
    parts.push(c.toNonIndexed());
  };
  const corner = (k: number, y: number) => { const w = w0 + (w1 - w0) * (y / h), a = (k / 4) * 6.28 + 0.785; return new THREE.Vector3(Math.cos(a) * w, y, Math.sin(a) * w); };
  const bay = h / 9;
  for (let k = 0; k < 4; k++) {
    const top = k === 0 ? broken + bay * 0.8 : broken - bay * range(rng, 0, 0.6);
    for (let y = 0; y < top; y += bay) strut(corner(k, y), corner(k, Math.min(top, y + bay)), 0.045);
    if (k === 0) strut(corner(0, top), corner(0, top).add(new THREE.Vector3(range(rng, 0.6, 1.4), -bay * 0.7, 0.3)), 0.04); // bent at the break
    for (let y = 0; y + bay < broken; y += bay) { strut(corner(k, y), corner((k + 1) % 4, y + bay), 0.022); strut(corner((k + 1) % 4, y), corner(k, y + bay), 0.022); }
  }
  for (const p of parts) for (const k of Object.keys(p.attributes)) if (k !== 'position' && k !== 'normal') p.deleteAttribute(k);
  const g = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  return g;
}

/** A cable hanging from the break of a mast h tall down to the ground beside it, drooping. */
function cable(h: number): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) { const t = i / 16; pts.push(new THREE.Vector3(t * h * 0.45, h * (1 - t) - h * 0.25 * Math.sin(t * Math.PI), t * 0.6)); }
  const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.018, 4, false);
  g.deleteAttribute('uv');
  return g;
}

/** A line of prayer flags, 6 m along +x, hung 1.3 m high between two poles: each flag carries uv.y (0 at the line,
 * 1 at the free edge) so the vertex shader can whip it in the wind, and a faded colour. */
function flagLine(rng: Rng): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const L = 6, sag = 0.35;
  const hues = [[0.55, 0.1, 0.07], [0.6, 0.45, 0.12], [0.1, 0.24, 0.55], [0.45, 0.45, 0.42], [0.14, 0.34, 0.16]];
  for (let x = 0.25; x < L - 0.2; x += 0.34) {
    const t = x / L, y = 1.3 - sag * 4 * t * (1 - t);
    const f = new THREE.PlaneGeometry(0.26, 0.34, 3, 4);
    f.translate(0, -0.17, 0);
    f.translate(x, y, 0);
    const col = hues[Math.floor(rng() * hues.length)], c = new Float32Array(f.attributes.position.count * 3);
    for (let i = 0; i < c.length; i += 3) c.set(col.map((v) => v * range(rng, 0.85, 1.0)), i);
    f.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const uv = f.attributes.uv as THREE.BufferAttribute;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.26, 1 - uv.getY(i));
    parts.push(f.toNonIndexed());
  }
  for (const px of [0, L]) {
    const pole = new THREE.CylinderGeometry(0.025, 0.035, 1.45, 5); pole.translate(px, 0.72, 0);
    const pc = pole.toNonIndexed(); pc.setAttribute('color', new THREE.BufferAttribute(new Float32Array(pc.attributes.position.count * 3).fill(0.08), 3));
    pc.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(pc.attributes.position.count * 2), 2));
    parts.push(pc);
  }
  return mergeGeometries(parts)!;
}

/** Faded cloth on a line, whipped by the gale: displacement grows toward the free edge, travels along the line. */
function flagMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = worldUniforms.uTime;
    sh.uniforms.uGale = galeUniform;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nuniform float uTime, uGale;')
      .replace('#include <begin_vertex>', /* glsl */ `#include <begin_vertex>
        {
          float free = uv.y;
          float ph = position.x * 2.3 + uTime * 11.0;
          #ifdef USE_INSTANCING
            ph += instanceMatrix[3].x * 0.7;
          #endif
          float g = uGale * (0.75 + 0.25 * sin(uTime * 1.7 + position.x * 0.4));
          transformed.x -= free * 0.2 * g; // the gale comes from +x
          transformed.y += free * (0.12 * g - 0.04) + free * 0.03 * sin(ph * 1.3) * g;
          transformed.z += free * 0.09 * sin(ph) * g + free * 0.04 * sin(ph * 2.1 + 1.0) * g;
        }`);
  };
  m.customProgramCacheKey = () => 'lumen-flags';
  return m;
}
const galeUniform = { value: 1 };
const ICE_SLOTS = 6;

/** Cloud sea: horizontal layers below the ridge, density from noise, lit by the key light from above and by the flash
 * from inside, fogged into the distance. Several layers make the volume. */
function cloudMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
    uniforms: { uTime: worldUniforms.uTime, uSeedOffset: worldUniforms.uSeedOffset, uFlash: { value: 0 }, uKey: { value: new THREE.Color() }, uLayer: { value: 0 } },
    vertexShader: /* glsl */ `
      varying vec3 vW;
      void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */ `
      uniform float uTime, uFlash;
      uniform vec3 uSeedOffset, uKey;
      varying vec3 vW;
      float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * vn(p); p = p * 2.03 + 17.0; a *= 0.5; } return s; }
      void main() {
        vec2 p = vW.xz * vec2(0.03, 0.06) + uSeedOffset.xy + vec2(uTime * 0.035, 0.0);
        float d = fbm(p) + 0.6 * fbm(p * 2.7 + vec2(uTime * 0.08, 3.0)) - 0.62;
        float a = smoothstep(0.02, 0.4, d);
        float dist = length(vW - cameraPosition);
        float fade = smoothstep(14.0, 40.0, dist) * exp(-dist * 0.0009);
        vec3 lit = uKey * (0.02 + 0.16 * smoothstep(0.05, 0.6, d)) + vec3(0.002, 0.0024, 0.0035);
        lit += vec3(0.75, 0.82, 1.0) * uFlash * 0.25 * (0.4 + d);
        vec3 hazeC = vec3(0.01, 0.0115, 0.015);
        float fogK = 1.0 - exp(-dist * 0.0016);
        gl_FragColor = vec4(mix(lit, hazeC, fogK), a * 0.75 * fade);
      }`,
  });
}

export function buildPeaks(seed: number): Peaks {
  const rng = mulberry32(seed ^ 0x9ea5);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  worldUniforms.uWetness.value = 0.25;
  worldUniforms.uRelitColor.value.set(1.0, 0.55, 0.25);
  wind.setBase(-1, -0.04, 6.5, 0.85); // off the peaks, against the way through
  const scene = new THREE.Scene();
  const level = new LevelData(seed, 'peaks');
  const ground = makeGround(level);

  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1);

  const slate = proceduralMaterial('slate', 0.035);
  const slateBlock = proceduralMaterial('slate', 0.045);
  const slateFar = proceduralMaterial('slate', 0.0);
  const metal = proceduralMaterial('metal', 0.02);
  const wood = proceduralMaterial('wood', 0.02);
  const flags = flagMaterial();

  scene.add(createPeaksSky({ value: worldUniforms.uSeedOffset.value }, worldUniforms.uTime));

  // Far ground: valley floor and the mountains beyond it; then ridgelines receding to the far band.
  scene.add(farGround(ground, slateFar));
  const mid = (LEVEL_X0 + LEVEL_X1) / 2;
  const ranges: Peaks['ranges'] = [];
  // Each range is a flat silhouette one step paler and bluer than the one before it (aerial perspective), so the
  // layers separate against the storm sky instead of merging into one black field.
  for (const [salt, z, halfW, peak, tone] of [[0x1a1a, -1500, 2000, 150, 0.035], [0x2b2b, -2400, 2800, 260, 0.06], [0x3c3c, -3900, 4000, 420, 0.095]] as const) {
    const sil = new THREE.MeshBasicMaterial({ color: new THREE.Color(tone * 0.8, tone * 0.9, tone * 1.25), fog: false });
    ranges.push({ mat: sil, base: sil.color.clone() });
    const m = new THREE.Mesh(ridgeGeometry(seed ^ salt, z, halfW, peak), sil);
    m.position.set(mid, -55, 0);
    m.frustumCulled = false;
    scene.add(m);
  }

  // Cloud sea in the valley: stacked layers.
  const clouds = cloudMaterial();
  for (const [y, z0, z1] of [[-2.5, -16, -260], [-4.5, -16, -600], [-8, -16, -1000], [-13, -16, -1500]] as const) {
    const g = new THREE.PlaneGeometry(LEVEL_X1 - LEVEL_X0 + 1200, z0 - z1, 1, 1);
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(g, clouds);
    m.position.set(mid, h0 + y, (z0 + z1) / 2);
    m.frustumCulled = false; m.renderOrder = 1;
    scene.add(m);
  }

  // Key light: high, behind and to the left, cold through the overcast; it is also what every flash drives.
  const lightDir = new THREE.Vector3(-0.45, 1.1, -0.55).normalize();
  const moon = new THREE.DirectionalLight(new THREE.Color(0.6, 0.7, 0.95), 0.5);
  moon.target.position.set(0, 0, -30);
  moon.position.copy(moon.target.position).addScaledVector(lightDir, 220);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 45, bottom: -45, near: 60, far: 420 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  scene.add(moon, moon.target);
  const hemi = new THREE.HemisphereLight(new THREE.Color(0.05, 0.06, 0.085), new THREE.Color(0.02, 0.022, 0.03), 0.32);
  scene.add(hemi);

  const lightning = new Lightning(seed, camera, (x, z) => ground.groundY(x, z));
  scene.add(lightning.mesh);

  // Streamed kinds.
  const rocks = Array.from({ length: 5 }, () => rockGeometry(rng));
  const crags = Array.from({ length: 3 }, () => { const g = rockGeometry(rng); g.scale(0.7, 2.4, 0.8); return g; });
  const cairns = Array.from({ length: 3 }, () => cairn(rng));
  const masts = [pylon(rng, 14), pylon(rng, 22)];
  const bands: Dressing['bands'] = [];
  const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) => bands.push({ key, geo, mat, cap, shadows });
  rocks.forEach((g, i) => band(`rock${i}`, g, slate, 260, i < 2));
  crags.forEach((g, i) => { band(`crag${i}`, g, slate, 60, true); band(`cragFar${i}`, g, slateFar, 120, false); });
  cairns.forEach((g, i) => band(`cairn${i}`, g, slate, 40, true));
  masts.forEach((g, i) => band(`mast${i}`, g, metal, 12, true));
  masts.forEach((_, i) => band(`cable${i}`, cable(i ? 22 * 0.6 : 14 * 0.6), metal, 12, false));
  band('flags', flagLine(rng), flags, 24, false);
  band('beacon', beacon(mulberry32(seed + 41)), slate, 16, true);
  { const p = new THREE.BoxGeometry(0.2, 0.05, 1.5); p.deleteAttribute('uv'); band('plank', p, wood, 400, true); }
  { const r = new THREE.CylinderGeometry(0.02, 0.02, 0.62, 5); r.rotateZ(Math.PI / 2); r.deleteAttribute('uv'); band('rope', r, wood, 600, false); }
  { const p = new THREE.CylinderGeometry(0.06, 0.08, 1.4, 6); p.translate(0, 0.55, 0); p.deleteAttribute('uv'); band('post', p, wood, 60, true); }
  // Icicles hanging from the ledge's lip: a few tapered cones, tips down, shaded as ice (dark body; the hero's light and
  // the storm catch the rims and tips), not lit from within.
  const ice = new THREE.MeshStandardMaterial({ color: new THREE.Color(0.2, 0.25, 0.32), roughness: 0.08, metalness: 0 });
  // A glancing rim: ice catches the storm light at its edges and tips, its body stays dark against the cliff.
  ice.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
      float iceRim = 1.0 - abs(dot(normal, normalize(vViewPosition)));
      totalEmissiveRadiance += vec3(0.35, 0.5, 0.75) * pow(iceRim, 2.0) * 2.0;`);
  };
  for (let v = 0; v < 2; v++) {
    const ir = mulberry32(seed + 77 + v), parts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 5; k++) {
      const len = 0.25 + ir() * (k % 2 === 0 ? 0.65 : 0.3), c = new THREE.ConeGeometry(0.04 + ir() * 0.05, len, 8, 3, true);
      c.rotateX(Math.PI); c.translate((ir() - 0.5) * 0.6, -len / 2, (ir() - 0.5) * 0.15); c.deleteAttribute('uv'); parts.push(c);
    }
    // One batch per chunk slot (the streamed window holds about five chunks): each culls by its own chunk's clusters.
    const geo = mergeGeometries(parts)!;
    for (let c = 0; c < ICE_SLOTS; c++) bands.push({ key: `icicle${v}_${c}`, geo, mat: ice, cap: 40, shadows: false, cull: true });
  }


  const dressing: Dressing = {
    ground: slate, blocks: slateBlock, bands,
    *blockGeometry(boxes, groundY, chunkSeed) {
      return yield* chunkBlocksGeometry(boxes.filter((x) => x.kind !== 'bridge'), groundY, chunkSeed, false, undefined, 'peaks');
    },
    *near(d, { rng, ground: g, put, blocked }) {
      // Rope bridges: planks across, posts at both ends, a hand rope each side sagging between them.
      for (const b of d.boxes) if (b.kind === 'bridge') {
        const xa = b.cx - b.hx, xb = b.cx + b.hx, top = b.cy + b.hy, L = xb - xa;
        for (let x = xa + 0.12; x < xb; x += 0.26) put('plank', { x, y: top - 0.03 - 0.04 * Math.sin(((x - xa) / L) * Math.PI), z: 0, s: 1, ry: range(rng, -0.06, 0.06), tilt: range(rng, -0.03, 0.03) });
        for (const z of [-0.72, 0.72]) {
          for (const x of [xa, xb]) put('post', { x, y: top - 0.25, z, s: 1, ry: 0, tilt: range(rng, -0.08, 0.08) });
          const n = Math.ceil(L / 0.58);
          for (let i = 0; i < n; i++) {
            const t0 = i / n, t1 = (i + 1) / n, sag = (t: number) => top + 1.05 - 0.45 * 4 * t * (1 - t);
            put('rope', { x: xa + (t0 + t1) / 2 * L, y: (sag(t0) + sag(t1)) / 2, z, s: L / n / 0.6, ry: 0, lie: Math.atan2(sag(t1) - sag(t0), (t1 - t0) * L) });
          }
        }
      }
      // Icicles under the lip where the ledge breaks toward the camera (not over a pit: the bridges span those).
      // Their own stream: drawing from rng here would move every rock, crag and flag line placed after them.
      const ir = mulberry32(seed * 31 + Math.floor(d.x0 * 8));
      for (let x = d.x0 + ir() * 4; x < d.x1; x += range(ir, 3, 7)) {
        if (ir() < 0.4 || d.pits.some((p) => x > p.x0 - 0.5 && x < p.x1 + 0.5)) continue;
        for (let z = 2.3; z < 9; z += 0.2) {
          if (g.groundY(x, z) - g.groundY(x, z + 0.4) > 0.3) {
            // Laid down the face from the lip at the face's own slope: the cliff is a heightfield and never overhangs, so a
            // cluster hung plumb either floats in front of it or sits inside the rock.
            const top = g.groundY(x, z), drop = top - g.groundY(x, z + 0.4);
            put(`icicle${Math.floor(ir() * 2)}_${d.index % ICE_SLOTS}`, { x, y: top - 0.1, z: z - 0.04, s: range(ir, 0.7, 1.3), ry: 0, pitch: -Math.atan2(0.4, drop) });
            break;
          }
        }
      }
      // Rocks under snow on the strip's edges and in front, out of focus.
      for (let k = 0; k < 14; k++) {
        const z = k < 4 ? range(rng, 2.5, 6) : range(rng, -1.8, -9), x = range(rng, d.x0, d.x1);
        if (z < 2 && blocked(x, z, 0.6)) continue;
        const s = range(rng, 0.2, 0.9) * (k < 4 ? 1.4 : 1);
        put(`rock${k % rocks.length}`, { x, y: g.groundY(x, z) - s * 0.35, z, s, ry: rng() * 6.28, tilt: range(rng, -0.3, 0.3) });
      }
      yield;
      // Crags along the cliff lip and on the slope behind.
      for (let k = 0; k < 6; k++) {
        const z = -range(rng, 4.5, 13), x = range(rng, d.x0, d.x1);
        if (blocked(x, z, 1.2)) continue;
        put(`crag${k % crags.length}`, { x, y: g.groundY(x, z) - 0.6, z, s: range(rng, 0.8, 2.4), ry: rng() * 6.28, tilt: range(rng, -0.15, 0.15) });
      }
      // A second rank of crags down the valley side, in the cloud: the stretch between the lip and the far ranges read empty.
      for (let k = 0; k < 3; k++) {
        const z = -range(rng, 22, 34), x = range(rng, d.x0, d.x1);
        put(`cragFar${k % crags.length}`, { x, y: g.groundY(x, -2) - range(rng, 4, 6), z, s: range(rng, 3.5, 6.5), ry: rng() * 6.28, tilt: range(rng, -0.12, 0.12) });
      }
      // Cairns, flag lines strung between rocks, a broken mast with its cable now and then.
      if (rng() < 0.7) { const x = range(rng, d.x0 + 2, d.x1 - 2), z = -range(rng, 2.2, 4); if (!blocked(x, z, 0.6)) put(`cairn${Math.floor(rng() * cairns.length)}`, { x, y: g.groundY(x, z) - 0.05, z, s: range(rng, 0.8, 1.4), ry: rng() * 6.28 }); }
      for (let k = 0; k < 2; k++) if (rng() < 0.6) {
        const x = range(rng, d.x0 + 1, d.x1 - 7), z = -range(rng, k ? 2.6 : 5.5, k ? 5 : 8); // behind the path: in front they read as a strip across the floor
        if (!blocked(x, z, 0.4) && !blocked(x + 6, z, 0.4)) put('flags', { x, y: Math.min(g.groundY(x, z), g.groundY(x + 6, z)) - 0.05, z, s: range(rng, 0.85, 1.1), ry: range(rng, -0.25, 0.25) });
      }
      yield;
      if (rng() < 0.45) {
        const x = range(rng, d.x0 + 3, d.x1 - 3), z = -range(rng, 6, 11), k = rng() < 0.5 ? 0 : 1;
        if (!blocked(x, z, 1.5)) {
          const y = g.groundY(x, z) - 0.3;
          put(`mast${k}`, { x, y, z, s: 1, ry: range(rng, -0.4, 0.4) });
          put(`cable${k}`, { x, y: y + 0.2, z: z + 0.3, s: 1, ry: range(rng, -0.5, 0.5) });
        }
      }
    },
    *mid(d, { rng, ground: g, put }) {
      // Crags and spires in the valley and on its far side, through the cloud; masts on the far ridges.
      for (let k = 0; k < 9; k++) {
        const z = -range(rng, 30, 260), x = range(rng, d.x0, d.x1);
        put(`cragFar${k % crags.length}`, { x, y: g.groundY(x, z) - 4, z, s: range(rng, 6, 20), ry: rng() * 6.28, tilt: range(rng, -0.1, 0.1) });
      }
      yield;
      if (rng() < 0.3) { const x = range(rng, d.x0, d.x1), z = -range(rng, 40, 120); put(`mast${rng() < 0.5 ? 0 : 1}`, { x, y: g.groundY(x, z) - 1, z, s: range(rng, 1.5, 2.5), ry: rng() * 6.28 }); }
    },
  };

  const player = new Player(seed, ground);
  player.updateMatrices();
  scene.add(player.group);
  return { scene, camera, moon, player, ground, level, dressing, stone: slateBlock, lightning, hemi, clouds, ranges };
}

/** Peak particles: driven snow (a camera-following volume, a few flakes in front of the lens), spindrift streaming
 * off the ridge's lips and the tops of blocks near the camera, cloud wisps tearing past below the path. Each frame
 * it also feeds the flash to the clouds and the key light, and the gale to the cloak and the flags. */
export function peaksFx(fx: Particles, world: Peaks, stream: LevelStream, clock: () => number): { update(camX: number, camY: number): void; gust: number } {
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.6 : 0.3;
  const snow = fx.emitter('snow', spawnParams({ bx: 18, by: 5, z: -5, bz: 12, vx: -6, velSpread: 0.8, brightness: 1, life: 9, size: 0.012 }), (5200 * amount) / 9);
  const snowFg = fx.emitter('snow', spawnParams({ bx: 8, by: 3, z: 12, bz: 6, vx: -6, velSpread: 0.8, brightness: 1, life: 6, size: 0.012 }), (260 * amount) / 6);
  const emitters: [Emitter, number][] = [[snow, 2.5], [snowFg, 0.8]];
  const drift = [0, 1, 2].map(() => fx.emitter('snow', spawnParams({ bx: 0.6, by: 0.1, bz: 1.2, vx: -7, vy: 1.4, velSpread: 1.2, brightness: 0.7, life: 1.6, size: 0.008 }), 90 * amount, 3));
  const wisps = fx.emitter('smoke', spawnParams({ bx: 30, by: 4, z: -22, bz: 10, vx: -4, velSpread: 0.4, brightness: 1, life: 12, size: 3.5 }), 4 * amount);
  // Gust zones: a sheet of snow streaming low across the zone while its warning shows, a full blizzard when it blows.
  // Updraughts: snow rising in a column, always, so the way up reads from afar.
  const draughts = [0, 1].map(() => fx.emitter('mote', spawnParams({ by: 0.3, z: 0, bz: 1.6, vy: 4.5, velSpread: 0.3, temperature: 9000, brightness: 9, life: 1.5, size: 0.009 }), 0, 4));
  const streams = [0, 1].map(() => fx.emitter('snow', spawnParams({ bx: 6, by: 1.4, z: 0, bz: 2.5, vx: -14, vy: 0.4, velSpread: 1.5, brightness: 0.9, life: 1.2, size: 0.01 }), 0, 4));
  const out = { update: (camX: number, camY: number) => place(camX, camY), gust: 0 };
  const key = world.moon.intensity, keyC = world.moon.color.clone(), hemiI = world.hemi.intensity, white = new THREE.Color(0.85, 0.9, 1);
  const tmp = new THREE.Vector3();
  const place = (camX: number, camY: number) => {
    for (const [e, dy] of emitters) { e.p.x = camX; e.p.y = camY + dy; }
    wisps.p.x = camX + 8; wisps.p.y = world.ground.height(camX) - 7;
    // Spindrift from the nearest lips upwind of the camera: block tops and pit rims.
    let n = 0;
    for (const b of world.ground.boxes) {
      if (n >= drift.length) break;
      if (Math.abs(b.cx - camX) > 14 || b.kind === 'bridge') continue;
      Object.assign(drift[n].p, { x: b.cx - b.hx * 0.6, y: b.cy + b.hy + 0.1, z: -0.2 }); drift[n++].active = true;
    }
    for (; n < drift.length; n++) {
      const x = camX - 10 + n * 9;
      Object.assign(drift[n].p, { x, y: world.ground.groundY(x, -6) + 0.3, z: -6 }); drift[n].active = true;
    }
    // Gusts near the camera: their streams, and the gale itself rising with the strongest.
    let gk = 0, si = 0;
    let di = 0;
    for (let i = LevelData.indexAt(camX - 20); i <= LevelData.indexAt(camX + 20); i++) for (const [a, b] of world.level.chunk(i).gravity) {
      const e = b > camX - 20 && a < camX + 20 ? draughts[di] : undefined; if (!e) continue;
      const x = (a + b) / 2, h = world.ground.height(a + 0.3); di++;
      Object.assign(e.p, { x, bx: (b - a) / 2, y: h - 0.3 }); e.rate = 170; e.active = true;
    }
    for (; di < draughts.length; di++) draughts[di].active = false;
    for (let i = LevelData.indexAt(camX - 24); i <= LevelData.indexAt(camX + 24); i++) for (const [a, b] of world.level.chunk(i).gusts) {
      if (b < camX - 24 || a > camX + 24) continue;
      const g = gustAt(clock(), a), k = g.warn ? 0.35 : g.k;
      gk = Math.max(gk, k);
      if (si < streams.length) { const e = streams[si++]; e.active = k > 0; e.rate = 260 * k; Object.assign(e.p, { x: (a + b) / 2 + 3, bx: (b - a) / 2 + 3, y: world.ground.height((a + b) / 2) + 1.2 }); }
    }
    for (; si < streams.length; si++) streams[si].active = false;
    out.gust = gk;
    wind.setBase(-1, -0.04, 6.5 + 9 * gk, 0.85 - 0.5 * gk);
    // Lightning: key light, sky, clouds; the gale on the cloak and flags.
    const f = world.lightning.flash;
    world.moon.intensity = key + f * 4;
    world.moon.color.copy(keyC).lerp(white, Math.min(1, f));
    world.hemi.intensity = hemiI + f * 0.5;
    for (const r of world.ranges) r.mat.color.copy(r.base).multiplyScalar(1 + f * 5); // each flash lights the far faces too
    world.clouds.uniforms.uFlash.value = f;
    (world.clouds.uniforms.uKey.value as THREE.Color).copy(world.moon.color).multiplyScalar(world.moon.intensity);
    wind.sample(camX, camY, 0, tmp);
    world.player.cloth.wind = tmp.x * 1.6;
    galeUniform.value = Math.min(2.2, Math.abs(tmp.x) / 6.5);
  };
  place(world.camera.position.x, world.camera.position.y);
  for (const [e] of emitters) fx.burst(e.type, Math.round(e.rate * e.p.life), { ...e.p, randomAge: true });
  fx.burst('smoke', Math.round(wisps.rate * wisps.p.life), { ...wisps.p, randomAge: true });
  void stream;
  return out;
}
