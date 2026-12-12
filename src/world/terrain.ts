import * as THREE from 'three';
import { fbm2, valueNoise2D } from '../rng';
import { baseHeight, LEVEL_X0, LEVEL_X1, type Box, type LevelData } from './levelgen';

/** Tutorial features of the opening chunks (the Milestone 2 strip), for prompts. */
export { LEVEL } from './levelgen';

export interface Ground {
  /** The play plane's 1D height (pit floors included). Collision reads the same samples. */
  height: (x: number) => number;
  /** Ground surface everywhere: equals height(x) on the play strip, roughens and rises behind it. */
  groundY: (x: number, z: number) => number;
  /** Forest only: switch the near ground to the Low tier's steep fall (a live step down; chunks streamed after it). */
  setSteep?: (on: boolean) => void;
  /** Feet below this die (pits). */
  killY: (x: number) => number;
  /** Blocks of the chunks loaded now (walls, steps, overhangs), kept current by the stream. */
  boxes: Box[];
  /** Moving platforms (the core's lifts), live: their tops are surfaces too (foot placement reads them). */
  lifts?: { l: { cx: number; hx: number }; top: number }[];
  level: LevelData;
}

/** Depth where the streamed near-ground patches end and the static far ground begins. */
export const PATCH_Z_FAR = -40;

/** steep: the low tier's near ground, falling away toward the camera as it once did (the gentle fall fills the frame's
 * lower third with ground shading: 6.4 -> 8.7 ms a frame on Low at 390x844, CPU x4). */
export function makeGround(level: LevelData, steep = false): Ground {
  const seed = level.seed;
  const n2 = valueNoise2D(seed ^ 0x7a11);
  const base = baseHeight(seed);
  const height = (x: number) => level.height(x);
  if (level.biome === 'city') return makeCityGround(level);
  if (level.biome === 'caverns') return makeCavernGround(level);
  if (level.biome === 'peaks') return makePeaksGround(level);
  if (level.biome === 'core') return makeCoreGround(level);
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
    // Toward the camera: a gentle fall with its own roughness. (It fell 5 m by the patch's edge, so the frame's lower
    // third looked through fog at nothing: a bare grey slab.)
    if (steep) y -= front * front * 0.04;
    else { y -= front * front * 0.012; y += rough * Math.min(front, 8) * 0.09; }
    return y;
  };
  return { height, groundY, setSteep: (on) => { steep = on; }, killY: (x) => level.killY(x), boxes: [], level };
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

/** Cavern floor behind the play strip: the strip's ground blending into the seed's own floor, a crevasse falling away
 * 8-20 m behind it (crystals glow at its foot), and the far floor rising toward the cavern's back wall. */
export function cavernChasm(x: number, n2: (x: number, y: number) => number): [number, number] {
  const c = 13 + 3.5 * fbm2(n2, x * 0.02, 3.1, 2), w = 3.2 + 1.6 * fbm2(n2, x * 0.05, 8.7, 2);
  return [c - w, c + w];
}
function makeCavernGround(level: LevelData): Ground {
  const base = baseHeight(level.seed, 'caverns');
  const n2 = valueNoise2D(level.seed ^ 0x7a11);
  const height = (x: number) => level.height(x);
  const groundY = (x: number, z: number) => {
    const back = Math.max(0, -z - 1.5), front = Math.max(0, z - 2.5);
    const near = back < 6 ? height(x) : 0;
    let y = back < 6 ? near + (base(x) - near) * THREE.MathUtils.smoothstep(back, 0, 6) : base(x);
    y += fbm2(n2, x * 0.15, z * 0.15, 4) * (0.25 + Math.min(back, 20) * 0.05) * Math.min(1, back / 2 + 0.1);
    const [a, b] = cavernChasm(x, n2);
    const lip = fbm2(n2, x * 0.4, z * 0.4, 2) * 0.6;
    y -= 30 * THREE.MathUtils.smoothstep(back, a - 1.2 + lip, a + 0.6 + lip) * (1 - THREE.MathUtils.smoothstep(back, b - 0.6 + lip, b + 1.4 + lip));
    y += THREE.MathUtils.smoothstep(back, b, 260) * (14 + fbm2(n2, x * 0.01, z * 0.01, 3) * 10);
    y -= front * front * 0.05;
    return y;
  };
  return { height, groundY, killY: (x) => level.killY(x), boxes: [], level };
}

/** The ridge: the strip's ground, rough snow and rock just behind it, then a cliff into the cloud-filled valley, and
 * mountains rising beyond. In front it falls away steeply under the lens. */
function makePeaksGround(level: LevelData): Ground {
  const base = baseHeight(level.seed, 'peaks');
  const n2 = valueNoise2D(level.seed ^ 0x7a11);
  const height = (x: number) => level.height(x);
  const groundY = (x: number, z: number) => {
    // The ledge's front edge breaks at a varying depth (never inside the strip, z <= 2.2): it ran ruler-straight
    // across the frame with a flat wall below.
    const edge = 2.2 + Math.max(0, 1.6 + 4 * fbm2(n2, x * 0.11, 9.1, 3));
    const back = Math.max(0, -z - 1.5), front = Math.max(0, z - edge);
    const near = back < 6 ? height(x) : 0;
    let y = back < 6 ? near + (base(x) - near) * THREE.MathUtils.smoothstep(back, 0, 6) : base(x);
    y += fbm2(n2, x * 0.2, z * 0.2, 4) * (0.2 + Math.min(back, 12) * 0.12) * Math.min(1, back / 2 + 0.1);
    y += fbm2(n2, x * 0.5, z * 0.7 + 20, 3) * Math.min(front, 4) * 1.4; // a broken, craggy face below the lip
    const lip = 8 + 5 * fbm2(n2, x * 0.03, 7.7, 3);
    y += THREE.MathUtils.smoothstep(back, 1.5, lip - 2) * 1.2 * (0.5 + fbm2(n2, x * 0.11, 3.3, 2)); // crags along the lip
    y -= 70 * THREE.MathUtils.smoothstep(back, lip, lip + 16 + 6 * fbm2(n2, x * 0.05, 1.1, 2)); // the cliff
    // Beyond the valley the far side rises in ridged spurs.
    const far = THREE.MathUtils.smoothstep(back, 160, 1400);
    if (far > 0) { const r = 1 - Math.abs(fbm2(n2, x * 0.004 + 50, z * 0.006, 4)); y += far * (r * r * 80 + 5); }
    y -= front * front * 0.45 + front * 1.2;
    return y;
  };
  return { height, groundY, killY: (x) => level.killY(x), boxes: [], level };
}

/** Height of the core's molten sea (world y). */
export const LAVA_Y = -7;
/** The molten river in front of the strip: its surface, this far below the strip's lowest ground nearby. */
export const RIVER_DROP = 1.1;
// Pit floors (below the sea) are skipped: following one dropped the river 6 m into a stepped basin whose walls and
// edges showed through the strip's gaps as nested orange rectangles.
export function riverY(level: LevelData, x: number): number { let m = Infinity; for (let d = -5; d <= 5; d += 1) { const h = level.height(x + d); if (h > LAVA_Y) m = Math.min(m, h); } if (m === Infinity) m = LAVA_Y + RIVER_DROP; return Math.max(LAVA_Y, m - RIVER_DROP); }

/** The core: the strip is a basalt causeway. Behind it a broken shelf, then the rock drops under the molten sea; far
 * out, black shores rise in terraces toward the walls of the machine. In front the rock falls into the same sea under
 * the lens, so molten light comes up from below the frame. */
function makeCoreGround(level: LevelData): Ground {
  const base = baseHeight(level.seed, 'core');
  const n2 = valueNoise2D(level.seed ^ 0x7a11);
  const height = (x: number) => level.height(x);
  const groundY = (x: number, z: number) => {
    const back = Math.max(0, -z - 1.5), front = Math.max(0, z - 2.4);
    const near = back < 6 ? height(x) : 0;
    let y = back < 6 ? near + (base(x) - near) * THREE.MathUtils.smoothstep(back, 0, 6) : base(x);
    y += fbm2(n2, x * 0.25, z * 0.25, 3) * (0.15 + Math.min(back, 8) * 0.08) * Math.min(1, back / 2 + 0.1);
    const lip = 7 + 4 * fbm2(n2, x * 0.04, 2.2, 3);
    y += (LAVA_Y - 3 - y) * THREE.MathUtils.smoothstep(back, lip, lip + 7); // the shelf breaks off into the sea
    const shore = THREE.MathUtils.smoothstep(back, 1100, 1480);
    if (shore > 0) { const r = fbm2(n2, x * 0.006 + 20, z * 0.006, 4); y += shore * (Math.round(r * 5) / 5 * 40 + 18 + r * 12); } // terraced black shores
    if (front > 0) { const r = riverY(level, x) - 0.8; y += (r - y) * THREE.MathUtils.smoothstep(front, 0, 0.9); y += THREE.MathUtils.smoothstep(front, 13, 20) * 1.6; } // a molten river under the lens, its far bank out of focus
    return Math.max(y, LAVA_Y - 4);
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

/**
 * The far ground as frustum-culled strips (STRIP columns each) sharing one position and normal buffer, instead of one
 * mesh across the whole level drawn every frame. clipBelow: quads wholly under this height are dropped (the core's
 * sea floor under the opaque lava).
 */
export function farGround(ground: Ground, material: THREE.Material, clipBelow = -Infinity): THREE.Group {
  const full = farGroundGeometry(ground), pos = full.attributes.position as THREE.BufferAttribute, src = full.index!.array;
  const STRIP = 50, nx = 2000, rows = pos.count / (nx + 1) - 1, group = new THREE.Group();
  const box = new THREE.Box3(), v = new THREE.Vector3();
  for (let i0 = 0; i0 < nx; i0 += STRIP) {
    const idx: number[] = [];
    box.makeEmpty();
    for (let r = 0; r < rows; r++) for (let i = i0; i < Math.min(nx, i0 + STRIP); i++) {
      const q = (r * nx + i) * 6;
      let top = -Infinity;
      for (let k = 0; k < 6; k++) top = Math.max(top, pos.getY(src[q + k]));
      if (top < clipBelow) continue;
      for (let k = 0; k < 6; k++) { idx.push(src[q + k]); box.expandByPoint(v.fromBufferAttribute(pos, src[q + k])); }
    }
    if (!idx.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos); g.setAttribute('normal', full.attributes.normal);
    g.setIndex(idx);
    g.boundingBox = box.clone(); g.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
    const m = new THREE.Mesh(g, material);
    m.receiveShadow = true;
    group.add(m);
  }
  return group;
}
