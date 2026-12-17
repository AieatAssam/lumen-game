import { disposeScene } from '../render/dispose';
// The drowned city (biome 2): a flooded district at night in the rain. Teal and sodium yellow.
//
// Depth bands: drowned towers on the horizon standing in the flood (static, instanced), streets of ruined buildings
// in the mid band (streamed), a broken row of facades and the street's props near the plane (lamps, cables, debris,
// barrels, rails), and out-of-focus cables in front of the lens. Buildings come from a small grammar (storeys,
// cornices, balconies, rooftop huts, tanks and masts, broken tops with exposed slabs and rebar) on a 2.4 m x 3.2 m
// grid, so their windows (drawn by the facade material in world space) line up. Rain falls as GPU particles that
// splash where they strike; the flood, wading pools and deep channels are drawn by render/water.ts. Sodium street
// lamps are the relightable landmarks; a small pool of real lights follows the nearest lit ones.
import { shapeOf } from './shapes.ts';
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fbm2, mulberry32, range, type Rng, valueNoise2D } from '../rng';
import { proceduralMaterial, worldUniforms } from '../render/materials';
import { createCitySky } from '../render/sky';
import { Player } from '../render/player';
import { spawnParams, type Emitter, type Particles } from '../render/particles';
import { waterMaterial } from '../render/water';
import { makeGround, SEA_Y } from './terrain';
import { LevelData, LEVEL_CHUNKS, LEVEL_X0, LEVEL_X1, STEP, type Box, type ChunkData, type Landmark } from './levelgen';
import type { Dressing, LevelStream } from './stream';
import type { World } from './ashForest';
import { CAMERA_DISTANCE } from './ashForest';

const COL = 2.4, FLOOR = 3.2;
const snapTo = (v: number, k: number) => Math.round(v / k) * k;

/** Geometry with position and normal only (what every procedural material reads), ready to merge. */
function clean(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  if (n !== g) g.dispose();
  for (const k of Object.keys(n.attributes)) if (k !== 'position' && k !== 'normal') n.deleteAttribute(k);
  return n;
}
const boxAt = (x0: number, x1: number, y0: number, y1: number, z0: number, z1: number) => {
  const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0);
  g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return clean(g);
};
const rod = (a: THREE.Vector3, b: THREE.Vector3, r: number, seg = 5) => {
  const d = b.clone().sub(a), g = new THREE.CylinderGeometry(r, r, d.length(), seg, 1, true);
  g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize()));
  g.translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
  return clean(g);
};
const merge = (parts: THREE.BufferGeometry[]) => { const g = mergeGeometries(parts)!; for (const p of parts) p.dispose(); return g; };

interface Building { shell: THREE.BufferGeometry; iron: THREE.BufferGeometry; w: number; d: number; h: number; /** The street door's left edge, if any. */ door?: number }

/**
 * One building from the grammar: x 0..cols*COL, z 0..-dcols*COL, storeys from y 0 (with a footing 8 m below, so it can
 * stand in water or on a slope). Shell parts take the facade material, iron parts the metal.
 */
function building(rng: Rng, cols: number, dcols: number, floors: number, far = false, relief = false): Building {
  const W = cols * COL, D = dcols * COL, H = floors * FLOOR;
  const shell: THREE.BufferGeometry[] = [], iron: THREE.BufferGeometry[] = [];
  const ruin = !far && rng() < 0.45;
  // Body. A ruin loses its top storeys unevenly: stepped broken mass, slabs sticking out where floors were.
  const keep = ruin ? Math.max(Math.min(2, floors), floors - 1 - Math.floor(rng() * 3)) : floors; // a ruin keeps two storeys at least
  shell.push(boxAt(0, W, -8, keep * FLOOR, -D, 0));
  if (ruin) {
    let x = 0;
    while (x < W - 0.1) {
      const w = Math.min(W - x, COL * (1 + Math.floor(rng() * 2)));
      const up = Math.floor(rng() * (floors - keep + 1));
      if (up > 0) shell.push(boxAt(x, x + w, keep * FLOOR, (keep + up) * FLOOR - rng() * 1.2, -D + rng() * D * 0.4, -rng() * 0.6));
      // Exposed floor slab and rebar at the broken edge.
      if (rng() < 0.6) {
        const y = (keep + up) * FLOOR;
        shell.push(boxAt(x - 0.3, x + w * 0.7, y - 0.25, y - 0.05, -D * 0.6, 0.4));
        for (let k = 0; k < 4; k++) {
          const rx = x + rng() * w, rz = -rng() * D * 0.5;
          iron.push(rod(new THREE.Vector3(rx, y - 0.2, rz), new THREE.Vector3(rx + (rng() - 0.5) * 0.5, y + 0.4 + rng() * 0.9, rz + (rng() - 0.5) * 0.4), 0.018, 4));
        }
      }
      x += w;
    }
    // A jagged cap on the broken top: stepped slabs of uneven height, so no ruin ends in one flat box.
    for (let x = 0; x < W - 0.1; x += COL * 0.9) if (rng() < 0.7) shell.push(boxAt(x, Math.min(W, x + COL * 0.9), keep * FLOOR, keep * FLOOR + 0.25 + rng() * 0.9, -D * 0.75, -D * 0.1));
  }
  if (far) {
    // Towers: setbacks and a mast.
    let w = W, d = D, y = H;
    shell.push(boxAt(0, W, keep * FLOOR, H, -D, 0));
    for (let k = 0; k < 2 && rng() < 0.7; k++) {
      const nw = Math.max(COL * 2, snapTo(w * range(rng, 0.5, 0.8), COL)), nd = Math.max(COL * 2, snapTo(d * range(rng, 0.5, 0.8), COL));
      const ny = y + FLOOR * Math.floor(range(rng, 3, 10));
      const ox = snapTo((w - nw) / 2, COL);
      shell.push(boxAt(ox, ox + nw, y, ny, -nd - snapTo((d - nd) / 2, COL), -snapTo((d - nd) / 2, COL)));
      w = nw; d = nd; y = ny;
    }
    if (rng() < 0.6) iron.push(rod(new THREE.Vector3(W / 2, y, -D / 2), new THREE.Vector3(W / 2, y + range(rng, 12, 40), -D / 2), 0.35, 5));
    return { shell: merge(shell), iron: iron.length ? merge(iron) : clean(new THREE.BoxGeometry(0.01, 0.01, 0.01)), w: W, d: D, h: y };
  }
  // Doorways on the street face: a dark door in an iron frame with a stoop, on most blocks, off-centre so the
  // fronts do not repeat. Iron parts take the metal material, so the door reads as a darker, harder thing than the wall.
  let doorX0 = Infinity, doorX1 = -Infinity; // the door's span, kept clear of the drainpipe
  if (!far && W > 4 && rng() < 0.75) {
    const dx = W * (0.15 + 0.5 * rng()), dw = 1.25; doorX0 = dx - 0.12; doorX1 = dx + dw + 0.12;
    iron.push(boxAt(dx - 0.12, dx + dw + 0.12, 0, 2.9, 0, 0.32)); // frame, proud of the wall
    iron.push(boxAt(dx, dx + dw, 0, 2.6, 0, 0.4));                 // door leaf
    shell.push(boxAt(dx - 0.35, dx + dw + 0.35, 0, 0.18, 0, 0.7)); // stoop
  }
  // The street face in real relief, on the shader's window grid (columns of COL, storeys of FLOOR; windows fill
  // 0.24..0.76 of a column and 0.26..0.8 of a storey): stone sills under every window, and per block a style of
  // surround (none, jambs and a head, or a heavy hood), so the glass sits back in the wall and the hero's light
  // rakes across ledges. A few windows boarded over. Shop fronts: a fascia board over the ground floor, an awning,
  // a blade sign standing out from the wall.
  if (relief) { // the near row only: the mid band is too far to show it and too many instances to pay for it
    const style = Math.floor(rng() * 3), cols = Math.round(W / COL);
    for (let f = 0; f < keep; f++) for (let c = 0; c < cols; c++) {
      const x0 = c * COL + COL * 0.24, x1 = c * COL + COL * 0.76, y0 = f * FLOOR + FLOOR * 0.26, y1 = f * FLOOR + FLOOR * 0.8;
      if (f === 0 && rng() < 0.5) continue; // ground floors: shop fronts and doors, fewer sills
      shell.push(boxAt(x0 - 0.16, x1 + 0.16, y0 - 0.24, y0, 0, 0.42)); // chunky enough to survive the depth of field
      if (style === 1) shell.push(boxAt(x0 - 0.22, x0, y0, y1, 0, 0.24), boxAt(x1, x1 + 0.22, y0, y1, 0, 0.24), boxAt(x0 - 0.22, x1 + 0.22, y1, y1 + 0.26, 0, 0.3));
      if (style === 2) shell.push(boxAt(x0 - 0.26, x1 + 0.26, y1 + 0.04, y1 + 0.36, 0, 0.6));
      if (rng() < 0.1) for (let k = 0; k < 3; k++) { const yy = y0 + 0.2 + k * (y1 - y0 - 0.4) / 2; shell.push(boxAt(x0 - 0.06, x1 + 0.06, yy - 0.09, yy + 0.09, 0.03, 0.11)); }
    }
    if (rng() < 0.65) {
      shell.push(boxAt(0.2, W - 0.2, 2.72, 3.1, 0, 0.16)); // fascia board
      if (rng() < 0.8) { // awning: a sloped slab on two struts
        const ax = W * 0.1 + rng() * W * 0.3, aw = Math.min(W - ax - 0.2, 2.6 + rng() * 2.4);
        const a = new THREE.BoxGeometry(aw, 0.06, 1.5); a.rotateX(0.32); a.translate(ax + aw / 2, 2.55, 0.72); iron.push(clean(a));
        for (const sx of [ax + 0.15, ax + aw - 0.15]) iron.push(rod(new THREE.Vector3(sx, 2.0, 0.05), new THREE.Vector3(sx, 2.32, 1.4), 0.03, 4));
      }
    }
    if (keep >= 2 && rng() < 0.4) { // blade sign out from the wall at the first floor, on an iron bracket
      const sx = COL * (1 + Math.floor(rng() * Math.max(1, cols - 1)));
      shell.push(boxAt(sx - 0.05, sx + 0.05, FLOOR + 0.3, FLOOR + 2.0, 0.25, 1.15));
      iron.push(rod(new THREE.Vector3(sx, FLOOR + 2.15, 0), new THREE.Vector3(sx, FLOOR + 2.15, 1.25), 0.03, 4));
    }
  }
  // Drainpipes down the street face (iron, off the doorway) and planks over a ground-floor opening on some blocks.
  if (!far && W > 3 && rng() < 0.7) {
    let px = W * (0.05 + 0.9 * rng());
    if (px > doorX0 - 0.25 && px < doorX1 + 0.25) px = doorX1 + 0.35 < W - 0.1 ? doorX1 + 0.35 : doorX0 - 0.35; // not through the door
    iron.push(rod(new THREE.Vector3(px, H - 0.4, 0.12), new THREE.Vector3(px, 0.15, 0.12), 0.07, 4));
    iron.push(boxAt(px - 0.12, px + 0.12, H - 0.5, H - 0.25, 0.06, 0.2)); // bracket at the top
  }
  if (!far && W > 4 && rng() < 0.4) {
    const bx = W * (0.7 * rng() + 0.1);
    for (let k = 0; k < 3; k++) shell.push(boxAt(bx, bx + 1.0, 1.1 + k * 0.32, 1.22 + k * 0.32, 0.02, 0.1)); // three nailed planks
  }
  // Cornices at storey lines, a parapet on intact roofs.
  for (let f = 1; f < keep; f++) if (f % 4 === 0 || (f === 1 && rng() < 0.7)) shell.push(boxAt(-0.15, W + 0.15, f * FLOOR - 0.08, f * FLOOR + 0.22, -D - 0.15, 0.18));
  if (!ruin) {
    shell.push(boxAt(-0.2, W + 0.2, H, H + 0.25, -D - 0.2, 0.2));
    shell.push(boxAt(0, W, H + 0.25, H + 0.95, -0.25, 0), boxAt(0, 0.25, H + 0.25, H + 0.95, -D, 0), boxAt(W - 0.25, W, H + 0.25, H + 0.95, -D, 0));
    // Rooftop: a stair hut, a water tank on legs, a mast, plant boxes.
    if (rng() < 0.6) { const hx = snapTo(rng() * (W - COL), COL); shell.push(boxAt(hx, hx + COL, H, H + 2.8, -D + 0.5, -D + 0.5 + COL)); }
    if (rng() < 0.5) {
      const tx = 1 + rng() * (W - 2), tz = -D * range(rng, 0.3, 0.7), r = range(rng, 0.9, 1.4), y0 = H + 1.6;
      const tank = new THREE.CylinderGeometry(r, r, 2.2, 12); tank.translate(tx, y0 + 1.1, tz); iron.push(clean(tank));
      const roof = new THREE.ConeGeometry(r * 1.05, 0.7, 12); roof.translate(tx, y0 + 2.55, tz); iron.push(clean(roof));
      for (const [lx, lz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) iron.push(rod(new THREE.Vector3(tx + lx * r * 0.7, H, tz + lz * r * 0.7), new THREE.Vector3(tx + lx * r * 0.6, y0, tz + lz * r * 0.6), 0.06, 4));
    }
    if (rng() < 0.4) { const mx = rng() * W, mz = -rng() * D; iron.push(rod(new THREE.Vector3(mx, H, mz), new THREE.Vector3(mx, H + range(rng, 3, 7), mz), 0.05, 4)); }
    for (let k = 0; k < 3; k++) if (rng() < 0.5) { const bx = rng() * (W - 1.2); shell.push(boxAt(bx, bx + 1.1, H + 0.25, H + 0.95, -1.5 - rng() * (D - 2), -0.6)); }
  }
  // Balconies with iron rails on the front.
  for (let f = 1; f < keep; f++) for (let c = 0; c + 2 <= cols; c += 2) if (rng() < 0.18) {
    const x0 = c * COL + 0.3, x1 = (c + 2) * COL - 0.3, y = f * FLOOR;
    shell.push(boxAt(x0, x1, y - 0.06, y + 0.1, 0, 1.0));
    iron.push(boxAt(x0, x1, y + 0.95, y + 1.0, 0.95, 1.0));
    for (let x = x0; x <= x1 + 1e-6; x += 0.5) iron.push(boxAt(x - 0.012, x + 0.012, y + 0.1, y + 0.95, 0.96, 0.99));
  }
  // Shopfront awning frame, sagging.
  if (rng() < 0.5) {
    const x0 = 0.4, x1 = W - 0.4;
    iron.push(rod(new THREE.Vector3(x0, 2.9, 0.1), new THREE.Vector3(x0, 2.6, 1.3), 0.03), rod(new THREE.Vector3(x1, 2.9, 0.1), new THREE.Vector3(x1, 2.5, 1.3), 0.03));
    iron.push(rod(new THREE.Vector3(x0, 2.6, 1.3), new THREE.Vector3(x1, 2.5, 1.3), 0.03));
  }
  return { shell: merge(shell), iron: iron.length ? merge(iron) : clean(new THREE.BoxGeometry(0.01, 0.01, 0.01)), w: W, d: D, h: keep * FLOOR, door: doorX1 > doorX0 ? doorX0 + 0.12 : undefined };
}

/** A street lamp: tapered post, swan-neck arm reaching +x, cobra head; the lens is separate (its own material). */
function streetLamp(): { post: THREE.BufferGeometry; lens: THREE.BufferGeometry } {
  const post = new THREE.CylinderGeometry(0.06, 0.11, 4.6, 8); post.translate(0, 2.3, 0);
  const foot = new THREE.CylinderGeometry(0.16, 0.2, 0.5, 8); foot.translate(0, 0.25, 0);
  const curve = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, 4.5, 0), new THREE.Vector3(0, 5.05, 0), new THREE.Vector3(0.9, 4.95, 0));
  const arm = new THREE.TubeGeometry(curve, 10, 0.045, 6, false);
  const head = new THREE.SphereGeometry(0.32, 10, 6); head.scale(1.3, 0.38, 0.75); head.translate(1.15, 4.9, 0);
  const lens = new THREE.SphereGeometry(0.26, 10, 5, 0, Math.PI * 2, Math.PI / 2, Math.PI / 2); lens.scale(1.2, 0.35, 0.65); lens.translate(1.15, 4.86, 0);
  return { post: merge([post, foot, arm, head].map(clean)), lens: clean(lens) };
}

/** A sagging cable between (0,0,0) and (span, dy, 0), optionally snapped and hanging. */
function cable(span: number, sag: number, dy: number, broken: boolean, r = 0.02): THREE.BufferGeometry {
  const pts: THREE.Vector3[] = [];
  const end = broken ? 0.55 : 1;
  for (let i = 0; i <= 16; i++) { const t = (i / 16) * end; pts.push(new THREE.Vector3(span * t, dy * t - 4 * sag * t * (1 - t), 0)); }
  if (broken) { const p = pts[pts.length - 1]; for (let k = 1; k <= 4; k++) pts.push(new THREE.Vector3(p.x + 0.05 * k, p.y - 0.8 * k, 0.03 * k)); }
  return clean(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), broken ? 28 : 20, r, 4, false));
}

/** Concrete rubble: a cracked, displaced block. */
function rubble(rng: Rng): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(1, 0.6, 0.8, 3, 2, 3);
  g.deleteAttribute('uv');
  const n = valueNoise2D(Math.floor(rng() * 1e9)), p = g.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i), k = 1 + 0.3 * fbm2(n, x * 2 + z, y * 2, 3);
    p.setXYZ(i, x * k, y * k * (y > 0 ? 0.8 + 0.4 * rng() : 1), z * k);
  }
  const g2 = g.toNonIndexed(); g.dispose();
  g2.computeVertexNormals();
  return clean(g2);
}

/** Leaning slab of fallen floor, a barrel, a bollard, a sign on a post. */
function props(): Record<string, THREE.BufferGeometry> {
  const barrel = new THREE.CylinderGeometry(0.3, 0.3, 0.88, 12); barrel.translate(0, 0.44, 0);
  const hoops = [0.2, 0.68].map((y) => { const t = new THREE.TorusGeometry(0.305, 0.015, 4, 14); t.rotateX(Math.PI / 2); t.translate(0, y, 0); return t; });
  const slab = new THREE.BoxGeometry(3.2, 0.22, 1.6); slab.rotateZ(0.42); slab.translate(0, 0.6, 0);
  const bollard = new THREE.CylinderGeometry(0.09, 0.11, 0.9, 8); bollard.translate(0, 0.45, 0);
  const signPost = new THREE.CylinderGeometry(0.04, 0.05, 3, 6); signPost.translate(0, 1.5, 0);
  const sign = new THREE.BoxGeometry(0.9, 0.6, 0.04); sign.rotateZ(0.12); sign.translate(0.1, 2.75, 0);
  const rail = merge([boxAt(0, 4.8, 0.95, 1.0, 0, 0.05), boxAt(0, 4.8, 0.5, 0.53, 0, 0.04), ...[0, 1.2, 2.4, 3.6, 4.8].map((x) => boxAt(x - 0.025, x + 0.025, 0, 1.0, 0, 0.05))]);
  return { barrel: merge([barrel, ...hoops].map(clean)), slab: clean(slab), bollard: clean(bollard), sign: merge([signPost, sign].map(clean)), rail };
}

export interface City extends World {
  /** Water meshes (the flood behind the streets and each flooded pit), drawn by the WaterPass. */
  water: THREE.Mesh[];
  /** The channels' sheets that rise and fall with the tide (built at high water). */
  tidal: THREE.Mesh[];
  /** Real sodium lights, assigned each frame to the nearest lit lamps. */
  lampLights: THREE.PointLight[];
}

/** Lamp-head position of a street lamp placed at (x, y, z) turned by ry. */
export function lampHead(x: number, y: number, z: number, ry: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(x + 1.15 * Math.cos(ry), y + 4.82, z - 1.15 * Math.sin(ry));
}

export function buildCity(seed: number): City {
  const rng = mulberry32(seed ^ 0xc17);
  worldUniforms.uSeedOffset.value.set(range(rng, 0, 100), range(rng, 0, 100), range(rng, 0, 100));
  worldUniforms.uWetness.value = 1;
  worldUniforms.uEmberColor.value.set(1.0, 0.42, 0.08).multiplyScalar(5);
  const scene = new THREE.Scene();
  const level = new LevelData(seed, 'city');
  const ground = makeGround(level);

  const h0 = ground.height(0);
  const camera = new THREE.PerspectiveCamera(18, 16 / 9, 0.5, 6000);
  camera.position.set(0, h0 + 1.7, CAMERA_DISTANCE);
  camera.lookAt(0, h0 + 1.9, 0);
  camera.layers.enable(1);

  const asphalt = proceduralMaterial('asphalt', 0.03);
  const facade = proceduralMaterial('facade', 0.04);
  const iron = proceduralMaterial('metal', 0.02, { metalness: 0.55 });
  const concrete = proceduralMaterial('rock', 0.04);
  const glass = proceduralMaterial('lampGlass', 0, { roughness: 0.15 });
  const litGlass = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.2, emissive: worldUniforms.uSodium.value.clone(), emissiveIntensity: 14 });

  // Sky, and the image-based light it gives every wet surface and pane (the city glow in the puddles).
  const moonDir = new THREE.Vector3(0.25, 0.22, -1).normalize();
  const sky = createCitySky(moonDir, { value: worldUniforms.uSeedOffset.value }, worldUniforms.uTime);
  scene.add(sky);
  {
    const envScene = new THREE.Scene();
    const envSky = createCitySky(moonDir, { value: worldUniforms.uSeedOffset.value }, { value: 0 });
    envScene.add(envSky);
    const pmrem = new THREE.PMREMGenerator(renderer());
    const envRT = pmrem.fromScene(envScene, 0.02, 1, 10000);
    scene.environment = envRT.texture; scene.userData.envRT = envRT; // disposed with the scene (render/dispose)
    scene.environmentIntensity = 1.6;
    pmrem.dispose(); disposeScene(envScene); // the sky it was baked from is not drawn again
  }

  // Lights: a cold moon behind the overcast (back light through the rain), teal sky fill, sodium bounce from below.
  const moon = new THREE.DirectionalLight(new THREE.Color(0.45, 0.8, 0.85), 0.42); // teal, raking the facades' relief
  moon.target.position.set(0, 0, -45);
  moon.position.copy(moon.target.position).addScaledVector(moonDir, 220);
  moon.castShadow = true;
  moon.shadow.mapSize.set(4096, 4096);
  Object.assign(moon.shadow.camera, { left: -70, right: 70, top: 45, bottom: -45, near: 60, far: 420 });
  moon.shadow.bias = -0.0004;
  moon.shadow.normalBias = 0.03;
  scene.add(moon, moon.target);
  scene.add(new THREE.HemisphereLight(new THREE.Color(0.03, 0.06, 0.065), new THREE.Color(0.05, 0.028, 0.01), 0.3));
  const lampLights = Array.from({ length: 4 }, () => { const l = new THREE.PointLight(worldUniforms.uSodium.value, 0, 16, 2); scene.add(l); return l; });

  // The flood: one sheet of water behind the streets, from the embankment to the horizon.
  const mid = (LEVEL_X0 + LEVEL_X1) / 2;
  const water: THREE.Mesh[] = [], tidal: THREE.Mesh[] = [];
  {
    const zs: number[] = [];
    for (let z = -24; z > -2600; z -= 0.6 + (-24 - z) * 0.04) zs.push(z);
    const xs: number[] = [];
    for (let x = LEVEL_X0 - 700; x <= LEVEL_X1 + 700; x += 4) xs.push(x);
    const pos: number[] = [], dep: number[] = [], nrm: number[] = [];
    for (const z of zs) for (const x of xs) { pos.push(x, SEA_Y, z); nrm.push(0, 1, 0); dep.push(z > -45 ? Math.max(0, SEA_Y - ground.groundY(x, z)) : 30); }
    const idx: number[] = [];
    for (let r = 0; r < zs.length - 1; r++) for (let i = 0; i < xs.length - 1; i++) { const a = r * xs.length + i, b = a + 1, c = a + xs.length, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('aDepth', new THREE.Float32BufferAttribute(dep, 1));
    g.setIndex(idx);
    const sea = new THREE.Mesh(g, waterMaterial(1));
    sea.frustumCulled = false; sea.receiveShadow = true;
    water.push(sea);
  }
  // Flooded pits on the play plane: deep channels between roofs and across streets, and wading pools.
  const streetWater = waterMaterial(0.35);
  for (let i = 0; i < LEVEL_CHUNKS; i++) for (const p of level.chunk(i).pits) {
    if (p.water === undefined) continue;
    const xs: number[] = [], zs: number[] = [];
    for (let x = p.x0 - 1.5; x <= p.x1 + 1.5 + 1e-6; x += STEP) xs.push(x);
    for (let z = 5; z >= -9; z -= 0.35) zs.push(z);
    const pos: number[] = [], dep: number[] = [], nrm: number[] = [];
    for (const z of zs) for (const x of xs) { pos.push(x, p.water, z); nrm.push(0, 1, 0); dep.push(p.water - ground.groundY(x, z)); }
    const idx: number[] = [];
    for (let r = 0; r < zs.length - 1; r++) for (let k = 0; k < xs.length - 1; k++) { const a = r * xs.length + k, b = a + 1, c = a + xs.length, d = c + 1; idx.push(a, c, b, b, c, d); }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
    g.setAttribute('aDepth', new THREE.Float32BufferAttribute(dep, 1));
    g.setIndex(idx);
    const m = new THREE.Mesh(g, streetWater);
    m.receiveShadow = true;
    water.push(m); if (p.tidal) tidal.push(m);
  }
  for (const w of water) scene.add(w);

  // Drowned towers on the horizon: static, instanced across the whole level.
  const towers = Array.from({ length: 6 }, () => building(rng, 6 + Math.floor(rng() * 8), 4 + Math.floor(rng() * 6), 14 + Math.floor(rng() * 40), true));
  towers.forEach((t, k) => {
    const n = 90;
    const shellM = new THREE.InstancedMesh(t.shell, facade, n), ironM = new THREE.InstancedMesh(t.iron, iron, n);
    const o = new THREE.Object3D();
    for (let i = 0; i < n; i++) {
      const z = snapTo(-range(rng, 260, 1900), COL), x = snapTo(mid + (rng() - 0.5) * (LEVEL_X1 - LEVEL_X0 + 2600 + -z * 1.2), COL);
      o.position.set(x, snapTo(SEA_Y - 6, FLOOR) - FLOOR * Math.floor(rng() * 3), z); o.updateMatrix();
      shellM.setMatrixAt(i, o.matrix); ironM.setMatrixAt(i, o.matrix);
    }
    for (const m of [shellM, ironM]) { m.frustumCulled = false; m.receiveShadow = false; scene.add(m); }
    void k;
  });

  // Streamed kinds: buildings (near row casting shadows; mid band only receiving), lamps, cables, debris.
  // The gameplay camera is low (18 degree field): a near row of two or three storeys puts its roofline inside the
  // frame, and the mid band rises behind it in steps (low rows first, towers deeper), silhouettes against the sky.
  const near = Array.from({ length: 6 }, () => building(rng, 3 + Math.floor(rng() * 4), 3 + Math.floor(rng() * 3), 2 + Math.floor(rng() * 2), false, true));
  const midB = Array.from({ length: 8 }, (_, i) => building(rng, 3 + Math.floor(rng() * 6), 3 + Math.floor(rng() * 5), i < 4 ? 3 + Math.floor(rng() * 4) : 7 + Math.floor(rng() * 12)));
  const lamp = streetLamp();
  const cables = [cable(10, 0.6, 0.5, false), cable(13, 1.1, -1, false), cable(8, 0.4, 0.8, true), cable(11, 0.8, 0, false, 0.03)];
  const rubbles = Array.from({ length: 4 }, () => rubble(rng));
  const pr = props();
  const bands: Dressing['bands'] = [];
  const band = (key: string, geo: THREE.BufferGeometry, mat: THREE.Material, cap: number, shadows: boolean) => bands.push({ key, geo, mat, cap, shadows });
  near.forEach((b, i) => { band(`near${i}`, b.shell, facade, 24, true); band(`nearIron${i}`, b.iron, iron, 24, true); });
  midB.forEach((b, i) => { band(`mid${i}`, b.shell, facade, 96, false); band(`midIron${i}`, b.iron, iron, 96, false); });
  // A lit doorway: the door stands open on a warm hall. Painted once: frame and threshold, a fanlight with glazing
  // bars, the light brightest at the floor, the dark leaf swung in on its hinge, a stair climbing the back wall. And
  // the hall's light spilling out over the wet pavement (a fan, additive).
  const doorTex = (() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 160; const x = c.getContext('2d')!;
    x.fillStyle = '#000'; x.fillRect(0, 0, 64, 160);
    const g = x.createLinearGradient(0, 30, 0, 160); g.addColorStop(0, '#5a3a18'); g.addColorStop(0.6, '#c88a3c'); g.addColorStop(1, '#ffd08a');
    x.fillStyle = g; x.fillRect(5, 30, 54, 128); // the opening
    x.fillStyle = '#e8b064'; x.fillRect(5, 4, 54, 20); // the fanlight
    x.fillStyle = '#000'; for (const bx of [18, 32, 46]) x.fillRect(bx - 1, 4, 3, 20); x.fillRect(0, 24, 64, 6); // its bars and the transom
    x.fillStyle = '#2a1a0c'; // the stair rising to the right along the back wall
    x.beginPath(); x.moveTo(28, 158); for (let i = 0; i < 8; i++) { x.lineTo(28 + i * 4, 146 - i * 11); x.lineTo(32 + i * 4, 146 - i * 11); } x.lineTo(59, 58); x.lineTo(59, 158); x.fill();
    x.fillStyle = '#120a04'; x.fillRect(5, 30, 17, 128); // the leaf, open inward
    x.fillStyle = '#7a5428'; x.fillRect(21, 30, 2, 128); // light on its edge
    x.fillStyle = '#000'; x.fillRect(0, 0, 5, 160); x.fillRect(59, 0, 5, 160); x.fillRect(0, 0, 64, 4); // the frame
    x.fillStyle = '#ffe0a8'; x.fillRect(5, 156, 54, 4); // the threshold, lit
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const doorLit = new THREE.MeshBasicMaterial({ map: doorTex, color: new THREE.Color(1.6, 1.4, 1.2), toneMapped: false });
  // A street door for a block whose own doorway lies a storey below the pavement: a stone surround (jambs, lintel,
  // step) set into the wall at street level, so the lit hall sits in a frame.
  band('doorFrame', clean(mergeGeometries([new THREE.BoxGeometry(0.16, 3.0, 0.3).translate(-0.06, 1.5, 0.36), new THREE.BoxGeometry(0.16, 3.0, 0.3).translate(1.31, 1.5, 0.36),
    new THREE.BoxGeometry(1.6, 0.22, 0.34).translate(0.625, 3.0, 0.38), new THREE.BoxGeometry(1.5, 0.08, 0.5).translate(0.625, 0.04, 0.55)])!), iron, 24, true);
  band('doorLight', new THREE.PlaneGeometry(1.25, 2.9).translate(0.625, 1.45, 0.42), doorLit, 24, false);
  const spillTex = (() => {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64; const x = c.getContext('2d')!;
    const g = x.createLinearGradient(0, 0, 0, 64); g.addColorStop(0, 'rgba(255,190,110,1)'); g.addColorStop(1, 'rgba(255,190,110,0)');
    x.fillStyle = g; x.beginPath(); x.moveTo(20, 0); x.lineTo(44, 0); x.lineTo(64, 64); x.lineTo(0, 64); x.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
  })();
  const spill = new THREE.MeshBasicMaterial({ map: spillTex, color: new THREE.Color(2.4, 1.8, 1.1), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  band('doorSpill', new THREE.PlaneGeometry(2.4, 2.6).rotateX(-Math.PI / 2).translate(0.625, 0.08, 1.75), spill, 24, false);
  band('streetLamp', lamp.post, iron, 24, true);
  band('streetLamp:2', lamp.lens, glass, 24, false);
  band('bgLamp', lamp.post, iron, 48, false);
  band('bgLamp:2', lamp.lens, litGlass, 48, false);
  cables.forEach((g, i) => band(`cable${i}`, g, iron, 64, false));
  rubbles.forEach((g, i) => band(`rubble${i}`, g, concrete, 160, false));
  for (const [k, g] of Object.entries(pr)) band(k, g, k === 'slab' ? concrete : iron, 48, k === 'slab');
  const nN = near.length, nM = midB.length;

  // The mid band's plan: rows of blocks laid from a fixed origin, so the same seed gives the same street whichever
  // chunks are streamed and a block that starts in one chunk is drawn in full into the next.
  const MID_ROWS = [-34, -48, -64, -84, -108, -138, -172, -212];
  const hash01 = (x: number, z0: number, salt: number) => {
    let v = Math.imul((Math.round(x * 10) | 0) ^ Math.imul(z0 | 0, 73856093) ^ Math.imul(seed, 2654435761) ^ salt, 0x85ebca6b);
    v ^= v >>> 13; v = Math.imul(v, 0xc2b2ae35); v ^= v >>> 16;
    return (v >>> 0) / 4294967296;
  };
  const MAX_W = Math.max(...midB.map((b) => b.w));
  const midPlan = new Map<number, { x: number; z: number; k: number }[]>();
  for (const z0 of MID_ROWS) {
    const plan: { x: number; z: number; k: number }[] = [];
    for (let x = snapTo(LEVEL_X0 - 600 - MAX_W, COL); x < LEVEL_X1 + 600;) {
      const r = hash01(x, z0, 1);
      if (r < 0.3) { x += COL * (1 + Math.floor(hash01(x, z0, 3) * 3)); continue; }
      const k = (z0 > -70 ? 0 : 4) + Math.floor(hash01(x, z0, 2) * 4), b = midB[k];
      plan.push({ x, z: snapTo(z0 - hash01(x, z0, 4) * 8, COL), k });
      x += b.w + COL * Math.floor(hash01(x, z0, 3) * 3);
    }
    midPlan.set(z0, plan);
  }
  const dressing: Dressing = {
    ground: asphalt, blocks: facade, bands,
    blockGeometry: (boxes, groundY) => cityBlocks(boxes, groundY),
    *near(d, { rng, ground: g, put, blocked, stumps }) {
      // A broken row of facades behind the pavement, with alleys between, fronts on the 2.4 m grid.
      for (let x = snapTo(d.x0, COL); x < d.x1;) {
        const k = Math.floor(rng() * nN), b = near[k];
        if (rng() < 0.25) { x += COL * (1 + Math.floor(rng() * 2)); continue; } // alley
        const z = -COL * (5 + Math.floor(rng() * 3));
        let gy = Infinity; for (let u = x; u <= x + b.w; u += 1.2) gy = Math.min(gy, g.groundY(u, z));
        put(`near${k}`, { x, y: Math.floor(gy / FLOOR) * FLOOR, z, s: 1, ry: 0 });
        put(`nearIron${k}`, { x, y: Math.floor(gy / FLOOR) * FLOOR, z, s: 1, ry: 0 });
        // Most doors lit (by place, not the stream's rng: the street's layout stays as it was).
        if (b.door !== undefined && Math.sin(x * 12.9898) * 43758.5 % 1 > -0.4) {
          // In the door's own frame at the block's footing. A footing sunk below the pavement gets a street door in its
          // own stone surround instead (a hall painted over bare wall read as a sticker).
          const dx = x + b.door, fy = Math.floor(gy / FLOOR) * FLOOR, street = g.groundY(dx + 0.6, z + 0.5);
          const sunk = street - fy >= 0.4, dy = sunk ? street - 0.02 : fy;
          if (sunk) put('doorFrame', { x: dx, y: dy, z, s: 1, ry: 0 });
          put('doorLight', { x: dx, y: dy, z, s: 1, ry: 0 });
          put('doorSpill', { x: dx, y: g.groundY(dx + 0.6, z + 1.5), z, s: 1, ry: 0 });
        }
        x += b.w + COL * Math.floor(rng() * 2);
      }
      yield;
      // Lit lamps down the far pavement (always burning: the district's last power), feeding the light pool.
      for (let x = d.x0 + rng() * 10; x < d.x1; x += range(rng, 11, 18)) {
        const z = -range(rng, 4.6, 5.6), y = g.groundY(x, z), ry = Math.PI * (rng() < 0.5 ? 0.5 : -0.5) + range(rng, -0.3, 0.3);
        if (rng() < 0.45) continue;
        put('bgLamp', { x, y, z, s: 1, ry }); put('bgLamp:2', { x, y, z, s: 1, ry });
        stumps.push(lampHead(x, y, z, ry, new THREE.Vector3()));
      }
      // Cables strung across the street high up, and a few in front of the lens (out of focus).
      for (let x = d.x0 + rng() * 8; x < d.x1; x += range(rng, 6, 12)) {
        const z = -range(rng, 2, 9), y = g.groundY(x, z) + range(rng, 5.5, 8.5);
        put(`cable${Math.floor(rng() * cables.length)}`, { x, y, z, s: range(rng, 0.9, 1.3), ry: range(rng, -0.5, 0.5) });
      }
      if (rng() < 0.6) { const x = range(rng, d.x0, d.x1), z = range(rng, 6, 10); put(`cable${Math.floor(rng() * cables.length)}`, { x, y: g.groundY(x, 0) + range(rng, 3.4, 4.6), z, s: range(rng, 1.2, 1.8), ry: range(rng, -0.25, 0.25) }); }
      yield;
      // Debris, barrels, bollards, signs, a fallen slab; a railing along the pavement kerb.
      for (let k = 0; k < 26; k++) {
        const z = range(rng, 3.5, -22), x = range(rng, d.x0, d.x1);
        if ((z > -2.2 && z < 2.2) || blocked(x, z, 0.6)) continue;
        const r = rng(), y = g.groundY(x, z);
        if (r < 0.55) { const s = range(rng, 0.2, 0.9); put(`rubble${k % rubbles.length}`, { x, y: y - s * 0.15, z, s, ry: rng() * 6.28, tilt: range(rng, -0.25, 0.25) }); }
        else if (r < 0.7) put('barrel', { x, y: y - 0.05, z, s: 1, ry: rng() * 6.28, tilt: rng() < 0.3 ? range(rng, -0.2, 0.2) : 0, lie: rng() < 0.2 ? Math.PI / 2 : 0 });
        else if (r < 0.82) put('bollard', { x, y, z, s: 1, ry: 0, tilt: range(rng, -0.12, 0.12) });
        else if (r < 0.9 && z < -3) put('sign', { x, y, z, s: 1, ry: rng() * 6.28, tilt: range(rng, -0.15, 0.15) });
        else if (z < -4) put('slab', { x, y, z, s: range(rng, 0.7, 1.1), ry: range(rng, -0.6, 0.6) });
      }
      for (let x = snapTo(d.x0, 4.8); x < d.x1; x += 4.8) if (rng() < 0.4 && !blocked(x, -3.6, 1)) put('rail', { x, y: g.groundY(x + 2.4, -3.6) - 0.05, z: -3.6, s: 1, ry: 0, tilt: range(rng, -0.05, 0.05) });
    },
    *mid(d, { ground: g, put }) {
      // Streets of buildings receding into the rain: the plan is global (midPlan), so a building belongs to the chunk
      // its start falls in and is drawn whole across the border.
      for (const plan of midPlan.values()) {
        for (const p of plan) if (p.x >= d.x0 && p.x < d.x1) {
          const y = Math.floor(Math.min(g.groundY(p.x, p.z), SEA_Y) / FLOOR) * FLOOR;
          put(`mid${p.k}`, { x: p.x, y, z: p.z, s: 1, ry: 0 }); put(`midIron${p.k}`, { x: p.x, y, z: p.z, s: 1, ry: 0 });
        }
        yield;
      }
    },
  };

  const player = new Player(seed, ground);
  player.updateMatrices();
  scene.add(player.group);
  return { scene, camera, moon, player, ground, level, dressing, stone: concrete, water, tidal, lampLights };
}

// The renderer used to prefilter the environment: the page's own (main.ts creates it before the world).
let rendererRef: THREE.WebGLRenderer | undefined;
export function setCityRenderer(r: THREE.WebGLRenderer): void { rendererRef = r; }
function renderer(): THREE.WebGLRenderer { if (!rendererRef) throw new Error('setCityRenderer first'); return rendererRef; }

/** Level blocks as buildings: walls and steps are building masses on the grid's storey height with a pavement-coloured
 * top flush with the collision box; ceilings and overhangs are floor slabs with beams under them, kept behind the
 * figure's plane where it walks beneath them. Honest faces: tops exact, sides exact at the front. */
function* cityBlocks(boxes: Box[], groundY: (x: number, z: number) => number): Generator<void, THREE.BufferGeometry | undefined> {
  if (!boxes.length) return undefined;
  const parts: THREE.BufferGeometry[] = [];
  for (const b of boxes) {
    const x0 = b.cx - b.hx, x1 = b.cx + b.hx, y0 = b.cy - b.hy, y1 = b.cy + b.hy;
    if (b.kind === 'ceiling' || b.kind === 'overhang') {
      const back = b.kind === 'ceiling' ? -7 : -5;
      parts.push(boxAt(x0, x1, y0, y1, back, -0.55));
      // Beams under the slab and a back wall down to the floor (an interior).
      for (let x = x0 + 0.6; x < x1 - 0.3; x += 2.4) parts.push(boxAt(x - 0.12, x + 0.12, y0 - 0.32, y0, back, -0.7));
      if (b.kind === 'ceiling') parts.push(boxAt(x0, x1, Math.min(groundY(x0, back), groundY(x1, back)) - 1, y0, back - 0.4, back));
      // Columns at the ends.
      for (const x of [x0 + 0.25, x1 - 0.25]) parts.push(boxAt(x - 0.22, x + 0.22, groundY(x, -1.5) - 0.5, y0, -2.2, -1.75));
    } else {
      const own = shapeOf(b, 'city', groundY, Math.round(b.cx * 100));
      if (own) { for (const g of own) parts.push(clean(g)); yield; continue; }
      if (b.kind === 'perch') { // a balcony slab on two posts, all behind the figure but its walkable edge
        parts.push(boxAt(x0, x1, y0, y1, -2.4, 0.55));
        for (const x of [x0 + 0.2, x1 - 0.2]) parts.push(boxAt(x - 0.09, x + 0.09, groundY(x, -2.2) - 0.5, y0, -2.35, -2.15));
        yield; continue;
      }
      const front = 0.7, back = b.kind === 'end' ? -12 : -6;
      parts.push(boxAt(x0, x1, y0, y1, back, front));
      // A cornice on the back part of the roof only (the front edge stays exact), and a parapet at the back.
      parts.push(boxAt(x0 - 0.12, x1 + 0.12, y1 - 0.35, y1 - 0.1, back - 0.12, back + 2.5));
      parts.push(boxAt(x0, x1, y1, y1 + 0.8, back, back + 0.3));
    }
    yield;
  }
  return merge(parts);
}

/** City particles and lights: rain in a volume around the camera (it splashes where it strikes), drops in front of the
 * lens, the light pool on the nearest lit lamps (district lamps and relit landmarks). Call update() every frame. */
export function cityFx(fx: Particles, world: City, stream: LevelStream, relit: Set<string>): { update(camX: number, camY: number): void } {
  const amount = fx.capacity >= 150_000 ? 1 : fx.capacity >= 50_000 ? 0.45 : 0.18;
  const rainLife = 2.4;
  const rain = fx.emitter('rain', spawnParams({ bx: 18, by: 1.5, z: -3, bz: 14, vx: -1.2, vy: -8.5, velSpread: 0.25, brightness: 1, life: rainLife, size: 0.0022 }), (42000 * amount) / rainLife, 60);
  const emitters: [Emitter, number][] = [[rain, 11]];
  const heads: { p: THREE.Vector3; d: number; k: number }[] = [];
  const tmp = new THREE.Vector3();
  const place = (camX: number, camY: number) => {
    for (const [e, dy] of emitters) { e.p.x = camX; e.p.y = camY + dy; }
    // Light pool: district lamps (always lit) and relit street lamps, nearest first.
    heads.length = 0;
    for (const p of stream.stumps) heads.push({ p, d: Math.abs(p.x - camX), k: 0.75 });
    for (const l of stream.landmarks.values()) if (relit.has(l.id)) heads.push({ p: lampHead(l.x, l.y, l.z, l.ry, new THREE.Vector3()), d: Math.abs(l.x - camX) - 6, k: 1 });
    heads.sort((a, b) => a.d - b.d);
    world.lampLights.forEach((L, i) => {
      const h = heads[i], u = worldUniforms.uLamps.value[i];
      if (!h || h.d > 36) { L.intensity = 0; u.w = 0; return; }
      const fade = THREE.MathUtils.smoothstep(36 - h.d, 0, 8);
      L.position.copy(h.p).add(tmp.set(0, -0.25, 0));
      L.intensity = 110 * h.k * fade;
      u.set(h.p.x, h.p.y - 0.2, h.p.z, 2.6 * h.k * fade);
    });
  };
  place(world.camera.position.x, world.camera.position.y);
  for (const [e] of emitters) fx.burst(e.type, Math.round(e.rate * e.p.life), { ...e.p, randomAge: true });
  return { update: place };
}

export type { ChunkData, Landmark };
