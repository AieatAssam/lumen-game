import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, range, type Rng, valueNoise2D } from '../rng';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { createSky } from '../render/sky';
import { Player, kelvin } from '../render/player';
import { makeGround, type Ground } from './terrain';
import { buildLevelMeshes } from './level';
import { LEVEL } from './terrain';
import { treeGeometry } from './trees';

export const CAMERA_DISTANCE = 28;

export interface AshForest {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  moon: THREE.DirectionalLight;
  player: Player;
  ground: Ground;
}

interface Placement { x: number; y: number; z: number; s: number; ry: number; tilt?: number }

function instanced(geo: THREE.BufferGeometry, mat: THREE.Material, list: Placement[], shadows = true): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geo, mat, list.length);
  const o = new THREE.Object3D();
  list.forEach((p, i) => {
    o.position.set(p.x, p.y, p.z);
    o.rotation.set(p.tilt ?? 0, p.ry, (p.tilt ?? 0) * 0.5);
    o.scale.setScalar(p.s);
    o.updateMatrix();
    m.setMatrixAt(i, o.matrix);
  });
  m.computeBoundingSphere();
  m.castShadow = shadows;
  m.receiveShadow = true;
  return m;
}

// Displaced icosphere rock. Vertices are merged first so displacement keeps the surface closed.
function rockGeometry(rng: Rng): THREE.BufferGeometry {
  const g = mergeVertices(new THREE.IcosahedronGeometry(1, 4));
  const n = valueNoise2D(Math.floor(rng() * 1e9));
  const p = g.attributes.position as THREE.BufferAttribute;
  const sq = new THREE.Vector3(range(rng, 0.8, 1.6), range(rng, 0.5, 1.0), range(rng, 0.8, 1.3));
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const d = fbm2(n, x * 1.3 + 3, y * 1.3, 5) + fbm2(n, y * 1.3, z * 1.3 + 7, 5) + fbm2(n, z * 1.3 + 11, x * 1.3, 5);
    // Fractured facets: quantise part of the displacement.
    const k = 1 + 0.35 * d + 0.08 * Math.round(d * 4) / 4;
    p.setXYZ(i, x * k * sq.x, y * k * sq.y, z * k * sq.z);
  }
  g.computeVertexNormals();
  return g;
}

// Far mountain ridge: a curtain of ridged noise with a sloped back.
function ridgeGeometry(seed: number, z0: number, halfW: number, peak: number): THREE.BufferGeometry {
  const n = valueNoise2D(seed);
  const nx = 600, nz = 24, depth = peak * 2.5;
  const pos: number[] = [];
  for (let j = 0; j <= nz; j++) {
    const t = j / nz;
    for (let i = 0; i <= nx; i++) {
      const x = -halfW + (2 * halfW * i) / nx;
      let r = 0, amp = 1, f = 1 / 900, norm = 0;
      for (let o = 0; o < 6; o++) { const v = 1 - Math.abs(n(x * f, o * 13.1 + t * 2)); r += v * v * amp; norm += amp; amp *= 0.5; f *= 2.1; }
      r /= norm;
      const y = (r * peak - 0.25 * peak) * Math.sin(Math.PI * Math.min(1, t * 1.3 + 0.05)) - 20;
      pos.push(x, y, z0 - t * depth);
    }
  }
  const idx: number[] = [];
  const w = nx + 1;
  for (let r = 0; r < nz; r++) for (let i = 0; i < nx; i++) { const a = r * w + i; idx.push(a, a + 1, a + w, a + 1, a + w + 1, a + w); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function buildAshForest(seed: number): AshForest {
  const rng = mulberry32(seed);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  const scene = new THREE.Scene();
  const ground = makeGround(seed);
  const { groundY } = ground;

  // Camera: long lens on the play plane.
  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1); // the player's cloak, see Player

  const bark = proceduralMaterial('bark', 0.012);
  const ash = proceduralMaterial('ash', 0.035);
  const rock = proceduralMaterial('rock', 0.03);

  // Ground
  const groundMesh = new THREE.Mesh(ground.geometry, ash);
  groundMesh.receiveShadow = true;
  groundMesh.castShadow = false; // receives only: its own shadow is invisible from this camera
  scene.add(groundMesh);

  // Level dressing: wall and ledge, collidable.
  scene.add(buildLevelMeshes(ground));

  // Sky
  const moonDir = new THREE.Vector3(-0.1, 0.12, -1).normalize(); // in frame, upper left of centre
  scene.add(createSky(moonDir, { value: worldUniforms.uSeedOffset.value }, worldUniforms.uTime));

  // Far mountains
  const mountainMat = new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 0.95 });
  scene.add(new THREE.Mesh(ridgeGeometry(seed ^ 0x1111, -1700, 1400, 260), mountainMat));
  scene.add(new THREE.Mesh(ridgeGeometry(seed ^ 0x2222, -3600, 3000, 700), mountainMat));

  // Trees: a handful of variants, instanced.
  const variants = Array.from({ length: 8 }, () => treeGeometry(rng, range(rng, 9, 22), range(rng, 0.22, 0.45)));
  const lists: Placement[][] = variants.map(() => []);
  const farLists: Placement[][] = variants.map(() => []);
  const put = (x: number, z: number, s: number) => (z < -30 ? farLists : lists)[Math.floor(rng() * variants.length)].push({ x, y: groundY(x, z), z, s, ry: rng() * Math.PI * 2 });
  // The play strip runs LEVEL.x0..x1 and the camera follows the player, so dressing spans the whole strip.
  const strip = (half: number) => range(rng, LEVEL.x0 - half, LEVEL.x1 + half);
  const stripCount = (count: number, half: number) => Math.round(count * (LEVEL.x1 - LEVEL.x0 + 2 * half) / (2 * half));
  // Foreground, out of focus, framing the shot: one every 14-22 m along the strip.
  for (let x = LEVEL.x0; x < LEVEL.x1; x += range(rng, 14, 22)) put(x, range(rng, 4, 6), range(rng, 0.8, 0.95));
  // Play plane and near background; the player's own band stays clear.
  for (let i = 40; i > 0; i--) { // shadow casters: kept few for frame time
    const z = range(rng, -1.5, -30);
    if (z > -2.5 && z < 2) continue;
    put(strip(0.28 * (CAMERA_DISTANCE - z) + 4), z, range(rng, 0.8, 1.25));
  }
  // Mid-background tree lines, thinning into the fog.
  for (let i = 0; i < 170; i++) {
    const z = -30 - Math.pow(rng(), 1.2) * 330;
    put(strip(0.3 * (CAMERA_DISTANCE - z) + 15), z, range(rng, 0.7, 1.2));
  }
  // Mid-background trees sit outside both shadow frusta: skip them in the shadow passes.
  variants.forEach((g, i) => scene.add(instanced(g, bark, lists[i]), instanced(g, bark, farLists[i], false)));

  // Stump with smouldering coals beside the player.
  const stumpX = 2.3, stumpZ = -0.9;
  const stump = new THREE.Mesh(treeGeometry(mulberry32(seed + 7), 2.4, 0.4, 0), bark);
  stump.position.set(stumpX, groundY(stumpX, stumpZ), stumpZ);
  stump.castShadow = stump.receiveShadow = true;
  scene.add(stump);

  // Rocks near, cliffs mid.
  const rocks = Array.from({ length: 6 }, () => rockGeometry(rng));
  const rockLists: Placement[][] = rocks.map(() => []);
  const rockFarLists: Placement[][] = rocks.map(() => []);
  for (let i = 0; i < 346; i++) {
    const z = range(rng, 4, -32);
    const x = strip(0.28 * (CAMERA_DISTANCE - z) + 3);
    if (z > -2.5 && z < 2) continue; // keep the player's band clean
    const s = range(rng, 0.15, 0.9) * (z < -10 ? 1.8 : 1);
    (i < 46 ? rockLists : rockFarLists)[i % rocks.length].push({ x, y: groundY(x, z) - s * 0.3, z, s, ry: rng() * 6.28, tilt: range(rng, -0.3, 0.3) });
  }
  for (let i = 0; i < 7; i++) {
    const z = range(rng, -90, -260);
    const x = range(rng, -0.35, 0.35) * (CAMERA_DISTANCE - z);
    const s = range(rng, 18, 45);
    rockLists[i % rocks.length].push({ x, y: groundY(x, z) - s * 0.2, z, s, ry: rng() * 6.28 });
  }
  rocks.forEach((g, i) => scene.add(instanced(g, rock, rockLists[i])));
  rocks.forEach((g, i) => scene.add(instanced(g, rock, rockFarLists[i], false))); // dressing: receives shadows, casts none

  // Embers: glowing coals at the stump's foot, plumes of sparks rising from the stump and two trunk hot
  // spots (drifting downwind, shrinking and cooling as they climb), and only a few strays elsewhere.
  // Brightness is log-distributed and colour comes from a black-body temperature per spark.
  const emberGeo = new THREE.IcosahedronGeometry(1, 1);
  const emberMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const embers: { p: Placement; k: number; b: number }[] = [];
  const logB = (lo: number, hi: number) => lo * Math.pow(hi / lo, rng());
  for (let i = 0; i < 46; i++) {
    const a = rng() * Math.PI * 2, r = 0.25 + Math.pow(rng(), 2) * 1.1;
    const x = stumpX + Math.cos(a) * r, z = stumpZ + Math.sin(a) * r * 0.7;
    embers.push({ p: { x, y: groundY(x, z) + 0.01, z, s: range(rng, 0.01, 0.045), ry: 0 }, k: range(rng, 1100, 1900), b: logB(1, 12) });
  }
  const plume = (x0: number, y0: number, z0: number, n: number, height: number) => {
    for (let i = 0; i < n; i++) {
      const t = Math.pow(rng(), 1.6); // most sparks stay low
      const h = t * height;
      const spread = 0.12 + 0.3 * h;
      embers.push({
        p: { x: x0 + range(rng, -1, 1) * spread * (1 + h * 0.25) + h * h * 0.1, y: y0 + h, z: z0 + range(rng, -1, 1) * spread * 0.6, s: (0.004 + 0.016 * Math.pow(rng(), 3)) * (1.2 - t * 0.6), ry: 0 },
        k: 2300 - 900 * t + range(rng, -250, 250),
        b: logB(4, 60) * (1 - 0.7 * t),
      });
    }
  };
  plume(stumpX, groundY(stumpX, stumpZ) + 1.6, stumpZ, 110, 5);
  const hotTrees = lists.flat().filter((p) => p.z < -4 && p.z > -16).slice(0, 2);
  hotTrees.forEach((p) => plume(p.x, p.y + 0.6, p.z, 35, 4));
  for (let i = 0; i < 16; i++) {
    const x = range(rng, -12, 12), z = range(rng, -14, 1);
    embers.push({ p: { x, y: groundY(x, z) + range(rng, 0.5, 6), z, s: range(rng, 0.004, 0.012), ry: 0 }, k: range(rng, 1300, 2200), b: logB(3, 40) });
  }
  const emberMesh = instanced(emberGeo, emberMat, embers.map((e) => e.p), false);
  embers.forEach((e, i) => emberMesh.setColorAt(i, kelvin(e.k).multiplyScalar(e.b)));
  scene.add(emberMesh);
  const coalLight = new THREE.PointLight(new THREE.Color(1.0, 0.35, 0.08), 3, 6, 2);
  coalLight.position.set(stumpX, groundY(stumpX, stumpZ) + 0.35, stumpZ + 0.2);
  scene.add(coalLight);

  // Ash flakes hanging in the air (static for now; GPU particles arrive in Milestone 3).
  const flakes: Placement[] = [];
  for (let i = 0; i < 2600; i++) {
    const z = range(rng, -18, 22);
    if (z > 6 && rng() < 0.75) continue; // few out-of-focus flakes in front of the lens
    const x = strip(0.3 * (CAMERA_DISTANCE - z) + 1);
    flakes.push({ x, y: groundY(x, Math.min(z, 2)) + range(rng, 0.1, 8), z, s: range(rng, 0.015, 0.04), ry: rng() * 6.28, tilt: rng() * 6.28 });
  }
  // Irregular pentagons rather than quads so no in-focus flake reads as a square.
  const flakeGeo = new THREE.CircleGeometry(1, 5);
  flakeGeo.scale(0.6, 0.35, 1);
  scene.add(instanced(flakeGeo, new THREE.MeshStandardMaterial({ color: 0x5a5755, roughness: 1, side: THREE.DoubleSide }), flakes, false));

  // Lights: low moon behind the forest (back light through the fog), faint sky and ember bounce.
  const moon = new THREE.DirectionalLight(new THREE.Color(0.62, 0.72, 1.0), 0.35);
  moon.target.position.set(0, 0, -45);
  moon.position.copy(moon.target.position).addScaledVector(moonDir, 220);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 45, bottom: -45, near: 60, far: 420 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  scene.add(moon, moon.target);
  scene.add(new THREE.HemisphereLight(new THREE.Color(0.05, 0.06, 0.09), new THREE.Color(0.06, 0.025, 0.01), 0.25));

  const player = new Player(seed, ground);
  player.updateMatrices();
  scene.add(player.group);

  return { scene, camera, moon, player, ground };
}
