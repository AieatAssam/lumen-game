import * as THREE from 'three';

// Arc bolts: each bolt is a jagged path by midpoint displacement (with a few short twigs), drawn as two camera-facing
// ribbons on the play plane, a thin white-hot core and a wide blue glow, in one additive draw that bloom picks up.
// The paths re-jitter a few times over the bolt's short life (flicker). Two point lights, always in the scene (the
// light count never changes), flash at the first strikes and die with the bolts.

const LIFE = 0.24, PTS = 33, MAX = 16, TWIGS = 3, TWIG_PTS = 7;
const VERTS = MAX * (2 * PTS + TWIGS * TWIG_PTS + 12) * 2; // points × 2 sides × 2 ribbons

export class ArcBolts {
  readonly mesh: THREE.Mesh;
  readonly lights: THREE.PointLight[];
  private readonly pos = new Float32Array(VERTS * 3);
  private readonly col = new Float32Array(VERTS * 3);
  private readonly geo = new THREE.BufferGeometry();
  private segs: [number, number, number, number][] = [];
  private t = LIFE; private jitterT = 0;
  private seed = 1;

  constructor(scene: THREE.Scene) {
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let q = 0; q < VERTS / 2 - 1; q++) { const a = q * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    this.geo.setIndex(idx);
    this.geo.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(this.geo, new THREE.MeshBasicMaterial({ vertexColors: true, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.lights = [0, 1].map(() => new THREE.PointLight(0x9fd4ff, 0, 9, 2));
    scene.add(this.mesh, ...this.lights);
  }

  private rnd(): number { this.seed = (this.seed * 16807) % 2147483647; return this.seed / 2147483647; }

  /** Fires bolts along segments (x0, y0) -> (x1, y1). */
  fire(segs: [number, number, number, number][]): void {
    this.segs = segs.slice(0, MAX); this.t = 0; this.jitterT = 0;
    this.lights.forEach((l, i) => { const s = this.segs[Math.min(i, this.segs.length - 1)]; if (s) l.position.set(s[2], s[3], 0.6); });
    this.build();
  }

  private build(): void {
    let v = 0;
    const path: number[] = [];
    const ribbon = (p: number[], w: number, c: [number, number, number]) => {
      const n = p.length / 2;
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1);
        let tx = p[b * 2] - p[a * 2], ty = p[b * 2 + 1] - p[a * 2 + 1];
        const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
        const taper = w * (0.35 + 0.65 * Math.sin(Math.PI * Math.min(1, (i + 0.5) / n))) ;
        for (let rep = i === 0 ? 2 : 1; rep > 0; rep--) for (const sd of [-1, 1]) { // the first pair twice, black: joins to the previous strip stay unlit
          if (v >= VERTS) return;
          this.pos.set([p[i * 2] - ty * taper * sd, p[i * 2 + 1] + tx * taper * sd, 0.3], v * 3);
          if (rep === 2) this.col.fill(0, v * 3, v * 3 + 3); else this.col.set(c, v * 3);
          v++;
        }
      }
      // The join to the next strip: the last pair again, black.
      if (v + 2 <= VERTS) { this.pos.copyWithin(v * 3, (v - 2) * 3, v * 3); this.col.fill(0, v * 3, (v + 2) * 3); v += 2; }
    };
    for (const [x0, y0, x1, y1] of this.segs) {
      // Midpoint displacement: offsets perpendicular to the bolt, halving each level.
      const len = Math.hypot(x1 - x0, y1 - y0), nx = -(y1 - y0) / (len || 1), ny = (x1 - x0) / (len || 1);
      const off = new Float32Array(PTS);
      for (let step = (PTS - 1) / 2, amp = len * 0.13; step >= 1; step /= 2, amp *= 0.7) // slow decay: jags at every scale, not a smooth wave
        for (let i = step; i < PTS - 1; i += step * 2) off[i] = (off[i - step] + off[i + step]) / 2 + (this.rnd() - 0.5) * 2 * amp;
      path.length = 0;
      for (let i = 0; i < PTS; i++) { const t = i / (PTS - 1); path.push(x0 + (x1 - x0) * t + nx * off[i], y0 + (y1 - y0) * t + ny * off[i]); }
      ribbon(path, 0.16, [0.25, 0.55, 1.4]);
      ribbon(path, 0.035, [3.2, 4.2, 6.5]);
      for (let k = 0; k < TWIGS; k++) { // short forks off the main path
        const i = 4 + Math.floor(this.rnd() * (PTS - 8)), tw: number[] = [];
        let x = path[i * 2], y = path[i * 2 + 1], ang = Math.atan2(y1 - y0, x1 - x0) + (this.rnd() - 0.5) * 2.2;
        for (let j = 0; j < TWIG_PTS; j++) { tw.push(x, y); ang += (this.rnd() - 0.5) * 1.2; x += Math.cos(ang) * len * 0.035; y += Math.sin(ang) * len * 0.035; }
        ribbon(tw, 0.02, [1.6, 2.4, 4.5]);
      }
    }
    (this.geo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.attributes.color as THREE.BufferAttribute).needsUpdate = true;
    this.geo.setDrawRange(0, Math.max(0, (v / 2 - 1) * 6));
  }

  update(dt: number): void {
    if (this.t >= LIFE) { this.mesh.visible = false; for (const l of this.lights) l.intensity = 0; return; }
    this.t += dt; this.jitterT += dt;
    if (this.jitterT > 0.05) { this.jitterT = 0; this.build(); }
    const k = Math.max(0, 1 - this.t / LIFE);
    this.mesh.visible = true;
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = k * (0.75 + 0.25 * Math.sin(this.t * 120));
    this.lights.forEach((l, i) => { l.intensity = i < this.segs.length ? 60 * k * k : 0; });
  }
}
