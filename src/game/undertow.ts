// The Undertow: the drowned city's boss. A drowned bulk half sunk at the back of the flooded plaza, many long arms
// rising out of the water. Pure rules (no three, no Rapier), like boss.ts, so scripts/check-boss.ts fights the same
// boss the game draws. Heights are from the arena floor.
// Built around Flare Dash: its signature attack closes two fences of arms on the player, too tall to jump, and the
// only way out is to dash through one (the dash is invulnerable). Spears are stepped away from and the drag sweep is
// jumped. Its core opens only on an arm stuck after a spear (the glowing elbow) and when the head surfaces after the
// fences meet. Arc does not exist until it dies. Erasable TypeScript only.
import { mulberry32 } from '../rng.ts';
import type { Arena } from './boss.ts';
import { hitZones, lane, warn, zone, type Zone, clip, struckBy, markStruck, capOpening, OPENING_SHARE } from './hazards.ts';

export const UNDERTOW = {
  hp: 20,
  wakeAt: 10, wake: 2.6, roar: 1.3,
  /** The bulk drifts to keep this far from the player. */
  keep: 5, speed: 2.8,
  rest: [1.2, 0.95, 0.75],
  /** Spear: an arm rises over where the player stood and stabs down. Phase 2 stabs with two arms. */
  spearTele: [0.9, 0.8, 0.7], spearLive: 0.16, spearR: 1.0, spearH: 2.2, spearStuck: [1.7, 1.5, 1.3], spearGap: 3.2,
  /** Drag sweep: an arm drags along the floor away from the bulk, across the arena. Jump it. */
  sweepTele: [0, 0.85, 0.7], sweepSpeed: 10, sweepHalf: 0.4, sweepH: 0.8,
  /** Fences: arms rise near both ends of the arena and close on where the player stood. Dash through one. */
  fenceTele: 1.1, fenceSpeed: 4.2, fenceHalf: 0.35, fenceH: 5.0, fenceInset: 2.5,
  /** The head surfaces where the fences met; the core is open this long. */
  surface: [2.2, 1.9, 1.7],
  staggerEvery: 7, stagger: 1.4,
  deathTime: 3.4,
  coreLow: 0.6,
};

export type UndertowMode = 'dormant' | 'wake' | 'stalk' | 'spearTele' | 'spear' | 'stuck' | 'sweepTele' | 'sweep' | 'fenceTele' | 'fence' | 'surface' | 'stagger' | 'roar' | 'dead';
export interface UndertowState {
  mode: UndertowMode; t: number; hp: number; phase: number;
  x: number; dir: number;
  /** Spear points; the sweep front; the fences (left, right) and where they meet. */
  spears: number[]; sweepX: number; fence: [number, number]; meet: number;
  count: number; lastStrike: number; recent?: number[]; win?: number; open?: { w: number; d: number }; sinceStagger: number;
  /** This attack already hurt the player (fences: either fence). */
  landed: boolean;
  rng: () => number;
}

export function newUndertow(x: number, seed: number): UndertowState {
  return { mode: 'dormant', t: 0, hp: UNDERTOW.hp, phase: 0, x, dir: -1, spears: [], sweepX: x, fence: [0, 0], meet: x, count: 0, lastStrike: -1, sinceStagger: 0, landed: false, rng: mulberry32(seed ^ 0x7d0e) };
}

function enter(s: UndertowState, m: UndertowMode): void { s.mode = m; s.t = 0; s.landed = false; s.win = (s.win ?? 0) + 1; }
const P = (a: number[], s: UndertowState) => a[Math.min(a.length - 1, s.phase)];
export const undertowPhase = (hp: number): number => (hp > (UNDERTOW.hp * 2) / 3 ? 0 : hp > UNDERTOW.hp / 3 ? 1 : 2);

export function undertowOpen(s: UndertowState): boolean { return s.mode === 'stuck' || s.mode === 'surface' || s.mode === 'stagger'; }
/** Core position: the stuck arm's elbow, or the surfaced head where the fences met, or under the bulk. */
export function undertowCoreX(s: UndertowState): number { return s.mode === 'stuck' ? s.spears[0] : s.mode === 'surface' || s.mode === 'stagger' ? s.meet : s.x; }

/** Player hitboxes live this tick (px: player x, h: feet above the floor). */
export function undertowHits(s: UndertowState, px: number, h: number, hit: (fromX: number) => void, a?: Arena): void { hitZones(s, undertowZones(s, a), px, h, hit); }
export function undertowZones(s: UndertowState, a?: Arena): Zone[] {
  const U = UNDERTOW, z: Zone[] = [];
  if (a) {
    if (s.mode === 'spearTele' || s.mode === 'spear') for (const x of s.spears) z.push(warn(x - U.spearR, x + U.spearR, U.spearH));
    if (s.mode === 'sweepTele') z.push(...lane(s.x, 0, U.sweepH, a)); // it turns to the player until it goes
    if (s.mode === 'sweep') z.push(...lane(s.sweepX, s.dir, U.sweepH, a, U.sweepHalf + 0.2));
    if (s.mode === 'fenceTele' || s.mode === 'fence') z.push(warn(s.fence[0] - U.fenceHalf - 0.2, s.meet, U.fenceH), warn(s.meet, s.fence[1] + U.fenceHalf + 0.2, U.fenceH)); // the live fence's own extent
  }
  if (s.mode === 'spear') for (const x of s.spears) z.push(zone(x, U.spearR, U.spearH, x));
  if (s.mode === 'sweep') z.push(zone(s.sweepX, U.sweepHalf + 0.2, U.sweepH, s.sweepX - s.dir));
  if (s.mode === 'fence') for (const f of s.fence) z.push(zone(f, U.fenceHalf + 0.2, U.fenceH, f + (f < s.meet ? -1 : 1)));
  return clip(z, a);
}

export function stepUndertow(s: UndertowState, dt: number, px: number, alive: boolean, arena: Arena): void {
  const U = UNDERTOW;
  s.t += dt;
  const lo = arena.x0 + 4, hi = arena.x1 - 3;
  switch (s.mode) {
    case 'dead': return;
    case 'dormant': if (px > arena.x0 + U.wakeAt) enter(s, 'wake'); return;
    case 'wake': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= U.wake) enter(s, 'stalk'); return;
    case 'roar': if (s.t >= U.roar) enter(s, 'stalk'); return;
    case 'stalk': {
      if (!alive) return;
      s.dir = Math.sign(px - s.x) || s.dir;
      const want = Math.min(hi, Math.max(lo, px - s.dir * U.keep)), d = want - s.x, st = U.speed * dt;
      s.x += Math.max(-st, Math.min(st, d));
      if (s.t < P(U.rest, s)) return;
      const cycle: UndertowMode[] = s.phase === 0 ? ['spearTele', 'spearTele', 'fenceTele'] : ['spearTele', 'sweepTele', 'fenceTele'];
      const next = cycle[s.count++ % cycle.length];
      enter(s, next);
      if (next === 'spearTele') {
        s.spears = [Math.min(arena.x1 - 2, Math.max(arena.x0 + 1, px))];
        if (s.phase === 2) s.spears.push(Math.min(arena.x1 - 2, Math.max(arena.x0 + 1, px + (s.rng() < 0.5 ? -1 : 1) * U.spearGap)));
      }
      if (next === 'fenceTele') { s.fence = [arena.x0 + U.fenceInset, arena.x1 - U.fenceInset - 1]; s.meet = Math.min(s.fence[1] - 2, Math.max(s.fence[0] + 2, px)); }
      return;
    }
    case 'spearTele': if (s.t >= P(U.spearTele, s)) enter(s, 'spear'); return;
    case 'spear': if (s.t >= U.spearLive) enter(s, 'stuck'); return;
    case 'stuck': if (s.t >= P(U.spearStuck, s)) enter(s, 'stalk'); return;
    case 'sweepTele': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= P(U.sweepTele, s)) { enter(s, 'sweep'); s.sweepX = s.x; } return;
    case 'sweep': s.sweepX += s.dir * U.sweepSpeed * dt; if (s.sweepX < arena.x0 || s.sweepX > arena.x1) enter(s, 'stalk'); return;
    case 'fenceTele': if (s.t >= U.fenceTele) enter(s, 'fence'); return;
    case 'fence': {
      const st = U.fenceSpeed * dt;
      s.fence[0] = Math.min(s.meet, s.fence[0] + st); s.fence[1] = Math.max(s.meet, s.fence[1] - st);
      if (s.fence[0] >= s.meet && s.fence[1] <= s.meet) enter(s, 'surface');
      return;
    }
    case 'surface': if (s.t >= P(U.surface, s)) enter(s, 'stalk'); return;
    case 'stagger': if (s.t >= U.stagger) enter(s, 'stalk'); return;
  }
}

/** A player strike sweeping xa..xb at body height y. Lands only on the open core. Returns the damage dealt. */
export function hitUndertow(s: UndertowState, xa: number, xb: number, y: number, dmg: number, id: number): number {
  if (!undertowOpen(s) || struckBy(s, id) || dmg <= 0) return 0;
  const cx = undertowCoreX(s);
  if (cx < Math.min(xa, xb) - 0.7 || cx > Math.max(xa, xb) + 0.7 || Math.abs(y - UNDERTOW.coreLow) > 1.3) return 0;
  markStruck(s, id);
  dmg = capOpening(s, dmg, UNDERTOW.hp * OPENING_SHARE); if (dmg <= 0) return 0;
  const dealt = Math.min(dmg, s.hp);
  s.hp -= dealt; s.sinceStagger += dealt;
  if (s.hp <= 0) { enter(s, 'dead'); s.spears.length = 0; return dealt; }
  const ph = undertowPhase(s.hp);
  if (ph > s.phase) { s.phase = ph; s.sinceStagger = 0; enter(s, 'roar'); }
  else if (s.sinceStagger >= UNDERTOW.staggerEvery && s.mode !== 'stagger') { s.sinceStagger = 0; if (s.mode !== 'surface') s.meet = undertowCoreX(s); enter(s, 'stagger'); }
  return dealt;
}

export function resetUndertow(s: UndertowState, x: number): void {
  enter(s, 'dormant');
  Object.assign(s, { hp: UNDERTOW.hp, phase: 0, x, dir: -1, count: 0, sinceStagger: 0, lastStrike: -1 });
  s.spears.length = 0;
}

/**
 * A rule-based player: steps out from under spears, jumps the sweep, dashes through the nearer closing fence, and
 * strikes the open core. scripts/check-boss.ts proves the fight with it; ?demo=undertow plays it in the game.
 */
export function undertowAgent(s: UndertowState, x: number, facing: number, arena: Arena, tick: number): { move: number; jump: boolean; attack: boolean; dash: boolean } {
  const U = UNDERTOW;
  let move = 0, attack = false, dash = false, jump = false;
  const away = (ax: number) => { let d = Math.sign(x - ax) || 1; if ((d > 0 && x > arena.x1 - 2.5) || (d < 0 && x < arena.x0 + 1.5)) d = -d; return d; };
  if (s.mode === 'spearTele') {
    // Nearest spot clear of every spear, inside the arena.
    const safe = (p: number) => p > arena.x0 + 0.5 && p < arena.x1 - 1.5 && s.spears.every((q) => Math.abs(p - q) > U.spearR + 0.6);
    if (!safe(x)) for (let o = 0.25; o < 8; o += 0.25) { if (safe(x + o)) { move = 1; break; } if (safe(x - o)) { move = -1; break; } }
  }
  else if (s.mode === 'fenceTele' || s.mode === 'fence') {
    const [a, b] = s.fence, inside = x > a && x < b;
    if (inside) {
      const f = x - a < b - x ? a : b, d = Math.sign(f - x);
      move = d;
      if (s.mode === 'fence' && Math.abs(f - x) < 1.7) dash = true; // through it while invulnerable
    } else move = Math.sign(s.meet - x) * (Math.abs(s.meet - x) > 4 ? 1 : 0); // wait outside for the head
  } else if (undertowOpen(s)) {
    const cx = undertowCoreX(s), side = Math.sign(x - cx) || -1, want = cx + side * 1.1;
    if (Math.abs(want - x) > 0.25) move = Math.sign(want - x);
    else if (facing !== Math.sign(cx - x)) move = Math.sign(cx - x) * 0.3;
    else attack = tick % 2 === 0;
  } else if (s.mode === 'dormant') move = 1;
  else if (s.mode !== 'dead' && Math.abs(x - s.x) < 3.5) move = away(s.x);
  if (s.mode === 'sweepTele' || s.mode === 'sweep') { const ahead = s.dir * (x - (s.mode === 'sweep' ? s.sweepX : s.x)); jump = s.mode === 'sweep' && ahead > 0 && ahead < 1.6; }
  return { move, jump, attack, dash };
}
