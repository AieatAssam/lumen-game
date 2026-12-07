import * as THREE from 'three';
import { fbm2, valueNoise2D } from '../rng';

/** Play-strip extent and the Milestone 2 level dressing (wall and ledge). Physics and meshes both read this. */
export const LEVEL = { x0: -60, x1: 190, wallX: 70, wallH: 4.2, ledgeX0: 100, ledgeX1: 112, ledgeH: 2.2 };

export interface Ground {
  /** The play plane's 1D height function. Collision (Milestone 2) must read this same function. */
  height: (x: number) => number;
  /** Ground surface everywhere: equals height(x) on the play strip, roughens and rises behind it. */
  groundY: (x: number, z: number) => number;
  geometry: THREE.BufferGeometry;
}

export function makeGround(seed: number): Ground {
  const n = valueNoise2D(seed ^ 0x51ed);
  const n2 = valueNoise2D(seed ^ 0x7a11);
  const height = (x: number) => fbm2(n, x * 0.045, 0.5, 4) * 3.2 + fbm2(n, x * 0.4, 9.5, 2) * 0.25;
  const groundY = (x: number, z: number) => {
    const back = Math.max(0, -z - 1.5); // 0 on the play strip
    const front = Math.max(0, z - 2.5);
    const rough = fbm2(n2, x * 0.12, z * 0.12, 5);
    const blend = Math.min(1, back / 6);
    let y = height(x) * (1 - blend * 0.6) + rough * (0.3 + Math.min(back, 25) * 0.09) * Math.min(1, back / 2 + 0.15);
    y += back * 0.03 + 0.04 * Math.min(Math.max(back - 25, 0), 35); // rise to a plateau behind
    const hills = THREE.MathUtils.smoothstep(back, 80, 500);
    y += hills * (fbm2(n2, x * 0.004 + 50, z * 0.004, 4) * 18 + 4);
    y -= front * front * 0.04; // falls away towards the camera
    return y;
  };

  // Frustum-shaped grid: dense rows near the play plane, wider and sparser into the distance.
  const zs: number[] = [];
  for (let z = 14; z > -2; z -= 0.25) zs.push(z);
  for (let z = -2; z > -1500; z -= 0.25 + (-2 - z) * 0.03) zs.push(z);
  const nx = 880;
  const pos: number[] = [];
  for (const z of zs) {
    const back = Math.max(0, -z) * 0.45;
    const xa = LEVEL.x0 - 40 - back, xb = LEVEL.x1 + 40 + back;
    for (let i = 0; i <= nx; i++) {
      const x = xa + ((xb - xa) * i) / nx;
      pos.push(x, groundY(x, z), z);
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
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geometry.setIndex(idx);
  geometry.computeVertexNormals();
  return { height, groundY, geometry };
}
