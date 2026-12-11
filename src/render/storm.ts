// The storm peaks' sky and lightning.
//
// Sky: a low slate overcast torn by the wind, storm cells towering on the horizon (dark anvils with lit rims), and
// the flash: every strike lights the deck from inside, brightest toward the bolt, a little everywhere.
// Lightning: a scheduler of strikes (seeded, on the world clock, so a seed and a time give the same storm), each a
// procedural branching bolt (midpoint displacement, forks) drawn as camera-facing HDR ribbons, flickering through
// two to four return strokes. A strike drives the key light (the "moon": it lights every depth band, the fog and the
// particles through the volumetric pass), the sky and the ambient for an instant, and reports its distance so the
// thunder can follow at the speed of sound.
import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';
import { mulberry32, range, type Rng } from '../rng';

export const flashUniforms = {
  /** 0..~2: how strongly the sky is lit by the current strike. */
  uFlash: { value: 0 },
  /** Direction from the camera to the strike. */
  uFlashDir: { value: new THREE.Vector3(0, 0.2, -1) },
};

export function createPeaksSky(seedOffset: { value: THREE.Vector3 }, time: { value: number }): THREE.Mesh {
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    depthWrite: true,
    uniforms: { uSeedOffset: seedOffset, uTime: time, ...flashUniforms },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = (modelMatrix * vec4(position, 1.0)).xyz - cameraPosition;
        gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${noiseGLSL}
      uniform vec3 uSeedOffset, uFlashDir;
      uniform float uTime, uFlash;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float h = d.y;
        float az = atan(d.x, -d.z);
        vec3 zen = vec3(0.009, 0.011, 0.016);
        vec3 hor = vec3(0.035, 0.04, 0.05);
        vec3 col = mix(hor, zen, smoothstep(-0.03, 0.4, h));
        float cf = max(0.0, dot(d, uFlashDir));
        float flashNear = exp((cf - 1.0) * 9.0), flashWide = exp((cf - 1.0) * 1.6);
        vec3 fc = vec3(0.75, 0.82, 1.0);
        // Storm cells on the horizon: towering domes of cloud whose tops spread into anvils.
        float cellN = fbm(vec3(az * 1.7, 0.0, 3.0) + uSeedOffset, 3);
        float top = 0.04 + 0.2 * smoothstep(-0.1, 0.7, cellN) + 0.03 * fbm(vec3(az * 9.0, 1.0, 5.0), 2);
        float inCell = (1.0 - smoothstep(top - 0.02, top + 0.01, h)) * smoothstep(-0.1, 0.0, h);
        float billow = fbm(vec3(az * 6.0, h * 14.0, 2.0 + uTime * 0.01) + uSeedOffset, 4);
        vec3 cellC = vec3(0.006, 0.007, 0.0095) * (0.7 + 0.6 * billow);
        cellC += vec3(0.02, 0.024, 0.032) * smoothstep(top - 0.05, top, h) * (0.5 + billow); // rims lit by the sky above
        col = mix(col, cellC, inCell * 0.9);
        // The deck: torn, fast, layered.
        if (h > -0.05) {
          vec2 uv = d.xz / (h + 0.1) * 1.2 + uSeedOffset.xy + vec2(uTime * 0.03, uTime * 0.004);
          float c = fbm(vec3(uv * 0.55, 2.0), 6);
          float c2 = fbm(vec3(uv * 2.4 + vec2(uTime * 0.05, 0.0), 5.0), 3);
          float cov = smoothstep(-0.5, 0.3, c + 0.3 * c2);
          float thin = 1.0 - smoothstep(-0.2, 0.55, c);
          // Dense cores darker, torn breaks paler (the moon behind the deck), billow undersides shaded by the finer layer:
          // the deck read as one flat dark field over every mid-level frame.
          float under = smoothstep(0.1, 0.6, c2) * smoothstep(-0.2, 0.4, c);
          vec3 base = vec3(0.011, 0.013, 0.018) * (0.5 + 0.8 * c2) * (1.0 - 0.45 * under) + vec3(0.06, 0.068, 0.088) * pow(thin, 1.6) * (0.7 + 0.5 * c2);
          col = mix(col, base, cov * 0.94 * smoothstep(-0.05, 0.06, h) * (1.0 - inCell * 0.6));
          // Lit from inside: dense cloud glows, thin cloud passes the light.
          col += fc * uFlash * (0.25 * flashNear * (0.4 + 1.2 * smoothstep(-0.3, 0.6, c)) + 0.035 * flashWide * (0.5 + c2)) * cov;
        }
        col += fc * uFlash * inCell * (0.14 * flashNear * (0.6 + billow) + 0.02 * flashWide);
        col += fc * uFlash * 0.01;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(4800, 64, 32), mat);
  sky.frustumCulled = false;
  sky.renderOrder = -1;
  return sky;
}

const MAX_SEG = 420;

/** One strike: where, how far, its return strokes, and whether it shows a bolt (else a flash inside the cloud). */
interface Strike { t0: number; x: number; z: number; dist: number; strokes: number[]; bolt: boolean; heard: boolean }

/** Strikes, their bolts and the light they throw. Call update(t) every frame with the world clock. */
export class Lightning {
  readonly mesh: THREE.Mesh;
  private readonly mat: THREE.MeshBasicMaterial;
  private readonly pos = new Float32Array(MAX_SEG * 4 * 3);
  private readonly bright = new Float32Array(MAX_SEG * 4);
  private nSeg = 0;
  private rng: Rng;
  private next = 0.8;
  private cur: Strike | null = null;
  /** Current flash, 0..~2 (the key light, the sky and the fog read it). */
  flash = 0;
  /** Where the current strike is (world). */
  readonly at = new THREE.Vector3();
  /** Called once per strike when it lands: its distance (m) and whether it showed a bolt. */
  onStrike?: (dist: number, bolt: boolean) => void;
  /** Debug and captures: strike at this time exactly (seconds), nearby. */
  forceAt = -1;

  constructor(seed: number, private readonly camera: THREE.PerspectiveCamera, private readonly groundAt: (x: number, z: number) => number) {
    this.rng = mulberry32(seed ^ 0x11647);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3));
    g.setAttribute('b', new THREE.BufferAttribute(this.bright, 1));
    const idx = new Uint32Array(MAX_SEG * 6);
    for (let i = 0; i < MAX_SEG; i++) idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 1, i * 4 + 3, i * 4 + 2], i * 6);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    this.mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.8, 0.88, 1.0), transparent: true, blending: THREE.AdditiveBlending, depthWrite: true, fog: false, side: THREE.DoubleSide }); // depth: the fog pass treats it as 260 m+ away, not as sky
    this.mat.onBeforeCompile = (sh) => {
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float b;\nvarying float vB;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvB = b;');
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vB;').replace('vec4 diffuseColor = vec4( diffuse, opacity );', 'vec4 diffuseColor = vec4( diffuse * vB, 1.0 );');
    };
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
  }

  /** Builds a bolt from (x, top) down to the ground at depth z: a jagged main channel and forks. */
  private build(x: number, z: number, dist: number): void {
    const r = this.rng, top = 260 + dist * 0.12, bottom = this.groundAt(x, z) - 2;
    const width = Math.max(0.2, dist * 0.0012); // wide enough to survive the depth of field's blur at that distance
    const segs: number[][] = []; // x0, y0, x1, y1, width, brightness
    const channel = (ax: number, ay: number, bx: number, by: number, w: number, b: number, depth: number) => {
      const pts: [number, number][] = [[ax, ay], [bx, by]];
      let rough = Math.hypot(bx - ax, by - ay) * 0.16;
      for (let level = 0; level < 7; level++) {
        for (let i = pts.length - 1; i > 0; i--) {
          const [x0, y0] = pts[i - 1], [x1, y1] = pts[i];
          pts.splice(i, 0, [(x0 + x1) / 2 + (r() - 0.5) * rough, (y0 + y1) / 2 + (r() - 0.5) * rough * 0.4]);
        }
        rough *= 0.62; // fractal: a jag at every scale
      }
      for (let i = 1; i < pts.length; i++) segs.push([pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], w * (1 - 0.4 * i / pts.length), b]);
      // Forks after the channel itself, so a capped budget never cuts the main channel short.
      for (let i = 1; i < pts.length; i++) {
        if (depth < 2 && segs.length < MAX_SEG - 80 && r() < (depth === 0 ? 0.16 : 0.08)) {
          const len = (by - ay) * range(r, 0.12, 0.35) * (depth === 0 ? 1 : 0.5), dir = r() < 0.5 ? -1 : 1;
          channel(pts[i][0], pts[i][1], pts[i][0] + dir * Math.abs(len) * range(r, 0.3, 0.9), pts[i][1] + len, w * 0.6, b * 0.3, depth + 1);
        }
      }
    };
    channel(x + range(r, -40, 40) * (dist / 600), top, x, bottom, width, 1, 0);
    this.nSeg = Math.min(MAX_SEG, segs.length);
    for (let i = 0; i < this.nSeg; i++) {
      const [x0, y0, x1, y1, w, b] = segs[i];
      const dx = x1 - x0, dy = y1 - y0, l = Math.hypot(dx, dy) || 1, nx = (-dy / l) * w, ny = (dx / l) * w;
      this.pos.set([x0 - nx, y0 - ny, z, x0 + nx, y0 + ny, z, x1 - nx, y1 - ny, z, x1 + nx, y1 + ny, z], i * 12);
      this.bright.fill(b, i * 4, i * 4 + 4);
    }
    const g = this.mesh.geometry;
    (g.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (g.attributes.b as THREE.BufferAttribute).needsUpdate = true;
    g.setDrawRange(0, this.nSeg * 6);
  }

  update(t: number): void {
    const r = this.rng;
    if (this.forceAt >= 0 && t >= this.forceAt && (!this.cur || this.cur.t0 < this.forceAt)) { this.next = t; }
    if (t >= this.next) {
      const forced = this.forceAt >= 0 && Math.abs(t - this.forceAt) < 0.1;
      const dist = forced ? 260 : r() < 0.25 ? range(r, 160, 420) : range(r, 450, 2600);
      const side = forced ? range(r, -0.3, 0.3) : range(r, -0.55, 0.55);
      const z = this.camera.position.z - dist, x = this.camera.position.x + side * dist * 0.5;
      const n = 2 + Math.floor(r() * 3), strokes: number[] = [];
      let s = 0;
      for (let i = 0; i < n; i++) { strokes.push(s); s += range(r, 0.04, 0.12); }
      this.cur = { t0: t, x, z, dist, strokes, bolt: forced || r() < 0.6, heard: false };
      if (this.cur.bolt) this.build(x, z, dist);
      this.at.set(x, 200, z);
      this.next = t + (r() < 0.3 ? range(r, 0.6, 1.6) : range(r, 2.2, 6.5));
    }
    const c = this.cur;
    if (!c) { this.flash = 0; this.mesh.visible = false; return; }
    const a = t - c.t0;
    let f = 0;
    for (let i = 0; i < c.strokes.length; i++) { const u = a - c.strokes[i]; if (u >= 0) f = Math.max(f, (i === 0 ? 1 : 0.75) * Math.exp(-u / 0.045)); }
    f += 0.15 * Math.exp(-a / 0.35) * (a >= 0 ? 1 : 0); // the afterglow in the cloud
    const k = 1.6 * Math.min(1, 700 / c.dist) + 0.25; // near strikes light the world harder
    this.flash = f * k;
    if (!c.heard && a >= 0) { c.heard = true; this.onStrike?.(c.dist, c.bolt); }
    this.mesh.visible = c.bolt && f > 0.02;
    this.mat.color.setRGB(0.8, 0.88, 1.0).multiplyScalar(f * 90 * (0.6 + 0.4 * Math.min(1, c.dist / 500)));
    if (a > 1.5) this.cur = null;
    flashUniforms.uFlash.value = this.flash;
    flashUniforms.uFlashDir.value.set(c.x - this.camera.position.x, 220, c.z - this.camera.position.z).normalize();
  }
}
