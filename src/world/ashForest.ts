import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, range, type Rng, valueNoise2D } from '../rng';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { createSky } from '../render/sky';
import { Player } from '../render/player';
import { spawnParams, type Particles, type Emitter } from '../render/particles';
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
  stumpTop: THREE.Vector3;
  hotSpots: THREE.Vector3[];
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

  // Ember sources for the particle system (see ashForestFx): the stump and two trunk hot spots.
  const stumpTop = new THREE.Vector3(stumpX, groundY(stumpX, stumpZ) + 1.6, stumpZ);
  const hotSpots = lists.flat().filter((p) => p.z < -4 && p.z > -16).slice(0, 2).map((p) => new THREE.Vector3(p.x, p.y + 0.6, p.z));
  const coalLight = new THREE.PointLight(new THREE.Color(1.0, 0.35, 0.08), 3, 6, 2);
  coalLight.position.set(stumpX, groundY(stumpX, stumpZ) + 0.35, stumpZ + 0.2);
  scene.add(coalLight);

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

  return { scene, camera, moon, player, ground, stumpTop, hotSpots };
}

/** Ash-forest particles: embers rising in clusters from the stump and trunk hot spots, coals, smoke, drifting ash
 * (with a few out-of-focus flakes in front of the lens) and dust motes in the moon shafts. Ash and dust boxes
 * follow the camera; call update() every frame. Amounts scale with the tier's capacity. */
export function ashForestFx(fx: Particles, world: AshForest): { update(camX: number, camY: number): void } {
  const { ground, stumpTop, hotSpots } = world;
  const gy = (x: number, z: number) => ground.groundY(x, z);
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.8 : 0.5;
  // Stump: tight clusters of sparks, cooling as they climb.
  fx.emitter('ember', spawnParams({ x: stumpTop.x, y: stumpTop.y - 0.2, z: stumpTop.z, bx: 0.18, by: 0.15, bz: 0.12, vx: 0.15, vy: 1.3, velSpread: 0.45, temperature: 2300, brightness: 22, life: 3.2, size: 0.011 }), 36, 5);
  for (const h of hotSpots) fx.emitter('ember', spawnParams({ x: h.x, y: h.y, z: h.z, bx: 0.2, by: 0.3, bz: 0.15, vx: 0.1, vy: 1.0, velSpread: 0.35, temperature: 2100, brightness: 18, life: 3, size: 0.011 }), 12, 3);
  // Coals at the stump's foot: settled embers, a ring of small patches on the ground.
  for (let i = 0; i < 7; i++) {
    const a = i * 2.39, r = 0.3 + 0.12 * i;
    const x = stumpTop.x + Math.cos(a) * r, z = stumpTop.z + Math.sin(a) * r * 0.7;
    const p = spawnParams({ x, y: gy(x, z) + 0.02, z, bx: 0.14, by: 0, bz: 0.1, temperature: 1600, brightness: 5, life: 7, size: 0.018, resting: true });
    fx.burst('ember', 7, { ...p, randomAge: true });
    fx.emitter('ember', p, 1, 1);
  }
  // Strays drifting through the near background.
  fx.emitter('ember', spawnParams({ x: 0, y: stumpTop.y + 1.5, z: -6, bx: 12, by: 3, bz: 7, vy: 0.3, velSpread: 0.3, temperature: 1900, brightness: 14, life: 6, size: 0.008 }), 2.5);
  // Lit smoke from the stump.
  fx.emitter('smoke', spawnParams({ x: stumpTop.x, y: stumpTop.y, z: stumpTop.z, bx: 0.2, by: 0.1, bz: 0.15, vx: 0.1, vy: 0.45, velSpread: 0.15, brightness: 1, life: 8, size: 0.45 }), 2.2);
  // Ash: a camera-following volume, plus a few flakes between camera and play plane.
  const ashN = 2600 * amount, ashLife = 14;
  const ash = spawnParams({ bx: 17, by: 4.5, z: -6, bz: 12, velSpread: 0.2, brightness: 1, life: ashLife, size: 0.022 });
  const ashFg = spawnParams({ bx: 7, by: 3, z: 13, bz: 8, velSpread: 0.2, brightness: 1, life: ashLife, size: 0.02 });
  const dust = spawnParams({ bx: 15, by: 4, z: -2, bz: 6, velSpread: 0.05, brightness: 1, life: 12, size: 0.005 });
  const emitters: [Emitter, number][] = [
    [fx.emitter('ash', ash, ashN / ashLife), 2.5],
    [fx.emitter('ash', ashFg, (180 * amount) / ashLife), 0.5],
    [fx.emitter('dust', dust, (1800 * amount) / 12), 1.5],
  ];
  const place = (camX: number, camY: number) => { for (const [e, dy] of emitters) { e.p.x = camX; e.p.y = camY + dy; } };
  // Fill the volumes at once, at random points of their lives, around the starting camera.
  place(world.camera.position.x, world.camera.position.y);
  for (const [e] of emitters) fx.burst(e.type, Math.round(e.rate * e.p.life), { ...e.p, randomAge: true });
  return { update: place };
}
