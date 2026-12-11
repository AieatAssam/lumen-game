// The Tempest: the storm peaks' boss. A great storm-hawk of slate and iron feathers, wings wider than the arena is
// deep, a lightning rod of a crest, its heart a caged spark under the breastbone. Pure rules (no three, no Rapier),
// like geode.ts, so scripts/check-boss.ts fights the same boss the game draws. Heights are from the arena floor.
// Built around the three powers held: its dive is too low to jump and too fast to outrun, so Flare Dash goes through
// it, and it ploughs into the snow, grounded, the heart low (a swing). When it beats the gale, balls of lightning roll
// along the floor (jumped) and its heart opens high on the hover (Arc). In its last phase it soars out of Arc's reach
// and calls the storm down in bolts until a Gravity Well under it drags it out of the sky: only the Well brings it down.
import { mulberry32 } from '../rng.ts';
import type { Arena } from './boss.ts';
import { hitZones, lane, warn, zone, type Zone, clip, struckBy, markStruck, capOpening, OPENING_SHARE } from './hazards.ts';

export const TEMPEST = {
  hp: 30,
  wakeAt: 10, wake: 3.0, roar: 1.4,
  /** It hovers to keep this far from the player, this high (body centre). */
  keep: 6.5, speed: 3.2, hover: 4.2, soar: 8.5,
  rest: [1.2, 1.0, 0.8],
  /** Dive: rears back, then sweeps low past where the player stood and ploughs into the snow. Half width, height. */
  diveTele: [1.0, 0.85, 0.75], diveSpeed: 13, diveOver: 5, diveHalf: 1.7, diveH: 2.8, grounded: [2.6, 2.3, 2.0],
  /** Bolts: the crest charges, marks scorch round the player, the sky answers. */
  boltTele: [1.0, 0.85, 0.7], boltLive: 0.18, boltR: 0.8, boltN: [2, 3, 4], boltGap: 3.4,
  /** Gale: a wingbeat rolls lightning out both ways along the floor; the heart opens on the hover. */
  galeTele: 0.8, ballSpeed: 8, ballHalf: 0.35, ballH: 0.7, gale: [2.6, 2.4, 2.2],
  heartLow: 1.2, heartHigh: 4.2,
  /** Soar (last phase): out of Arc's reach, calling bolts every boltEvery s until a well within wellReach of its x
   * drags it down for downed s, its heart low. */
  boltEvery: 1.6, wellReach: 2.5, downed: 3.2,
  staggerEvery: 8, stagger: 1.5,
  deathTime: 3.8,
};

export type TempestMode = 'dormant' | 'wake' | 'hover' | 'diveTele' | 'dive' | 'grounded' | 'boltTele' | 'bolt' | 'galeTele' | 'gale'
  | 'soar' | 'soarTele' | 'soarBolt' | 'downed' | 'stagger' | 'roar' | 'dead';
export interface TempestState {
  mode: TempestMode; t: number; hp: number; phase: number;
  x: number; y: number; dir: number;
  marks: number[]; balls: [number, number]; stop: number;
  count: number; lastStrike: number; recent?: number[]; win?: number; open?: { w: number; d: number }; sinceStagger: number;
  landed: boolean;
  rng: () => number;
}

export function newTempest(x: number, seed: number): TempestState {
  return { mode: 'dormant', t: 0, hp: TEMPEST.hp, phase: 0, x, y: TEMPEST.hover, dir: -1, marks: [], balls: [x, x], stop: x, count: 0, lastStrike: -1, sinceStagger: 0, landed: false, rng: mulberry32(seed ^ 0x7e3b) };
}

function enter(s: TempestState, m: TempestMode): void { s.mode = m; s.t = 0; s.landed = false; s.win = (s.win ?? 0) + 1; }
const P = (a: number[], s: TempestState) => a[Math.min(a.length - 1, s.phase)];
export const tempestPhase = (hp: number): number => (hp > (TEMPEST.hp * 2) / 3 ? 0 : hp > TEMPEST.hp / 3 ? 1 : 2);

export function tempestOpen(s: TempestState): boolean { return s.mode === 'grounded' || s.mode === 'gale' || s.mode === 'downed' || s.mode === 'stagger'; }
/** Heart height above the floor. */
export function tempestHeartY(s: TempestState): number { return s.mode === 'grounded' || s.mode === 'downed' ? TEMPEST.heartLow : s.y; }

/** Player hitboxes live this tick (px: player x, h: feet above the floor). */
export function tempestHits(s: TempestState, px: number, h: number, hit: (fromX: number) => void, a?: Arena): void { hitZones(s, tempestZones(s, a), px, h, hit); }
export function tempestZones(s: TempestState, a?: Arena): Zone[] {
  const T = TEMPEST, z: Zone[] = [];
  if (a) {
    if (s.mode === 'diveTele') z.push(...lane(s.x, 0, T.diveH, a)); // it turns to the player until it goes
    if (s.mode === 'dive') z.push(...lane(s.x - s.dir * T.diveHalf, s.dir, T.diveH, a));
    if (s.mode === 'boltTele' || s.mode === 'soarTele' || s.mode === 'bolt' || s.mode === 'soarBolt') for (const m of s.marks) z.push(warn(m - T.boltR, m + T.boltR, Infinity));
    if (s.mode === 'galeTele') z.push(...lane(s.x, 0, T.ballH, a));
    if (s.mode === 'gale' || s.mode === 'stagger') s.balls.forEach((b, k) => z.push(...lane(b, k ? 1 : -1, T.ballH, a, T.ballHalf + 0.2)));
  }
  if (s.mode === 'dive') z.push(zone(s.x, T.diveHalf + 0.2, T.diveH, s.x - s.dir));
  if ((s.mode === 'bolt' || s.mode === 'soarBolt') && s.t < T.boltLive) for (const m of s.marks) z.push(zone(m, T.boltR, Infinity, m));
  if (s.mode === 'gale' || s.mode === 'stagger') for (const b of s.balls) z.push(zone(b, T.ballHalf + 0.2, T.ballH, b + (b < s.x ? 1 : -1)));
  return clip(z, a);
}

function placeMarks(s: TempestState, px: number, arena: Arena): void {
  const T = TEMPEST, n = P(T.boltN, s), off = s.rng() < 0.5 ? 0 : 0.5;
  // The pattern keeps its gaps: shifted whole to fit the arena, never squeezed against an end.
  const m = Array.from({ length: n }, (_, k) => px + (k - (n - 1) / 2 + (n % 2 ? 0 : off - 0.25)) * T.boltGap);
  const shift = Math.max(0, arena.x0 + 1 - m[0]) - Math.max(0, m[n - 1] - (arena.x1 - 1.5));
  s.marks = m.map((v) => v + shift);
}

export function stepTempest(s: TempestState, dt: number, px: number, alive: boolean, arena: Arena): void {
  const T = TEMPEST;
  s.t += dt;
  const lo = arena.x0 + 3, hi = arena.x1 - 2.5;
  if (s.mode !== 'gale' && s.mode !== 'stagger') s.balls = [-1e9, 1e9]; // spent with the gale: a later stagger wakes none
  if (s.mode === 'gale' || s.mode === 'stagger') { s.balls[0] -= T.ballSpeed * dt; s.balls[1] += T.ballSpeed * dt; }
  const toward = (y: number, k = 4) => { s.y += (y - s.y) * Math.min(1, k * dt); };
  switch (s.mode) {
    case 'dead': toward(0.6, 2); return;
    case 'dormant': if (px > arena.x0 + T.wakeAt) enter(s, 'wake'); return;
    case 'wake': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= T.wake) enter(s, s.phase >= 2 ? 'soar' : 'hover'); return;
    case 'roar': toward(T.hover); if (s.t >= T.roar) enter(s, s.phase >= 2 ? 'soar' : 'hover'); return;
    case 'hover': {
      toward(T.hover);
      if (!alive) return;
      s.dir = Math.sign(px - s.x) || s.dir;
      const want = Math.min(hi, Math.max(lo, px - s.dir * T.keep)), d = want - s.x, st = T.speed * dt;
      s.x += Math.max(-st, Math.min(st, d));
      if (s.t < P(T.rest, s)) return;
      const cycle: TempestMode[] = s.phase === 0 ? ['diveTele', 'boltTele', 'boltTele'] : ['diveTele', 'boltTele', 'galeTele'];
      const next = cycle[s.count++ % cycle.length];
      enter(s, next);
      if (next === 'boltTele') placeMarks(s, px, arena);
      return;
    }
    case 'diveTele': toward(T.hover + 1.2, 3); s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= P(T.diveTele, s)) { enter(s, 'dive'); s.stop = Math.min(hi, Math.max(lo, px + s.dir * T.diveOver)); } return;
    case 'dive': {
      toward(1.3, 14);
      s.x += s.dir * T.diveSpeed * dt;
      if (s.dir * (s.x - s.stop) >= 0) { s.x = s.stop; enter(s, 'grounded'); }
      return;
    }
    case 'grounded': toward(1.3, 10); if (s.t >= P(T.grounded, s)) enter(s, s.phase >= 2 ? 'soar' : 'hover'); return;
    case 'boltTele': toward(T.hover); if (s.t >= P(T.boltTele, s)) enter(s, 'bolt'); return;
    case 'bolt': if (s.t >= T.boltLive) enter(s, 'hover'); return;
    case 'galeTele': toward(T.hover); if (s.t >= T.galeTele) { enter(s, 'gale'); s.balls = [s.x, s.x]; } return;
    case 'gale': toward(T.hover); if (s.t >= P(T.gale, s)) enter(s, 'hover'); return;
    // Last phase: it climbs out of reach where it is and calls bolts down until a well drags it out of the sky.
    case 'soar': case 'soarTele': case 'soarBolt': {
      toward(T.soar, 2);
      if (s.mode === 'soar' && s.t >= T.boltEvery - P(T.boltTele, s)) { enter(s, 'soarTele'); placeMarks(s, px, arena); }
      else if (s.mode === 'soarTele' && s.t >= P(T.boltTele, s)) enter(s, 'soarBolt');
      else if (s.mode === 'soarBolt' && s.t >= T.boltLive) enter(s, 'soar');
      return;
    }
    case 'downed': toward(1.3, 6); if (s.t >= T.downed) { enter(s, 'soar'); s.count++; } return;
    case 'stagger': if (s.t >= T.stagger) enter(s, s.phase >= 2 ? 'soar' : 'hover'); return;
  }
}

/** A live Gravity Well at wx: while soaring above it, the Tempest is dragged out of the sky. Returns true if it was. */
/** A Well of radius r at wx drags it down when it is within the Well's own radius (never less than wellReach). */
export function wellTempest(s: TempestState, wx: number, r: number = TEMPEST.wellReach): boolean {
  if ((s.mode !== 'soar' && s.mode !== 'soarTele' && s.mode !== 'soarBolt') || Math.abs(s.x - wx) > Math.max(r, TEMPEST.wellReach)) return false;
  enter(s, 'downed'); s.marks.length = 0;
  return true;
}

/** A player strike sweeping xa..xb at body height y (from the floor). Lands only on the open heart. Returns damage. */
export function hitTempest(s: TempestState, xa: number, xb: number, y: number, dmg: number, id: number): number {
  if (!tempestOpen(s) || struckBy(s, id) || dmg <= 0) return 0;
  if (s.x < Math.min(xa, xb) - 0.9 || s.x > Math.max(xa, xb) + 0.9 || Math.abs(y - tempestHeartY(s)) > 1.3) return 0;
  markStruck(s, id);
  dmg = capOpening(s, dmg, TEMPEST.hp * OPENING_SHARE); if (dmg <= 0) return 0;
  const dealt = Math.min(dmg, s.hp);
  s.hp -= dealt; s.sinceStagger += dealt;
  if (s.hp <= 0) { enter(s, 'dead'); s.marks.length = 0; return dealt; }
  const ph = tempestPhase(s.hp);
  if (ph > s.phase) { s.phase = ph; s.sinceStagger = 0; enter(s, 'roar'); }
  else if (s.sinceStagger >= TEMPEST.staggerEvery && s.mode !== 'stagger' && s.mode !== 'downed') { s.sinceStagger = 0; enter(s, 'stagger'); }
  return dealt;
}

export function resetTempest(s: TempestState, x: number): void {
  enter(s, 'dormant');
  Object.assign(s, { hp: TEMPEST.hp, phase: 0, x, y: TEMPEST.hover, dir: -1, count: 0, sinceStagger: 0, lastStrike: -1, balls: [x, x] });
  s.marks.length = 0;
}

/**
 * A rule-based player: dashes through the dive, steps clear of the bolts, jumps the rolling lightning, swings at a
 * low heart, casts Arc at a high one, and casts a Gravity Well under it when it soars. scripts/check-boss.ts proves
 * the fight with it; ?agent=tempest plays it in the game.
 */
export function tempestAgent(s: TempestState, x: number, facing: number, arena: Arena, tick: number, arcReady: boolean, wellReady: boolean, wellCast: number): { move: number; jump: boolean; attack: boolean; dash: boolean; arc: boolean; well: boolean } {
  const T = TEMPEST;
  let move = 0, attack = false, dash = false, jump = false, arc = false, well = false;
  const toward = Math.sign(s.x - x) || 1;
  const boltsLive = s.mode === 'boltTele' || s.mode === 'bolt' || s.mode === 'soarTele' || s.mode === 'soarBolt';
  if (boltsLive) {
    const safe = (p: number) => p > arena.x0 + 0.5 && p < arena.x1 - 1.5 && s.marks.every((q) => Math.abs(p - q) > T.boltR + 0.5);
    if (!safe(x)) for (let o = 0.25; o < 8; o += 0.25) { if (safe(x + o)) { move = 1; break; } if (safe(x - o)) { move = -1; break; } }
  } else if (s.mode === 'soar') {
    // Stand wellCast short of it, facing it, and cast (from the side with room).
    let side = -toward; if (s.x + side * wellCast < arena.x0 + 1 || s.x + side * wellCast > arena.x1 - 1.5) side = -side;
    const want = s.x + side * wellCast, d = want - x;
    if (Math.abs(d) > 0.6) move = Math.sign(d);
    else if (facing !== -side) move = -side * 0.3;
    else well = wellReady;
  } else if (s.mode === 'diveTele') {
    if (Math.abs(s.x - x) < 3) move = -toward;
  } else if (s.mode === 'dive') {
    const ahead = s.dir * (x - s.x);
    if (ahead > 0 && ahead < T.diveHalf + 1.6) { dash = true; move = -s.dir; }
    else if (ahead < 0) move = s.dir;
  } else if (tempestOpen(s)) {
    if (tempestHeartY(s) > 2.5) {
      const d = Math.abs(s.x - x);
      const ballNear = s.balls.some((b) => Math.abs(b - x) < 3.5 && (b < s.x ? -1 : 1) * (x - b) > -0.5);
      if (ballNear) move = 0; else if (d > 3.5) move = toward; else if (d < 1.5) move = -toward;
      arc = arcReady && d < 4.5;
    } else {
      const side = Math.sign(x - s.x) || -1, want = s.x + side * 1.2;
      if (Math.abs(want - x) > 0.25) move = Math.sign(want - x);
      else if (facing !== toward) move = toward * 0.3;
      else attack = tick % 2 === 0;
    }
  } else if (s.mode === 'dormant') move = 1;
  else if (s.mode !== 'dead' && Math.abs(x - s.x) < 4) move = -toward;
  if (s.mode === 'gale' || s.mode === 'stagger') for (const b of s.balls) { const ahead = (b < s.x ? -1 : 1) * (x - b); if (ahead > 0 && ahead < 1.5) jump = true; }
  return { move, jump, attack, dash, arc, well };
}
