// Relit landmarks, drawn cheaply: the nearest few feed the shared relight mask (worldUniforms.uRelit: soot lifts,
// colour and moss return, the fire lights its surroundings as emission) and a small pool of flame emitters. No real
// light per prop. Pooled: nothing allocated per frame beyond the sort of a short list.
import * as THREE from 'three';
import type { Landmark } from '../world/levelgen';
import { RELIT_SLOTS, worldUniforms } from './materials';
import { spawnParams, type Emitter, type Particles } from './particles';

const FLAMES = 5;

/** Where a landmark's fire burns: the brazier's bowl, the lamp's cage (the lamp is turned by its placement), the ember tree's crown fork. */
export function firePoint(l: Landmark, out: THREE.Vector3): THREE.Vector3 {
  if (l.kind === 'brazier') return out.set(l.x, l.y + 1.0, l.z);
  if (l.kind === 'emberTree') return out.set(l.x, l.y + 2.4, l.z);
  if (l.kind === 'crystal') return out.set(l.x, l.y + 1.3, l.z);
  if (l.kind === 'beacon') return out.set(l.x, l.y + 2.05, l.z);
  if (l.kind === 'hearth') return out.set(l.x, l.y + 2.3, l.z);
  if (l.kind === 'streetLamp') return out.set(l.x + 1.15 * Math.cos(l.ry), l.y + 4.82, l.z - 1.15 * Math.sin(l.ry));
  const ry = l.ry;
  return out.set(l.x + 0.48 * Math.cos(ry), l.y + 2.5, l.z - 0.48 * Math.sin(ry));
}

export class RelightFx {
  /** Seconds since each id was relit in this session: the fire grows in; ids relit before load start full. */
  private readonly age = new Map<string, number>();
  private readonly flames: Emitter[];
  private readonly cores: Emitter[];
  private readonly list: { l: Landmark; d: number }[] = [];
  private readonly v = new THREE.Vector3();

  constructor(private readonly fx: Particles) {
    this.flames = Array.from({ length: FLAMES }, () => fx.emitter('ember', spawnParams({ bx: 0.14, by: 0.05, bz: 0.14, vy: 1.5, velSpread: 0.4, temperature: 2400, brightness: 30, life: 1.3, size: 0.012 }), 0, 2));
    this.cores = Array.from({ length: FLAMES }, () => fx.emitter('mote', spawnParams({ bx: 0.08, by: 0.04, bz: 0.08, vy: 0.9, velSpread: 0.2, temperature: 3000, brightness: 70, life: 0.45, size: 0.03 }), 0, 1));
  }

  /** A relight just happened: the burst of fire. */
  ignite(l: Landmark): void {
    this.age.set(l.id, 0);
    const p = firePoint(l, this.v);
    if (l.kind === 'crystal') { // the crystal wakes: a ring of cold light and a shower of glints
      this.fx.burst('mote', 90, spawnParams({ x: p.x, y: p.y, z: p.z, bx: 0.4, by: 0.6, bz: 0.3, vy: 0.6, velSpread: 2.2, temperature: -0.8, brightness: 30, life: 1.6, size: 0.01 }));
      this.fx.shockwave(p.x, p.y - 1, p.z, 0.5);
      return;
    }
    if (l.kind === 'streetLamp') { // the lamp strikes: a shower of sparks from the head, and it hums on
      this.fx.burst('spark', 140, spawnParams({ x: p.x, y: p.y - 0.1, z: p.z, bx: 0.15, by: 0.05, bz: 0.1, vy: -0.5, velSpread: 3, temperature: 2600, brightness: 50, life: 1.2, size: 0.006 }));
      this.fx.shockwave(p.x, p.y, p.z, 0.4);
      return;
    }
    this.fx.burst('ember', 120, spawnParams({ x: p.x, y: p.y, z: p.z, bx: 0.2, by: 0.1, bz: 0.2, vy: 3, velSpread: 2.4, temperature: 2800, brightness: 45, life: 1.6, size: 0.012 }));
    this.fx.shockwave(p.x, p.y, p.z, 0.6);
  }

  /** Feeds the mask and the flames from the relit landmarks loaded near camX. */
  update(dt: number, t: number, landmarks: Map<string, Landmark>, relit: Set<string>, camX: number): void {
    this.list.length = 0;
    for (const l of landmarks.values()) if (relit.has(l.id)) this.list.push({ l, d: Math.abs(l.x - camX) });
    this.list.sort((a, b) => a.d - b.d);
    const slots = worldUniforms.uRelit.value;
    for (let i = 0; i < RELIT_SLOTS; i++) {
      const e = this.list[i];
      if (!e || e.d > 45) { slots[i].w = 0; if (i < FLAMES) this.flames[i].active = this.cores[i].active = false; continue; }
      const a = (this.age.get(e.l.id) ?? 99) + dt;
      this.age.set(e.l.id, a);
      const grow = THREE.MathUtils.smoothstep(a, 0, 2.5); // the world comes back over a couple of seconds
      const flicker = 0.88 + 0.08 * Math.sin(t * 9.1 + i * 2.3) + 0.04 * Math.sin(t * 23.7 + i);
      const p = firePoint(e.l, this.v);
      slots[i].set(p.x, p.y, p.z, grow * flicker);
      if (i < FLAMES && (e.l.kind === 'streetLamp' || e.l.kind === 'crystal')) { this.flames[i].active = this.cores[i].active = false; continue; }
      if (i < FLAMES) {
        const big = e.l.kind === 'emberTree' ? 1.6 : 1;
        for (const em of [this.flames[i], this.cores[i]]) { em.p.x = p.x; em.p.y = p.y - 0.05; em.p.z = p.z; em.active = true; }
        this.flames[i].rate = 55 * big * (0.4 + 0.6 * grow);
        this.flames[i].p.temperature = e.l.kind === 'hearth' ? 4200 : 2400; this.cores[i].p.temperature = e.l.kind === 'hearth' ? 6000 : 3000; // hearths burn white-gold
        this.cores[i].rate = 50 * (0.4 + 0.6 * grow);
      }
    }
  }
}
