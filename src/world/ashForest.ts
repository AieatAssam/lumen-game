import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, range, type Rng, valueNoise2D } from '../rng';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { createSky } from '../render/sky';
import { Player } from '../render/player';
import { spawnParams, type Particles, type Emitter } from '../render/particles';
import { farGroundGeometry, makeGround, type Ground } from './terrain';
import { treeGeometry } from './trees';
import { LevelData, LEVEL_X0, LEVEL_X1, type Biome } from './levelgen';
import { LevelStream, type Dressing } from './stream';
import { forestDressing, type StreamAssets } from './forestDressing';
import type { Physics } from '../game/physics';

export const CAMERA_DISTANCE = 28;

/** What every biome's world gives the game: scene, camera, key light, player, ground, level, its stream dressing,
 * and the stone its shrines are cut from. */
export interface World {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  moon: THREE.DirectionalLight;
  player: Player;
  ground: Ground;
  level: LevelData;
  dressing: Dressing;
  stone: THREE.Material;
}

export interface AshForest extends World {
  /** Smouldering light at the nearest burning stump (moved by ashForestFx). */
  coalLight: THREE.PointLight;
  assets: StreamAssets;
}

// Displaced icosphere rock. Vertices are merged first so displacement keeps the surface closed.
export function rockGeometry(rng: Rng): THREE.BufferGeometry {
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
export function ridgeGeometry(seed: number, z0: number, halfW: number, peak: number): THREE.BufferGeometry {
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

// Brazier: a stone bowl on three splayed legs. Inert until 4b lights it.
function brazierGeometry(): THREE.BufferGeometry {
  const bowl = new THREE.LatheGeometry([[0.04, 0.6], [0.3, 0.64], [0.44, 0.82], [0.47, 0.95], [0.41, 0.96], [0.34, 0.78], [0.04, 0.72]].map(([x, y]) => new THREE.Vector2(x, y)), 14);
  const parts: THREE.BufferGeometry[] = [bowl];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2, leg = new THREE.CylinderGeometry(0.035, 0.045, 0.8, 6);
    leg.rotateZ(0.22); leg.translate(0.12, 0.36, 0); leg.rotateY(a);
    parts.push(leg);
  }
  return mergeGeometries(parts.map((g) => g.toNonIndexed()))!;
}

// Dead lamp: an iron post with a bracket and an empty cage. Inert until 4b lights it.
function lampGeometry(): THREE.BufferGeometry {
  const post = new THREE.CylinderGeometry(0.045, 0.075, 2.9, 7); post.translate(0, 1.45, 0);
  const arm = new THREE.BoxGeometry(0.55, 0.04, 0.04); arm.translate(0.26, 2.75, 0);
  const cage = new THREE.CylinderGeometry(0.13, 0.08, 0.32, 6, 1, true); cage.translate(0.48, 2.52, 0);
  const cap = new THREE.ConeGeometry(0.16, 0.12, 6); cap.translate(0.48, 2.74, 0);
  return mergeGeometries([post, arm, cage, cap].map((g) => g.toNonIndexed()))!;
}

/** The ash forest's fixed parts: camera, sky, far mountains, far ground, lights, player; the level streams in
 * through streamLevel once the physics world exists. */
export function buildAshForest(seed: number, biome: Biome = 'forest'): AshForest {
  const rng = mulberry32(seed);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  const scene = new THREE.Scene();
  const level = new LevelData(seed, biome);
  const ground = makeGround(level);

  // Camera: long lens on the play plane.
  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1); // the player's cloak, see Player

  const bark = proceduralMaterial('bark', 0.012);
  const ash = proceduralMaterial('ash', 0.035);
  const rock = proceduralMaterial('rock', 0.03);
  const blockRock = proceduralMaterial('rock', 0.045);

  // Far ground: the seed's own, behind the streamed patches, across the whole level.
  const far = new THREE.Mesh(farGroundGeometry(ground), ash);
  far.receiveShadow = true;
  far.frustumCulled = false;
  scene.add(far);

  // Sky
  const moonDir = new THREE.Vector3(-0.1, 0.12, -1).normalize(); // in frame, upper left of centre
  scene.add(createSky(moonDir, { value: worldUniforms.uSeedOffset.value }, worldUniforms.uTime));

  // Far mountains, centred on the level and wide enough for the whole run.
  const mountainMat = new THREE.MeshStandardMaterial({ color: 0x111113, roughness: 0.95 });
  const mid = (LEVEL_X0 + LEVEL_X1) / 2;
  for (const [salt, z, halfW, peak] of [[0x1111, -1700, 1400, 260], [0x2222, -3600, 3000, 700]]) {
    const m = new THREE.Mesh(ridgeGeometry(seed ^ salt, z, halfW, peak), mountainMat);
    m.position.x = mid;
    scene.add(m);
  }

  // Shared geometry the stream instances: tree and rock variants, the stump, landmarks.
  const assets: StreamAssets = {
    ash, bark, rock, blockRock,
    trees: Array.from({ length: 8 }, () => treeGeometry(rng, range(rng, 9, 22), range(rng, 0.22, 0.45))),
    rocks: Array.from({ length: 6 }, () => rockGeometry(rng)),
    stump: treeGeometry(mulberry32(seed + 7), 2.4, 0.4, 0),
    emberTree: treeGeometry(mulberry32(seed + 99), 13, 0.55, 0.55),
    brazier: brazierGeometry(),
    lamp: lampGeometry(),
  };

  const coalLight = new THREE.PointLight(new THREE.Color(1.0, 0.35, 0.08), 0, 6, 2);
  scene.add(coalLight);

  // Lights: low moon behind the forest (back light through the fog), faint sky and ember bounce. The moon's shadow
  // frustum follows the camera (followMoon).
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

  return { scene, camera, moon, player, ground, level, coalLight, assets, dressing: forestDressing(assets), stone: blockRock };
}

/** Starts streaming the level into the scene around x; builds the first window at once. */
export function streamLevel(world: World, phys: Physics, x: number): LevelStream {
  const stream = new LevelStream(world.level, world.ground, phys, world.dressing);
  world.scene.add(stream.group);
  stream.update(x);
  stream.flush();
  return stream;
}

const TEXEL = 140 / 4096;
/** Keeps the moon's shadow frustum centred on the camera, moved in whole shadow-map texels so shadows do not swim. */
export function followMoon(world: World, camX: number): void {
  const x = Math.round(camX / TEXEL) * TEXEL, m = world.moon;
  if (m.target.position.x === x) return;
  const dx = x - m.target.position.x;
  m.target.position.x = x; m.position.x += dx;
  m.target.updateMatrixWorld();
}

/** Ash-forest particles: embers rising in clusters from the nearest burning stump and ember trees, coals and smoke at
 * the stump, embers out of ember pits, drifting ash (with a few out-of-focus flakes in front of the lens) and dust
 * motes in the moon shafts. Emitters are a fixed pool moved to the nearest sources; call update() every frame. */
export function ashForestFx(fx: Particles, world: AshForest, stream: LevelStream): { update(camX: number, camY: number): void } {
  const { ground } = world;
  const gy = (x: number, z: number) => ground.groundY(x, z);
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.8 : 0.5;
  // Stump: tight clusters of sparks, cooling as they climb; lit smoke; a ring of coals at its foot.
  const stumpE = fx.emitter('ember', spawnParams({ bx: 0.18, by: 0.15, bz: 0.12, vx: 0.15, vy: 1.3, velSpread: 0.45, temperature: 2300, brightness: 22, life: 3.2, size: 0.011 }), 36, 5);
  const smoke = fx.emitter('smoke', spawnParams({ bx: 0.2, by: 0.1, bz: 0.15, vx: 0.1, vy: 0.45, velSpread: 0.15, brightness: 1, life: 8, size: 0.45 }), 2.2);
  const coalP = spawnParams({ bx: 0.14, by: 0, bz: 0.1, temperature: 1600, brightness: 5, life: 7, size: 0.018, resting: true });
  const coals = Array.from({ length: 7 }, () => fx.emitter('ember', { ...coalP }, 1, 1));
  const hot = [0, 1].map(() => fx.emitter('ember', spawnParams({ bx: 0.2, by: 0.3, bz: 0.15, vx: 0.1, vy: 1.0, velSpread: 0.35, temperature: 2100, brightness: 18, life: 3, size: 0.011 }), 12, 3));
  const pits = [0, 1].map(() => fx.emitter('ember', spawnParams({ by: 0.3, bz: 0.4, vy: 1.6, velSpread: 0.5, temperature: 2000, brightness: 20, life: 2.6, size: 0.01 }), 14, 3));
  // Strays drifting through the near background around the camera.
  const strays = fx.emitter('ember', spawnParams({ bx: 12, by: 3, bz: 7, z: -6, vy: 0.3, velSpread: 0.3, temperature: 1900, brightness: 14, life: 6, size: 0.008 }), 2.5);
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
  let stump: THREE.Vector3 | undefined;
  const nearest = <T>(list: T[], x: (t: T) => number, camX: number, n: number, within: number) =>
    list.filter((t) => Math.abs(x(t) - camX) < within).sort((a, b) => Math.abs(x(a) - camX) - Math.abs(x(b) - camX)).slice(0, n);
  const place = (camX: number, camY: number) => {
    for (const [e, dy] of emitters) { e.p.x = camX; e.p.y = camY + dy; }
    strays.p.x = camX; strays.p.y = camY + 1.5;
    const s = nearest(stream.stumps, (v) => v.x, camX, 1, 40)[0];
    if (s !== stump) {
      stump = s;
      for (const e of [stumpE, smoke, ...coals]) e.active = !!s;
      world.coalLight.intensity = s ? 3 : 0;
      if (s) {
        Object.assign(stumpE.p, { x: s.x, y: s.y - 0.2, z: s.z });
        Object.assign(smoke.p, { x: s.x, y: s.y, z: s.z });
        world.coalLight.position.set(s.x, s.y - 1.25, s.z + 0.2);
        coals.forEach((e, i) => {
          const a = i * 2.39, r = 0.3 + 0.12 * i;
          const x = s.x + Math.cos(a) * r, z = s.z + Math.sin(a) * r * 0.7;
          Object.assign(e.p, { x, y: gy(x, z) + 0.02, z });
          fx.burst('ember', 7, { ...e.p, randomAge: true });
        });
      }
    }
    const hs = nearest(stream.emberSpots, (v) => v.x, camX, 2, 45);
    hot.forEach((e, i) => { const h = hs[i]; e.active = !!h; if (h) Object.assign(e.p, { x: h.x, y: h.y, z: h.z }); });
    const ps = nearest(stream.emberPits, (p) => (p.x0 + p.x1) / 2, camX, 2, 40);
    pits.forEach((e, i) => { const p = ps[i]; e.active = !!p; if (p) Object.assign(e.p, { x: (p.x0 + p.x1) / 2, bx: (p.x1 - p.x0) / 2 - 0.1, y: p.y - 1.2, z: 0 }); });
  };
  // Fill the volumes at once, at random points of their lives, around the starting camera.
  place(world.camera.position.x, world.camera.position.y);
  for (const [e] of emitters) fx.burst(e.type, Math.round(e.rate * e.p.life), { ...e.p, randomAge: true });
  return { update: place };
}
