// Telegraphs: every live damaging zone drawn as geometry, on every tier and without float render targets (the particle
// system may be off): a hot strip on the floor and a soft column up to the zone's height. Particles stay decoration.
import * as THREE from 'three';
import type { Zone } from '../game/hazards';

const vert = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
// Column: brightest at the floor and the edges, fading up; uK: overall strength (flashes fade with it).
const frag = /* glsl */ `uniform vec3 uColor; uniform float uK; uniform float uTime; varying vec2 vUv;
  void main() {
    float edge = smoothstep(0.35, 0.5, abs(vUv.x - 0.5)), up = pow(1.0 - vUv.y, 2.2);
    float a = uK * (0.10 + 0.35 * edge + 0.55 * up) * (0.85 + 0.15 * sin(uTime * 14.0));
    gl_FragColor = vec4(uColor * a, a);
  }`;

interface Slot { col: THREE.Mesh; strip: THREE.Mesh; mat: THREE.ShaderMaterial }
export class Telegraphs {
  private readonly slots: Slot[] = [];
  private readonly flashes: { z: Zone; floor: number; t: number; life: number }[] = [];
  private time = 0;
  /** For checks: zones drawn this frame, in world units (x0, x1, floor, top). */
  readonly drawn: { x0: number; x1: number; y0: number; y1: number }[] = [];
  constructor(private readonly scene: THREE.Scene) {}

  private slot(i: number): Slot {
    if (this.slots[i]) return this.slots[i];
    const mat = new THREE.ShaderMaterial({ vertexShader: vert, fragmentShader: frag, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uColor: { value: new THREE.Color(1.0, 0.32, 0.08) }, uK: { value: 1 }, uTime: { value: 0 } } });
    const col = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0), mat);
    const strip = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat);
    col.renderOrder = strip.renderOrder = 2; col.frustumCulled = strip.frustumCulled = false;
    col.userData.telegraph = strip.userData.telegraph = true;
    this.scene.add(col, strip);
    return (this.slots[i] = { col, strip, mat });
  }

  /** A one-tick hitbox (a strider's discharge): shown for `life` seconds from now. */
  flash(z: Zone, floor: number, life = 0.35): void { this.flashes.push({ z, floor, t: 0, life }); }

  update(dt: number, zones: Zone[], floor: number): void {
    this.time += dt;
    for (const f of this.flashes) f.t += dt;
    for (let i = this.flashes.length - 1; i >= 0; i--) if (this.flashes[i].t > this.flashes[i].life) this.flashes.splice(i, 1);
    const all = [...zones.map((z) => ({ z, floor, k: 1 })), ...this.flashes.map((f) => ({ z: f.z, floor: f.floor, k: 1 - f.t / f.life }))];
    this.drawn.length = 0;
    all.forEach(({ z, floor: y0, k }, i) => {
      const s = this.slot(i), w = Math.max(0.2, z.x1 - z.x0), h = Number.isFinite(z.h) ? Math.max(0.3, z.h) : 7, x = (z.x0 + z.x1) / 2;
      s.col.position.set(x, y0, 0.02); s.col.scale.set(w, h, 1);
      s.strip.position.set(x, y0 + 0.03, 0); s.strip.scale.set(w, 1.4, 1);
      s.mat.uniforms.uK.value = k; s.mat.uniforms.uTime.value = this.time;
      s.col.visible = s.strip.visible = true;
      this.drawn.push({ x0: z.x0, x1: z.x1, y0, y1: y0 + h });
    });
    for (let i = all.length; i < this.slots.length; i++) this.slots[i].col.visible = this.slots[i].strip.visible = false;
  }
}
