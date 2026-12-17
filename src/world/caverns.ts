import { disposeScene } from '../render/dispose';
// The crystal caverns (biome 3): a vast cave under the drowned city. Violet and cyan.
//
// Enclosed space: a vaulted ceiling runs over the play plane and back into the dark (streamed per chunk near the
// plane, one coarse static sheet behind), hung with stalactites, held up by columns, and broken by openings where
// cold light falls in shafts (the "moon" of the other biomes is that light, so the volumetric pass draws the shafts and
// the dust in them). Behind the play strip a crevasse falls away with crystals glowing at its foot; the far floor
// rises to the cavern's back wall where the vault comes down to meet it. Crystal clusters stand in every band:
// refracting, dispersing, glowing from within (drawn after the opaque frame by the WaterPass, which they share with
// the city's water); giant spires glow through the haze far back. Dormant crystals are the relightable landmarks:
// relit, they ring with light. The player's own light throws caustics on every surface near it (materials.ts).
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, range, type Rng, valueNoise2D } from '../rng';
import { materialFlags, proceduralMaterial, worldUniforms } from '../render/materials';
import { waterUniforms } from '../render/water';
import { Player } from '../render/player';
import { spawnParams, type Emitter, type Particles } from '../render/particles';
import { makeGround } from './terrain';
import { LevelData, LEVEL_CHUNKS, LEVEL_X0, LEVEL_X1, type ChunkData } from './levelgen';
import { chunkBlocksGeometry } from './level';
import type { Dressing, LevelStream } from './stream';
import { CAMERA_DISTANCE, rockGeometry, type World } from './ashForest';

/** Layer of geometry seen by the camera and the shaft light's shadow, but not the figure's cube shadows. */
const FAR_LAYER = 2;

export interface Caverns extends World {
  /** Crystals: drawn after the opaque frame (refraction), by the WaterPass. */
  crystals: THREE.Group;
  /** Light pool on the nearest relit crystals. */
  crystalLights: THREE.PointLight[];
  /** Vault underside height at (x, z). */
  vaultY: (x: number, z: number) => number;
}

/** Position and normal only, non-indexed with face normals: flat facets. */
function faceted(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n !== g) g.dispose();
  for (const k of Object.keys(n.attributes)) if (k !== 'position') n.deleteAttribute(k);
  n.computeVertexNormals();
  return n;
}
function smoothClean(g: THREE.BufferGeometry): THREE.BufferGeometry {
  for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
  return g.index ? g.toNonIndexed() : g;
}

/** One crystal: a six-sided prism with a pointed tip, facets slightly irregular, base at the origin along +y. */
function crystal(rng: Rng, r: number, len: number): THREE.BufferGeometry {
  const tip = r * range(rng, 1.4, 2.6);
  const body = new THREE.CylinderGeometry(r, r * range(rng, 1.0, 1.15), len, 6, 1, false);
  body.translate(0, len / 2, 0);
  const cone = new THREE.ConeGeometry(r, tip, 6, 1, true);
  cone.translate(0, len + tip / 2, 0);
  const g = mergeGeometries([body.toNonIndexed(), cone.toNonIndexed()].map((p) => { p.deleteAttribute('uv'); p.deleteAttribute('normal'); return p; }))!;
  // Irregular facets: move each distinct corner a little (same corner, same offset, so the solid stays closed).
  const p = g.attributes.position as THREE.BufferAttribute, off = new Map<string, number[]>();
  for (let i = 0; i < p.count; i++) {
    const k = `${p.getX(i).toFixed(3)},${p.getY(i).toFixed(3)},${p.getZ(i).toFixed(3)}`;
    let o = off.get(k);
    if (!o) off.set(k, o = [(rng() - 0.5) * r * 0.35, (rng() - 0.5) * r * 0.3, (rng() - 0.5) * r * 0.35]);
    p.setXYZ(i, p.getX(i) + o[0], p.getY(i) + o[1], p.getZ(i) + o[2]);
  }
  return g;
}

/** A cluster radiating from the origin: n crystals, the largest near the middle, leaning out. up: +1 grows up, -1 hangs. */
export function crystalCluster(rng: Rng, n: number, size: number, up = 1): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const q = new THREE.Quaternion(), e = new THREE.Euler();
  for (let i = 0; i < n; i++) {
    const big = i === 0 ? 1 : range(rng, 0.25, 0.8);
    const g = crystal(rng, size * 0.16 * big * range(rng, 0.8, 1.2), size * big * range(rng, 0.7, 1.3));
    const lean = i === 0 ? range(rng, 0, 0.25) : range(rng, 0.3, 1.15);
    e.set(lean * Math.cos(i * 2.4), rng() * 6.28, lean * Math.sin(i * 2.4)); q.setFromEuler(e);
    g.applyQuaternion(q);
    g.translate((rng() - 0.5) * size * 0.35, -size * 0.08, (rng() - 0.5) * size * 0.35);
    parts.push(g);
  }
  const g = mergeGeometries(parts)!;
  for (const p of parts) p.dispose();
  if (up < 0) g.rotateX(Math.PI);
  return faceted(g);
}

/** A stalactite (tip down from the origin) or, flipped, a stalagmite: a lumpy cone with drip rings. */
function dripstone(rng: Rng, len: number, r: number, down: boolean): THREE.BufferGeometry {
  const n = valueNoise2D(Math.floor(rng() * 1e9));
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14, ring = 1 + 0.12 * Math.sin(t * 40 + rng());
    pts.push(new THREE.Vector2(Math.max(0.004, r * Math.pow(1 - t, 1.35) * ring * (1 + 0.25 * n(t * 6, 1))), -t * len));
  }
  pts.reverse();
  const g = new THREE.LatheGeometry(pts, 9);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) { const y = p.getY(i), k = 1 + 0.3 * fbm2(n, Math.atan2(p.getZ(i), p.getX(i)) * 2, y * 1.5, 3); p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k); }
  g.computeVertexNormals();
  if (!down) g.rotateX(Math.PI);
  return smoothClean(g);
}

/** A column: a stalactite and a stalagmite grown together, floor (y 0) to vault (y h), waisted and fluted. */
function column(rng: Rng, h: number, r: number): THREE.BufferGeometry {
  const n = valueNoise2D(Math.floor(rng() * 1e9));
  const pts: THREE.Vector2[] = [];
  const waist = range(rng, 0.35, 0.65);
  for (let i = 0; i <= 24; i++) {
    const t = i / 24, d = Math.abs(t - waist) / Math.max(waist, 1 - waist);
    pts.push(new THREE.Vector2(r * (0.28 + 0.9 * Math.pow(d, 1.6)) * (1 + 0.15 * n(t * 9, 3)), t * h));
  }
  const g = new THREE.LatheGeometry(pts, 14);
  const p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const a = Math.atan2(p.getZ(i), p.getX(i)), y = p.getY(i);
    const k = 1 + 0.12 * Math.sin(a * 7 + y * 0.6) + 0.18 * fbm2(n, a * 1.5, y * 0.35, 3); // flutes and flowstone
    p.setX(i, p.getX(i) * k); p.setZ(i, p.getZ(i) * k);
  }
  g.computeVertexNormals();
  return smoothClean(g);
}

/** The highest point the figure can reach near each metre of the level, plus room above it, smoothed: the vault never
 * comes into reach. Box tops plus the jump apex and the body, with margin. */
function reachCeiling(level: LevelData): (x: number) => number {
  const n = Math.ceil(LEVEL_X1 - LEVEL_X0) + 1, top = new Float32Array(n).fill(-1e9);
  for (let i = 0; i < LEVEL_CHUNKS; i++) {
    const c = level.chunk(i);
    for (let x = c.x0; x <= c.x1; x += 0.5) { const k = Math.round(x - LEVEL_X0); if (k >= 0 && k < n) top[k] = Math.max(top[k], level.height(x)); }
    for (const b of c.boxes) {
      if (b.kind === 'end') continue;
      const t = b.cy + b.hy;
      for (let x = Math.floor(b.cx - b.hx); x <= Math.ceil(b.cx + b.hx); x++) { const k = Math.round(x - LEVEL_X0); if (k >= 0 && k < n) top[k] = Math.max(top[k], t); }
    }
  }
  const mx = new Float32Array(n), sm = new Float32Array(n);
  for (let k = 0; k < n; k++) { let m = -1e9; for (let j = Math.max(0, k - 7); j <= Math.min(n - 1, k + 7); j++) m = Math.max(m, top[j]); mx[k] = m; }
  for (let k = 0; k < n; k++) { let s = 0, c = 0; for (let j = Math.max(0, k - 4); j <= Math.min(n - 1, k + 4); j++) { s += mx[j]; c++; } sm[k] = s / c; }
  return (x: number) => {
    const f = Math.min(n - 1.001, Math.max(0, x - LEVEL_X0)), k = Math.floor(f);
    return sm[k] + (sm[k + 1] - sm[k]) * (f - k) + 5.6;
  };
}

export function buildCaverns(seed: number, renderer: THREE.WebGLRenderer): Caverns {
  const rng = mulberry32(seed ^ 0xca7e);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  worldUniforms.uWetness.value = 0.75;
  worldUniforms.uRelitColor.value.set(0.35, 0.8, 1.0);
  worldUniforms.uCausticColor.value.set(0.75, 0.85, 1.0);
  const dbg = new URLSearchParams(typeof location === 'undefined' ? '' : location.search).get('cv') ?? ''; // debug A/B: nocaustic, nofar, nocrystal
  materialFlags.caustics = !dbg.includes('nocaustic');
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0.0006, 0.0004, 0.0012);
  const level = new LevelData(seed, 'caverns');
  const ground = makeGround(level);
  const n2 = valueNoise2D(seed ^ 0x51a7);
  const ceil = reachCeiling(level);
  const vaultY = (x: number, z: number) => {
    const back = Math.max(0, -z - 3);
    let y = ceil(x) + fbm2(n2, x * 0.09, z * 0.09, 3) * 1.1 + 0.8 * Math.max(0, z - 2) * 0.25;
    y += Math.min(32, back * 0.17 + back * back * 0.0009) - THREE.MathUtils.smoothstep(back, 240, 420) * 42;
    return y;
  };
  // Openings in the vault where the light falls in: behind the play plane, now and then over it.
  const hole = (x: number, z: number) => {
    const v = fbm2(n2, x * 0.035 + 40, z * 0.05, 3);
    return z < -5 ? v > 0.36 : z < 1 ? v > 0.6 : false;
  };

  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1);
  camera.layers.enable(FAR_LAYER);

  const cave = proceduralMaterial('cave', 0.035);
  const caveBlock = proceduralMaterial('cave', 0.045);
  // Far rock: the cave material, but fading by depth into the cave's own dark blue-violet, never a flat pale fill.
  const farCave = proceduralMaterial('cave', 0.035, {}, false, undefined, { uFar: { value: 1 } });
  const crystalMat = proceduralMaterial('crystal', 0, { roughness: 0.05 }, false, undefined, { ...waterUniforms, uDormant: { value: 0 } });
  const dormantMat = proceduralMaterial('crystal', 0, { roughness: 0.05 }, false, undefined, { ...waterUniforms, uDormant: { value: 1 } });

  // Environment for speculars (crystal rims, wet rock): a dark cave with a few distant crystal glows.
  {
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(new THREE.SphereGeometry(100, 16, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.004, 0.003, 0.008), side: THREE.BackSide })));
    for (let i = 0; i < 9; i++) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(range(rng, 4, 9), 8, 6), new THREE.MeshBasicMaterial({ color: (i % 2 ? new THREE.Color(0.4, 0.15, 1) : new THREE.Color(0.1, 0.6, 1)).multiplyScalar(range(rng, 0.3, 1.2)) }));
      const a = rng() * 6.28, el = range(rng, -0.3, 0.9);
      m.position.set(Math.cos(a) * 80 * Math.cos(el), 80 * Math.sin(el), Math.sin(a) * 80 * Math.cos(el));
      env.add(m);
    }
    env.add(new THREE.Mesh(new THREE.SphereGeometry(14, 8, 6), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.6, 0.8, 1.0).multiplyScalar(2) })).translateY(90));
    const pmrem = new THREE.PMREMGenerator(renderer);
    const envRT = pmrem.fromScene(env, 0.04, 1, 1000);
    scene.environment = envRT.texture; scene.userData.envRT = envRT; // disposed with the scene (render/dispose)
    scene.environmentIntensity = 0.5;
    pmrem.dispose(); disposeScene(env);
  }

  // Lights: cold light falling through the openings (shadowed by the vault: shafts), a violet fill, the crystal pool.
  const lightDir = new THREE.Vector3(-0.22, 1, -0.3).normalize();
  const moon = new THREE.DirectionalLight(new THREE.Color(0.55, 0.78, 1.0), 0.9);
  moon.target.position.set(0, 0, -28);
  moon.position.copy(moon.target.position).addScaledVector(lightDir, 220);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 55, bottom: -55, near: 120, far: 330 });
  moon.shadow.camera.layers.enable(FAR_LAYER);
  moon.shadow.bias = -0.0005;
  moon.shadow.normalBias = 0.04;
  scene.add(moon, moon.target);
  scene.add(new THREE.HemisphereLight(new THREE.Color(0.03, 0.02, 0.07), new THREE.Color(0.01, 0.03, 0.045), 0.35));
  const crystalLights = [0, 1, 2].map((i) => { const l = new THREE.PointLight(i % 2 ? new THREE.Color(0.55, 0.3, 1) : new THREE.Color(0.25, 0.8, 1), 0, 14, 2); scene.add(l); return l; });

  // The vault far back, and the floor under it to the back wall: static, coarse, seen through the haze.
  const xa = LEVEL_X0 - 160, xb = LEVEL_X1 + 160;
  const sheet = (zs: number[], dx: number, y: (x: number, z: number) => number, down: boolean, skip?: (x: number, z: number) => boolean) => {
    const xs: number[] = []; for (let x = xa; x <= xb; x += dx) xs.push(x);
    const pos = new Float32Array(xs.length * zs.length * 3);
    let o = 0;
    for (const z of zs) for (const x of xs) { pos[o++] = x; pos[o++] = y(x, z); pos[o++] = z; }
    const idx: number[] = [];
    for (let r = 0; r < zs.length - 1; r++) for (let i = 0; i < xs.length - 1; i++) {
      if (skip?.((xs[i] + xs[i + 1]) / 2, (zs[r] + zs[r + 1]) / 2)) continue;
      const a = r * xs.length + i, b = a + 1, c = a + xs.length, d = c + 1;
      if (down) idx.push(a, c, b, b, c, d); else idx.push(a, b, c, b, d, c);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };
  const farZs: number[] = []; for (let z = -38; z > -430; z -= 3 + (-38 - z) * 0.06) farZs.push(z);
  farZs.push(-430);
  // Far rock is curved, not stepped planes: each height is warped by noise on its own position, so the masses bulge and
  // fold as they recede, and the material's far fade takes them into the dark.
  const warp = (x: number, z: number) => (fbm2(n2, x * 0.02 + 9, z * 0.03, 3) - 0.5) * (6 + Math.min(40, -z * 0.12));
  /** Whether the far vault sheet has a cell over (x, z) (its own 5 m cells, dropped by their centres like sheet()). */
  const farRoofed = (x: number, z: number): boolean => {
    const r = farZs.findIndex((v, k) => k < farZs.length - 1 && z <= v && z > farZs[k + 1]);
    if (r < 0) return false;
    const cx = xa + (Math.floor((x - xa) / 5) + 0.5) * 5;
    return !hole(cx, (farZs[r] + farZs[r + 1]) / 2);
  };
  /** The height of a sheet as triangulated (cells ox + i dx by rows zs, split on the b-c diagonal like sheet() and
   * vaultChunk()), not the continuous function: a root placed on it meets the drawn roof. */
  const triY = (x: number, z: number, ox: number, dx: number, zs: number[], f: (x: number, z: number) => number): number => {
    const r = Math.max(0, zs.findIndex((v, k) => k < zs.length - 1 && z <= v && z > zs[k + 1]));
    const i = Math.floor((x - ox) / dx), xi = ox + i * dx, u = (x - xi) / dx, v = (z - zs[r]) / (zs[r + 1] - zs[r]);
    const ya = f(xi, zs[r]), yb = f(xi + dx, zs[r]), yc = f(xi, zs[r + 1]), yd = f(xi + dx, zs[r + 1]);
    return u + v <= 1 ? ya + u * (yb - ya) + v * (yc - ya) : yd + (1 - u) * (yc - yd) + (1 - v) * (yb - yd);
  };
  const farRoofY = (x: number, z: number) => triY(x, z, xa, 5, farZs, (px, pz) => vaultY(px, pz) + warp(px, pz));
  const farVault = new THREE.Mesh(sheet(farZs, 5, (x, z) => vaultY(x, z) + warp(x, z), true, hole), farCave);
  const farFloor = new THREE.Mesh(sheet(farZs, 5, (x, z) => ground.groundY(x, z) + warp(x, z) * 0.4, false), farCave);
  for (const m of [farVault, farFloor]) { m.visible = !dbg.includes('nofar'); m.frustumCulled = false; m.receiveShadow = true; m.layers.set(FAR_LAYER); scene.add(m); }
  farVault.castShadow = true;

  // Giant crystal spires glowing far back and in the crevasse, static across the level.
  const giants = [crystalCluster(rng, 7, 10), crystalCluster(rng, 5, 14), crystalCluster(rng, 9, 6)];
  const crystals = new THREE.Group();
  if (dbg.includes('nocrystal')) crystals.scale.setScalar(0);
  scene.add(crystals);
  {
    const o = new THREE.Object3D();
    const meshes = giants.flatMap((g) => [new THREE.InstancedMesh(g, crystalMat, 60), new THREE.InstancedMesh(g, crystalMat, 60)]);
    const counts = meshes.map(() => 0);
    const put = (x: number, y: number, z: number, s: number, hang: boolean) => {
      const k = Math.floor(rng() * meshes.length), m = meshes[k];
      if (counts[k] >= 60) return;
      o.position.set(x, y, z); o.rotation.set(hang ? Math.PI + range(rng, -0.2, 0.2) : range(rng, -0.25, 0.25), rng() * 6.28, range(rng, -0.25, 0.25)); o.scale.setScalar(s); o.updateMatrix();
      m.setMatrixAt(counts[k]++, o.matrix);
    };
    for (let i = 0; i < 200; i++) {
      const z = -range(rng, 45, 400), x = range(rng, xa + 60, xb - 60), r = rng();
      if (r < 0.75) put(x, ground.groundY(x, z) - 1, z, range(rng, 0.5, 1.6), false);
      else put(x, farRoofY(x, z) + 1, z, range(rng, 0.4, 1.1), true); // the far vault as drawn
    }
    // In the crevasse: smaller, nearer, lighting its walls from below.
    for (let x = LEVEL_X0; x < LEVEL_X1; x += range(rng, 5, 11)) {
      const z = -(14.5 + fbm2(valueNoise2D(seed ^ 0x7a11), x * 0.02, 3.1, 2) * 3.5) + range(rng, -1.5, 1.5);
      put(x, ground.groundY(x, z) - 0.5, z, range(rng, 0.18, 0.4), false);
    }
    meshes.forEach((m, i) => { m.count = counts[i]; m.frustumCulled = false; m.layers.set(FAR_LAYER); crystals.add(m); });
  }

  // Streamed kinds.
  const clusters = [crystalCluster(rng, 5, 0.9), crystalCluster(rng, 9, 1.4), crystalCluster(rng, 13, 2.1), crystalCluster(rng, 4, 0.5)];
  const hanging = [crystalCluster(rng, 6, 1.0, -1), crystalCluster(rng, 9, 1.6, -1)];
  const dormant = crystalCluster(mulberry32(seed + 31), 11, 1.9);
  const stalactites = Array.from({ length: 4 }, (_, i) => dripstone(rng, range(rng, 1.4, 3.2) * (i === 3 ? 2 : 1), range(rng, 0.2, 0.42), true));
  const stalagmites = Array.from({ length: 3 }, () => dripstone(rng, range(rng, 0.8, 2.2), range(rng, 0.25, 0.5), false));
  const columns = [column(rng, 10, 1.2), column(rng, 14, 1.6), column(rng, 20, 2.2)];
  const rocks = Array.from({ length: 4 }, () => rockGeometry(rng));
  const bands: Dressing['bands'] = [];
  const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean, overlay = false) => bands.push({ key, geo, mat, cap, shadows, overlay });
  clusters.forEach((g, i) => band(`cluster${i}`, g, crystalMat, 120, false, true));
  hanging.forEach((g, i) => band(`hang${i}`, g, crystalMat, 80, false, true));
  band('crystal', dormant, dormantMat, 16, false, true);
  { // a bridge beam: crystals lying across the play plane (along z), top at y 0, with smaller ones hanging under
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) { const c = crystal(rng, range(rng, 0.13, 0.22), range(rng, 1.4, 2.4)); c.rotateX(Math.PI / 2 + range(rng, -0.12, 0.12)); c.translate((rng() - 0.5) * 0.3, -0.2 - rng() * 0.15, -1.2 + rng() * 0.4); parts.push(c); }
    for (let i = 0; i < 2; i++) { const c = crystal(rng, 0.08, range(rng, 0.4, 0.9)); c.rotateX(Math.PI); c.translate((rng() - 0.5) * 0.3, -0.35, (rng() - 0.5) * 1.2); parts.push(c); }
    band('beam', faceted(mergeGeometries(parts)!), crystalMat, 160, false, true);
  }
  stalactites.forEach((g, i) => band(`stalactite${i}`, g, cave, 320, false));
  stalagmites.forEach((g, i) => band(`stalagmite${i}`, g, cave, 160, false));
  columns.forEach((g, i) => { band(`column${i}`, g, cave, 24, true); band(`columnFar${i}`, g, cave, 90, false); });
  rocks.forEach((g, i) => band(`rock${i}`, g, cave, 240, false));
  const nC = clusters.length;

  // The vault over and behind the play strip, one sheet per chunk, merged into the chunk's block mesh.
  const VZ = [11, 8.5, 6.5, 5, 3.8, 2.6, 1.4, 0.3, -0.8, -2, -3.2, -4.6, -6.2, -8, -10, -12.5, -15.5, -19, -23, -27.5, -32.5, -38];
  /** Whether the vault mesh has a cell over (x, z): cells are dropped by their centre (vaultChunk), so a point is
   * roofed by its cell's centre, not by itself. Grids align across chunks (0.5 m cells from LEVEL_X0). */
  const roofed = (x: number, z: number): boolean => {
    const r = VZ.findIndex((v, k) => k < VZ.length - 1 && z <= v && z > VZ[k + 1]);
    if (r < 0) return false;
    const cx = LEVEL_X0 + (Math.floor((x - LEVEL_X0) / 0.5) + 0.5) * 0.5;
    return !hole(cx, (VZ[r] + VZ[r + 1]) / 2);
  };
  /** The near vault as drawn (vaultChunk's 0.5 m cells, from x multiples of 0.5). */
  const roofY = (x: number, z: number) => triY(x, z, 0, 0.5, VZ, vaultY);
  const vaultChunk = (x0: number, x1: number): THREE.BufferGeometry => {
    const dx = 0.5, nx = Math.round((x1 - x0) / dx) + 1, e = 0.05;
    const pos = new Float32Array(nx * VZ.length * 3), nrm = new Float32Array(nx * VZ.length * 3);
    let o = 0;
    for (const z of VZ) for (let i = 0; i < nx; i++) {
      const x = x0 + i * dx, y = vaultY(x, z);
      const gx = (vaultY(x + e, z) - vaultY(x - e, z)) / (2 * e), gz = (vaultY(x, z + e) - vaultY(x, z - e)) / (2 * e), l = Math.hypot(gx, 1, gz);
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z;
      nrm[o] = gx / l; nrm[o + 1] = -1 / l; nrm[o + 2] = gz / l; // facing down
      o += 3;
    }
    const idx: number[] = [];
    for (let r = 0; r < VZ.length - 1; r++) for (let i = 0; i < nx - 1; i++) {
      if (hole(x0 + (i + 0.5) * dx, (VZ[r] + VZ[r + 1]) / 2)) continue;
      const a = r * nx + i, b = a + 1, c = a + nx, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setIndex(idx);
    return g.toNonIndexed();
  };

  const dressing: Dressing = {
    ground: cave, blocks: caveBlock, bands, overlay: crystals,
    *blockGeometry(boxes, groundY, chunkSeed, d: ChunkData) {
      const b = yield* chunkBlocksGeometry(boxes.filter((x) => x.kind !== 'bridge'), groundY, chunkSeed, false, undefined, 'caverns');
      yield;
      const v = vaultChunk(d.x0, d.x1);
      if (!b) return v;
      const g = mergeGeometries([b.index ? b.toNonIndexed() : b, v])!;
      b.dispose(); v.dispose();
      return g;
    },
    *near(d, { rng, ground: g, put, blocked }) {
      // Crystal bridges: long crystals laid side by side along each bridge, their tops flush with its top.
      for (const b of d.boxes) if (b.kind === 'bridge') for (let x = b.cx - b.hx + 0.3; x < b.cx + b.hx; x += 0.55)
        put('beam', { x, y: b.cy + b.hy - 0.02, z: range(rng, -0.2, 0.2), s: range(rng, 0.85, 1.1), ry: range(rng, -0.15, 0.15) });
      // Stalactites hanging from the vault over the strip and behind it; a few in front of the lens, out of focus.
      for (let k = 0; k < 34; k++) {
        const z = k < 5 ? range(rng, 3, 9) : range(rng, 2.5, -38), x = range(rng, d.x0, d.x1);
        if (!roofed(x, z)) continue; // the vault's own cell above it, not the point
        put(`stalactite${Math.floor(rng() * stalactites.length)}`, { x, y: roofY(x, z) + 0.15, z, s: range(rng, 0.5, 1.4) * (z < -10 ? 1.6 : 1), ry: rng() * 6.28 });
      }
      // Depth in the vault: stalactites grow in clusters (a big one ringed by small ones), in layers from just behind
      // the strip to deep in the dark, so the ceiling reads as hanging stone at many distances, not one slab. Their own
      // stream: the shared one keeps the layout after it.
      const vr = mulberry32(d.index * 7919 + 13);
      for (let k = 0; k < 9; k++) {
        const z = -1.5 - k * 3.6 - vr() * 2.5, cx = range(vr, d.x0, d.x1);
        if (!roofed(cx, z)) continue;
        const big = range(vr, 0.9, 1.8) * (1 + -z * 0.03);
        for (let j = 0, n = 3 + Math.floor(vr() * 4); j < n; j++) {
          const x = cx + (j ? range(vr, -1.4, 1.4) * big : 0), zz = z + (j ? range(vr, -1, 1) : 0);
          if (!roofed(x, zz)) continue; // over an opening in the vault (by the mesh's own cells): nothing to hang from
          put(`stalactite${Math.floor(vr() * stalactites.length)}`, { x, y: roofY(x, zz) + 0.2, z: zz, s: (j ? range(vr, 0.25, 0.6) : 1) * big, ry: vr() * 6.28 });
        }
      }
      yield;
      // Crystal clusters on the floor behind the plane, and a few in front of it at the frame's foot.
      for (let k = 0; k < 9; k++) {
        const z = k < 2 ? range(rng, 3, 6.5) : range(rng, -1.8, -9), x = range(rng, d.x0, d.x1);
        if (z < 0 && blocked(x, z, 0.8)) continue;
        put(`cluster${Math.floor(rng() * nC)}`, { x, y: g.groundY(x, z) - 0.12, z, s: range(rng, 0.6, 1.3) * (k < 2 ? 0.7 : 1), ry: rng() * 6.28, tilt: range(rng, -0.25, 0.25) });
      }
      for (let k = 0; k < 4; k++) { // hanging from the vault
        const z = range(rng, -1, -16), x = range(rng, d.x0, d.x1);
        if (!roofed(x, z)) continue;
        put(`hang${Math.floor(rng() * hanging.length)}`, { x, y: roofY(x, z) + 0.2, z, s: range(rng, 0.7, 1.5), ry: rng() * 6.28 });
      }
      // Stalagmites and rocks on the floor.
      for (let k = 0; k < 16; k++) {
        const z = range(rng, 4, -22), x = range(rng, d.x0, d.x1);
        if ((z > -1.6 && z < 2) || blocked(x, z, 0.6)) continue;
        if (rng() < 0.5) put(`stalagmite${Math.floor(rng() * stalagmites.length)}`, { x, y: g.groundY(x, z) - 0.1, z, s: range(rng, 0.5, 1.4), ry: rng() * 6.28 });
        else { const s = range(rng, 0.15, 0.7); put(`rock${k % rocks.length}`, { x, y: g.groundY(x, z) - s * 0.3, z, s, ry: rng() * 6.28, tilt: range(rng, -0.3, 0.3) }); }
      }
      yield;
      // A column now and then, near the plane (it casts shadows across the shafts).
      if (rng() < 0.55) {
        const z = -range(rng, 3.5, 7), x = range(rng, d.x0 + 3, d.x1 - 3);
        if (!blocked(x, z, 1.5) && !hole(x, z)) {
          const fy = g.groundY(x, z), gap = vaultY(x, z) - fy, k = gap < 12 ? 0 : gap < 17 ? 1 : 2, h = [10, 14, 20][k];
          put(`column${k}`, { x, y: fy - 0.4, z, s: (gap + 0.8) / h, ry: rng() * 6.28 });
        }
      }
    },
    *mid(d, { rng, ground: g, put }) {
      // Columns and crystal fields receding into the haze; stalactites from the high vault.
      for (let k = 0; k < 10; k++) {
        const z = -range(rng, 24, 200), x = range(rng, d.x0, d.x1);
        if (hole(x, z)) continue;
        const fy = g.groundY(x, z), gap = vaultY(x, z) - fy;
        if (gap < 6) continue;
        const kk = gap < 12 ? 0 : gap < 17 ? 1 : 2, h = [10, 14, 20][kk];
        if (rng() < 0.55) put(`columnFar${kk}`, { x, y: fy - 0.5, z, s: (gap + 1) / h, ry: rng() * 6.28 });
        else put(`cluster${Math.floor(rng() * nC)}`, { x, y: fy - 0.3, z, s: range(rng, 1.5, 4), ry: rng() * 6.28 });
      }
      yield;
      for (let k = 0; k < 18; k++) {
        const z = -range(rng, 40, 160), x = range(rng, d.x0, d.x1);
        if (!farRoofed(x, z)) continue; // the far vault's own cell above it, not the point
        put(`stalactite${Math.floor(rng() * stalactites.length)}`, { x, y: farRoofY(x, z) + 0.3, z, s: range(rng, 2, 4.5), ry: rng() * 6.28 });
      }
    },
  };

  const player = new Player(seed, ground);
  player.updateMatrices();
  scene.add(player.group);
  return { scene, camera, moon, player, ground, level, dressing, stone: caveBlock, crystals, crystalLights, vaultY };
}

/** Cavern particles and lights: dust hanging in the shafts (lit only where the light falls), drips from the vault,
 * crystal glints drifting near the camera, and the light pool on the nearest relit crystals. Call update() every frame. */
export function cavernFx(fx: Particles, world: Caverns, stream: LevelStream, relit: Set<string>): { update(camX: number, camY: number): void } {
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.6 : 0.3;
  const dust = fx.emitter('dust', spawnParams({ bx: 17, by: 5, z: -4, bz: 9, velSpread: 0.04, brightness: 1.4, life: 14, size: 0.006 }), (3200 * amount) / 14);
  const drips = fx.emitter('rain', spawnParams({ bx: 14, by: 0.2, z: -2, bz: 6, vy: -2, velSpread: 0.1, brightness: 1, life: 2.2, size: 0.003 }), 5 * amount);
  const glints = fx.emitter('mote', spawnParams({ bx: 14, by: 4, z: -3, bz: 8, vy: 0.05, velSpread: 0.1, temperature: -0.5, brightness: 6, life: 7, size: 0.006 }), 26 * amount);
  const emitters: [Emitter, number][] = [[dust, 2], [glints, 1.5]];
  const near: { l: { x: number; y: number; z: number }; d: number }[] = [];
  const place = (camX: number, camY: number) => {
    for (const [e, dy] of emitters) { e.p.x = camX; e.p.y = camY + dy; }
    drips.p.x = camX; drips.p.y = world.vaultY(camX, -2) - 0.3;
    near.length = 0;
    for (const l of stream.landmarks.values()) if (relit.has(l.id)) near.push({ l, d: Math.abs(l.x - camX) });
    near.sort((a, b) => a.d - b.d);
    world.crystalLights.forEach((L, i) => {
      const h = near[i];
      if (!h || h.d > 40) { L.intensity = 0; return; }
      L.position.set(h.l.x, h.l.y + 1.6, h.l.z + 0.8);
      L.intensity = 60 * THREE.MathUtils.smoothstep(40 - h.d, 0, 8);
    });
  };
  place(world.camera.position.x, world.camera.position.y);
  for (const [e] of emitters) fx.burst(e.type, Math.round(e.rate * e.p.life), { ...e.p, randomAge: true });
  return { update: place };
}
