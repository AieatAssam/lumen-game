// The level's moving and coming-and-going solids, one tick at a time: the core's lifts, the city's rafts and sinking
// debris, the forest's crumbling boughs, the caverns' crystal-lit platforms. Pure (no Rapier, no three): the game
// moves the bodies to match, render/moverView.ts draws them. scripts/check-movers.ts runs them.
import { liftTop, MOVER, type KeyCrystal, type Lift } from '../world/levelgen.ts';

/** Where a solid that is away has its top: under everything, so no reader of tops finds footing on it. */
export const AWAY = -1e6;
export interface Mover {
  l: Lift; top: number; prevTop: number; on: boolean;
  /** bough: seconds since it was landed on (0: untouched). debris: metres sunk. */
  t: number;
}
/** What happened this tick, for effects and sound. */
export type MoverEvent = 'crack' | 'crumble' | 'regrow' | 'splash' | 'lit' | 'dim' | null;

export function newMover(l: Lift, t = 0): Mover {
  const on = l.kind !== 'lume', top = !on ? AWAY : liftTop(l, t);
  return { l, top, prevTop: top, on, t: 0 };
}

/** weighed: the body stands on it; blocked: the body overlaps where it would be (it waits to come back); lit: its
 * crystal's seconds left. */
export function stepMover(m: Mover, time: number, dt: number, weighed: boolean, blocked: boolean, lit: number): MoverEvent {
  const l = m.l; let ev: MoverEvent = null;
  m.prevTop = m.top;
  switch (l.kind ?? 'lift') {
    case 'lift': case 'raft': m.top = liftTop(l, time); break;
    case 'debris': {
      if (weighed && m.t === 0) ev = 'splash';
      m.t = weighed ? m.t + MOVER.sink * dt : Math.max(0, m.t - MOVER.rise * dt);
      m.top = liftTop(l, time) - m.t;
      break;
    }
    case 'bough': {
      if (m.t === 0) { if (weighed) { m.t = dt; ev = 'crack'; } break; }
      m.t += dt; // once cracked it goes, stood on or not
      if (m.on && m.t >= MOVER.hold) { m.on = false; m.top = m.prevTop = AWAY; ev = 'crumble'; }
      else if (!m.on && m.t >= MOVER.hold + MOVER.gone && !blocked) { m.on = true; m.t = 0; m.top = m.prevTop = l.y1; ev = 'regrow'; }
      break;
    }
    case 'lume':
      if (!m.on && lit > 0 && !blocked) { m.on = true; m.top = m.prevTop = l.y1; ev = 'lit'; }
      else if (m.on && lit <= 0) { m.on = false; m.top = m.prevTop = AWAY; ev = 'dim'; }
  }
  return ev;
}

export interface Key { k: KeyCrystal; lit: number }
/** A blow from xa to xb at height y lights every crystal it crosses. Returns the crystals lit. */
export function strikeKeys(keys: Key[], xa: number, xb: number, y: number): Key[] {
  const lo = Math.min(xa, xb) - 0.35, hi = Math.max(xa, xb) + 0.35;
  return keys.filter((q) => q.k.x > lo && q.k.x < hi && y > q.k.y - 0.6 && y < q.k.y + 2.6 && (q.lit = MOVER.lit) > 0);
}
