// The Dimming Heart: the core's boss, the dying star at the bottom of the world. It is not killed: it is out-shone.
// Every strike pours light into it (hp counts the light still wanting); it dims back between strikes (decay, faster in
// each phase), so only the whole kit together outpaces it. Pure rules, like tempest.ts, so scripts/check-boss.ts
// fights the same heart the game draws. Heights are from the arena floor.
// It hovers high, out of a swing's reach: there Nova (any time, the whole screen) and the Well (drags it down) reach it.
// Its flare rolls a wave of fire out both ways along the floor (jumped); after it, spent, it sinks low and gasps (open:
// swings, the dash and Arc land). Its rain of cinders marks the floor round the player (stepped clear).
import { mulberry32 } from '../rng.ts';
import type { Arena } from './boss.ts';
import { hitZones, lane, warn, zone, type Zone, clip, struckBy, markStruck, capOpening, OPENING_SHARE, DROP } from './hazards.ts';

export const HEART = {
  need: 45,
  /** Light it sheds per second, by phase (a third poured in: phase 1; two thirds: phase 2). */
  decay: [2.5, 5, 8],
  /** Seconds it holds what was poured in after an opening that took light, before it starts to dim back. */
  mendPause: 6,
  /** Mending wins back at most this share of the light poured in since it last mended; never anything older. */
  mendShare: 0.4,
  wakeAt: 10, wake: 2.6,
  keep: 5.5, speed: 2.6, high: 4.6, low: 1.3, r: 1.3,
  rest: [1.5, 1.2, 0.9],
  flareTele: [1.0, 0.85, 0.75], waveSpeed: 8, waveHalf: 0.35, waveH: 0.7, flare: 2.4,
  open: [2.6, 2.2, 1.9],
  rainTele: [1.0, 0.9, 0.8], rainLive: 0.2, rainR: 0.85, rainN: [2, 3, 4], rainGap: 3.2,
  wellReach: 2.5,
  deathTime: 6,
};

export type HeartMode = 'dormant' | 'wake' | 'drift' | 'flareTele' | 'flare' | 'open' | 'rainTele' | 'rain' | 'dead';
export interface HeartState {
  mode: HeartMode; t: number; hp: number; phase: number;
  x: number; y: number; dir: number;
  marks: number[]; waves: [number, number];
  count: number; lastStrike: number; recent?: number[]; win?: number; open?: { w: number; d: number }; landed: boolean;
  /** Time left before it dims back (set by a hit); mended: it has dimmed back since it was last struck (the prompt). */
  mendT?: number; mended?: boolean;
  /** The mend statement, once per fight: due at the first mend, said (mendSay s left) when no opening is near, then done. */
  mendNote?: 'due' | 'say' | 'done'; mendSay?: number;
  /** The ratchet: mending never lifts it above this (light still wanting), and the floor only ever falls. */
  mendFloor?: number; dealtSince?: number;
  rng: () => number;
}

export function newHeart(x: number, seed: number): HeartState {
  return { mode: 'dormant', t: 0, hp: HEART.need, phase: 0, x, y: HEART.high, dir: -1, marks: [], waves: [x, x], count: 0, lastStrike: -1, landed: false, rng: mulberry32(seed ^ 0x4ea7) };
}

function enter(s: HeartState, m: HeartMode): void { s.mode = m; s.t = 0; s.landed = false; s.win = (s.win ?? 0) + 1; }
const P = (a: number[], s: HeartState) => a[Math.min(a.length - 1, s.phase)];
export const heartPhase = (hp: number): number => (hp > (HEART.need * 2) / 3 ? 0 : hp > HEART.need / 3 ? 1 : 2);
/** Low and open to every strike (after a flare, or dragged down by a well). */
export const heartOpen = (s: HeartState): boolean => s.mode === 'open';
/** How out-shone it is, 0..1. */
export const heartFill = (s: HeartState): number => 1 - s.hp / HEART.need;

/** Player hitboxes live this tick (px: player x, h: feet above the floor). */
export function heartHits(s: HeartState, px: number, h: number, hit: (fromX: number) => void, a?: Arena): void { hitZones(s, heartZones(s, a), px, h, hit); }
export function heartZones(s: HeartState, a?: Arena): Zone[] {
  const T = HEART, z: Zone[] = [];
  if (a) {
    if (s.mode === 'flareTele') z.push(...lane(s.x, 0, T.waveH, a));
    if (s.mode === 'flare') s.waves.forEach((w, k) => z.push(...lane(w, k ? 1 : -1, T.waveH, a, T.waveHalf + 0.2)));
    if (s.mode === 'rainTele' || s.mode === 'rain') for (const m of s.marks) z.push(warn(m - T.rainR, m + T.rainR, Infinity));
  }
  if (s.mode === 'flare') for (const w of s.waves) z.push(zone(w, T.waveHalf + 0.2, T.waveH, w + (w < s.x ? 1 : -1)));
  if (s.mode === 'rain' && s.t < T.rainLive) for (const m of s.marks) z.push(zone(m, T.rainR, Infinity, m));
  return clip(z, a);
}

function placeMarks(s: HeartState, px: number, arena: Arena): void {
  const T = HEART, n = P(T.rainN, s);
  const m = Array.from({ length: n }, (_, k) => px + (k - (n - 1) / 2 + (n % 2 ? 0 : s.rng() < 0.5 ? 0.25 : -0.25)) * T.rainGap);
  const shift = Math.max(0, arena.x0 + 1 - m[0]) - Math.max(0, m[n - 1] - (arena.x1 - 1.5));
  s.marks = m.map((v) => v + shift);
}

/** Seconds until the next scheduled opening (a flare's end); a Well can open it sooner. */
function toOpen(s: HeartState): number {
  const T = HEART, flare = P(T.flareTele, s) + T.flare, rain = P(T.rainTele, s) + T.rainLive + P(T.rest, s) + flare;
  switch (s.mode) {
    case 'drift': return Math.max(0, P(T.rest, s) - s.t) + (s.count % 2 === 0 ? flare : rain);
    case 'flareTele': return flare - s.t;
    case 'flare': return T.flare - s.t;
    case 'rainTele': return rain - s.t;
    case 'rain': return rain - P(T.rainTele, s) - s.t;
    default: return Infinity;
  }
}

/** The cinder rain as drawn: the falling front's height above the floor. It leaves CINDER_V * DROP up as the
 * telegraph's last DROP s begin and meets the floor as the rain's hitbox goes live (undefined: none in the air). */
export const CINDER_V = 16;
export function cinderY(s: HeartState): number | undefined {
  const T = P(HEART.rainTele, s);
  if (s.mode === 'rainTele' && s.t >= T - DROP) return Math.max(0, CINDER_V * (T - s.t));
  return s.mode === 'rain' && s.t < HEART.rainLive ? 0 : undefined;
}

export function stepHeart(s: HeartState, dt: number, px: number, alive: boolean, arena: Arena): void {
  const T = HEART;
  s.t += dt;
  if (s.mode === 'dead') { s.y += (T.low - s.y) * Math.min(1, dt); return; }
  if (s.mode === 'dormant') { if (px > arena.x0 + T.wakeAt) enter(s, 'wake'); return; }
  // The mend statement: once per fight, from the first moment after the first mend with no opening for 2.5 s; it counts
  // only while no opening is up (a Well can open it early: the line yields, then returns for a full 2.5 s).
  if (s.mendNote === 'due' && s.mode !== 'open' && toOpen(s) >= 2.5) { s.mendNote = 'say'; s.mendSay = 2.5; }
  if (s.mendNote === 'say' && s.mode === 'open') s.mendSay = 2.5; // interrupted: it comes back whole
  else if (s.mendNote === 'say' && (s.mendSay = (s.mendSay ?? 0) - dt) <= 0) s.mendNote = 'done';
  // It dims back, but only once the pause after the last hit runs out: an opening's light is kept long enough for the
  // next one (it stalemated a player striking every opening with the stock kit).
  // It mends back at most 40 % of what was poured in since it last mended (the ratchet: the floor only falls), so any
  // stretch of play that pours in any light makes permanent progress; no pace of play can stall it.
  if ((s.mendT = Math.max(0, (s.mendT ?? 0) - dt)) === 0 && s.hp < T.need) {
    if (s.dealtSince) { s.mendFloor = Math.min(s.mendFloor ?? T.need, s.hp + T.mendShare * s.dealtSince); s.dealtSince = 0; }
    const top = s.mendFloor ?? T.need;
    if (s.hp < top) { if (!s.mendNote) s.mendNote = 'due'; s.hp = Math.min(top, s.hp + P(T.decay, s) * dt); s.mended = true; }
  }
  const toward = (y: number, k = 4) => { s.y += (y - s.y) * Math.min(1, k * dt); };
  if (s.mode === 'flare') { s.waves[0] -= T.waveSpeed * dt; s.waves[1] += T.waveSpeed * dt; }
  const lo = arena.x0 + 3, hi = arena.x1 - 2.5;
  switch (s.mode) {
    case 'wake': toward(T.high); if (s.t >= T.wake) enter(s, 'drift'); return;
    case 'drift': {
      toward(T.high);
      if (!alive) return;
      s.dir = Math.sign(px - s.x) || s.dir;
      const want = Math.min(hi, Math.max(lo, px - s.dir * T.keep)), d = want - s.x, st = T.speed * dt;
      s.x += Math.max(-st, Math.min(st, d));
      if (s.t < P(T.rest, s)) return;
      const next: HeartMode = s.count++ % 2 === 0 ? 'flareTele' : 'rainTele';
      enter(s, next);
      if (next === 'rainTele') placeMarks(s, px, arena);
      return;
    }
    case 'flareTele': toward(T.high + 0.8, 3); if (s.t >= P(T.flareTele, s)) { enter(s, 'flare'); s.waves = [s.x, s.x]; } return;
    case 'flare': toward(T.high); if (s.t >= T.flare) enter(s, 'open'); return;
    case 'open': toward(T.low, 5); if (s.t >= P(T.open, s)) enter(s, 'drift'); return;
    case 'rainTele': toward(T.high); if (s.t >= P(T.rainTele, s)) enter(s, 'rain'); return;
    case 'rain': if (s.t >= T.rainLive) enter(s, 'drift'); return;
  }
}

/** A live Gravity Well at wx: drags the drifting heart down, open. Returns true if it did. */
/** A Well of radius r at wx drags it down if it is under the Well's reach (the Well's own radius decides). */
export function wellHeart(s: HeartState, wx: number, r: number = HEART.wellReach): boolean {
  if (s.mode !== 'drift' || Math.abs(s.x - wx) > Math.max(r, HEART.wellReach)) return false;
  enter(s, 'open');
  return true;
}

/** Light poured in by a strike sweeping xa..xb at height y. Open, anything that reaches lands; high, only a strike
 * marked `far` (Nova, the burning field) does. Returns the light taken. */
export function hitHeart(s: HeartState, xa: number, xb: number, y: number, amount: number, id: number, far = false): number {
  if (s.mode === 'dormant' || s.mode === 'dead' || struckBy(s, id) || amount <= 0) return 0;
  if (!far && (!heartOpen(s) || s.x < Math.min(xa, xb) - HEART.r || s.x > Math.max(xa, xb) + HEART.r || Math.abs(y - s.y) > HEART.r)) return 0;
  markStruck(s, id);
  amount = capOpening(s, amount, HEART.need * OPENING_SHARE); if (amount <= 0) return 0;
  const dealt = Math.min(amount, s.hp);
  s.hp -= dealt; s.mendT = HEART.mendPause; s.mended = false; s.dealtSince = (s.dealtSince ?? 0) + dealt;
  if (s.hp <= 0) { enter(s, 'dead'); s.marks.length = 0; return dealt; }
  s.phase = Math.max(s.phase, heartPhase(s.hp));
  return dealt;
}

export function resetHeart(s: HeartState, x: number): void {
  enter(s, 'dormant');
  Object.assign(s, { hp: HEART.need, phase: 0, x, y: HEART.high, dir: -1, count: 0, lastStrike: -1, waves: [x, x], mendFloor: undefined, dealtSince: 0, mendT: 0, mended: false, mendSay: 0, mendNote: undefined });
  s.marks.length = 0;
}

/**
 * A rule-based player: steps clear of the cinders, jumps the flare's waves, swings and arcs the open heart, casts a
 * Well under the drifting one, and charges Nova whenever nothing is coming. check-boss proves the fight with it;
 * ?agent=heart plays it.
 */
export function heartAgent(s: HeartState, x: number, facing: number, arena: Arena, tick: number, ready: { arc: boolean; well: boolean; nova: boolean; charging: boolean }, wellCast: number): { move: number; jump: boolean; attack: boolean; dash: boolean; arc: boolean; well: boolean; nova: boolean } {
  const T = HEART;
  let move = 0, attack = false, jump = false, arc = false, well = false, nova = false;
  const toward = Math.sign(s.x - x) || 1, d = Math.abs(s.x - x);
  if (s.mode === 'dormant') move = 1;
  else if (s.mode === 'rainTele' || s.mode === 'rain') {
    const safe = (p: number) => p > arena.x0 + 0.5 && p < arena.x1 - 1.5 && s.marks.every((q) => Math.abs(p - q) > T.rainR + 0.5);
    if (!safe(x)) for (let o = 0.25; o < 8; o += 0.25) { if (safe(x + o)) { move = 1; break; } if (safe(x - o)) { move = -1; break; } }
  } else if (s.mode === 'flareTele') {
    const away = -toward, room = away > 0 ? arena.x1 - 1.5 - x : x - arena.x0 - 0.5;
    if (d < 3.2 && room > 1) move = away;
    else if (d < 1.4 && s.t >= P(T.flareTele, s) - 0.1) jump = true; // cornered under it: in the air as the waves leave
  } else if (s.mode === 'flare') {
    for (const w of s.waves) { const dw = (x - w) * Math.sign(w - s.x || 1); if (dw > 0 && dw < 1.3) jump = true; } // a wave closing in
  } else if (s.mode === 'open') {
    if (d > 1.2) move = toward; else if (facing !== toward) move = toward;
    attack = d < 2.6 && tick % 2 === 0;
    arc = ready.arc;
  } else if (s.mode === 'drift' || s.mode === 'wake') {
    if (d < 3.5) move = -toward; else if (d > 6) move = toward; // out of the flare's first reach
    if (ready.well && d > wellCast - 1.2 && d < wellCast + 1.2 && facing === toward && s.mode === 'drift') well = true;
    else if (d < wellCast + 1.2 && facing !== toward) move = toward;
  }
  // Nova: gathered whenever nothing is incoming, let go when full (the caller says when the charge is done).
  const calm = s.mode !== 'flare' && s.mode !== 'rain' && s.mode !== 'rainTele' && s.mode !== 'flareTele';
  if (s.mode !== 'dormant' && s.mode !== 'dead' && (ready.nova || ready.charging) && calm) nova = true;
  return { move, jump, attack, dash: false, arc, well, nova };
}
