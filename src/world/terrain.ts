import * as THREE from 'three';
import { fbm2, valueNoise2D } from '../rng';
import { baseHeight, LEVEL_X0, LEVEL_X1, type Box, type LevelData } from './levelgen';

/** Tutorial features of the opening chunks (the Milestone 2 strip), for prompts. */
export const LEVEL = { wallX: 70, ledgeX0: 100, ledgeX1: 112 };

export interface Ground {
  /** The play plane's 1D height (pit floors included). Collision reads the same samples. */
  height: (x: number) => number;
  /** Ground surface everywhere: equals height(x) on the play strip, roughens and rises behind it. */
  groundY: (x: number, z: number) => number;
  /** Feet below this die (pits). */
  killY: (x: number) => number;
  /** Blocks of the chunks loaded now (walls, steps, overhangs), kept current by the stream. */
  boxes: Box[];
  level: LevelData;
}

/** Depth where the streamed near-ground patches end and the static far ground begins. */
export const PATCH_Z_FAR = -40;

export function makeGround(level: LevelData): Ground {
  const seed = level.seed;
  const n2 = valueNoise2D(seed ^ 0x7a11);
  const base = baseHeight(seed);
  const height = (x: number) => level.height(x);
  if (level.biome === 'city') return makeCityGround(level);
  const groundY = (x: number, z: number) => {
    const back = Math.max(0, -z - 1.5); // 0 on the play strip
    const front = Math.max(0, z - 2.5);
    // The level's edits (pits, swells) fade into the seed's own ground within 6 m behind the strip, so everything
    // deeper depends on the seed alone and is built once.
    const near = back < 6 ? height(x) : 0;
    const h = back < 6 ? near + (base(x) - near) * THREE.MathUtils.smoothstep(back, 0, 6) : base(x);
    const rough = fbm2(n2, x * 0.12, z * 0.12, 5);
    const blend = Math.min(1, back / 6);
    let y = h * (1 - blend * 0.6) + rough * (0.3 + Math.min(back, 25) * 0.09) * Math.min(1, back / 2 + 0.15);
    y += back * 0.03 + 0.04 * Math.min(Math.max(back - 25, 0), 35); // rise to a plateau behind
    const hills = THREE.MathUtils.smoothstep(back, 80, 500);
    if (hills > 0) y += hills * (fbm2(n2, x * 0.004 + 50, z * 0.004, 4) * 18 + 4);
    y -= front * front * 0.04; // falls away towards the camera
    return y;
  };
  return { height, groundY, killY: (x) => level.killY(x), boxes: [], level };
}

/** Drowned-city water level: the drowned districts behind the streets, and the sea the far buildings stand in. */
export const SEA_Y = -3.2;

/** City ground: the play strip's street, levelling behind it to the district's own street height, then an embankment
 * falling into the flood before the streamed patches end (the far ground is water). */
function makeCityGround(level: LevelData): Ground {
  const base = baseHeight(level.seed, 'city');
  const n2 = valueNoise2D(level.seed ^ 0x7a11);
  const height = (x: number) => level.height(x);
  const groundY = (x: number, z: number) => {
    const back = Math.max(0, -z - 1.5), front = Math.max(0, z - 2.5);
    const near = back < 6 ? height(x) : 0;
    let y = back < 6 ? near + (base(x) - near) * THREE.MathUtils.smoothstep(back, 0, 6) : base(x);
    y += fbm2(n2, x * 0.3, z * 0.3, 3) * 0.03 * Math.min(1, back);       // settled paving
    y += THREE.MathUtils.smoothstep(back, 3.2, 3.5) * 0.14;                 // the kerb of the pavement behind the street
    const bank = THREE.MathUtils.smoothstep(back, 24, 37);
    y = y + (SEA_Y - 1.5 - y) * bank;                                       // down into the flood
    y -= front * front * 0.04;
    return y;
  };
  return { height, groundY, killY: (x) => level.killY(x), boxes: [], level };
}

/** Row depths of the ground: dense near the play plane, sparser into the distance. */
export function groundRows(zNear: number, zFar: number): number[] {
  const zs: number[] = [];
  for (let z = 14; z > -2; z -= 0.25) if (z <= zNear && z > zFar) zs.push(z);
  for (let z = -2; z > -1500; z -= 0.25 + (-2 - z) * 0.03) if (z <= zNear && z > zFar) zs.push(z);
  zs.push(zFar);
  return zs;
}

/** Ground behind PATCH_Z_FAR across the whole level: independent of the level's edits, built once at load. */
export function farGroundGeometry(ground: Ground): THREE.BufferGeometry {
  const zs = groundRows(PATCH_Z_FAR, -1500);
  const nx = 2000;
  const pos = new Float32Array(zs.length * (nx + 1) * 3);
  let o = 0;
  for (const z of zs) {
    const back = Math.max(0, -z) * 0.45;
    // The seam with the near patches at PATCH_Z_FAR is a T-junction; both sides sample the same function, 40 m back in fog.
    const xa = LEVEL_X0 - 40 - back, xb = LEVEL_X1 + 40 + back;
    for (let i = 0; i <= nx; i++) {
      const x = xa + ((xb - xa) * i) / nx;
      pos[o++] = x; pos[o++] = ground.groundY(x, z); pos[o++] = z;
    }
  }
  const idx: number[] = [];
  const w = nx + 1;
  for (let r = 0; r < zs.length - 1; r++)
    for (let i = 0; i < nx; i++) {
      const a = r * w + i, b = a + 1, c = a + w, d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return geometry;
}
