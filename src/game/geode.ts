// The Geode: the crystal caverns' boss. A hunched beast of cave stone on four short, thick legs, its back a ridge of
// crystal around a singing heart. Pure rules (no three, no Rapier), like undertow.ts, so scripts/check-boss.ts fights
// the same boss the game draws. Heights are from the arena floor. Erasable TypeScript only.
// Built around Flare Dash and Arc: its charge is too tall to jump and too fast to outrun, so the dash goes through it;
// it crashes into the wall and is stunned, the heart low and open to a swing. When it sings, rings of sound roll out
// along the floor (jumped) and its heart opens high on its reared back: out of a swing's reach, in Arc's. In its last
// phase it rears whenever it opens: only Arc finishes it.
import { mulberry32 } from '../rng.ts';
import type { Arena } from './boss.ts';
import { hitZones, lane, warn, zone, type Zone, clip, struckBy, markStruck, capOpening, OPENING_SHARE, DROP, ease } from './hazards.ts';

export const GEODE = {
  hp: 24,
  wakeAt: 10, wake: 2.8, roar: 1.4,
  /** It lumbers to keep this far from the player. */
  keep: 6, speed: 1.8,
  rest: [1.3, 1.0, 0.8],
  /** Charge: rears, then barrels past where the player stood (or into the wall) and ploughs into the floor, stunned. Body half width and height (hitbox). */
  chargeTele: [1.0, 0.85, 0.75], chargeSpeed: 12, chargeOver: 5, chargeHalf: 1.5, chargeH: 3.2, stunned: [2.6, 2.3, 2.0],
  /** Shard fall: stalactites shaken loose over marks around the player. */
  fallTele: [1.0, 0.9, 0.8], fallLive: 0.18, fallR: 0.75, fallH: 3, fallN: [2, 3, 4], fallGap: 3.4,
  /** Song: a ring rolls out both ways along the floor; the heart opens high. */
  singTele: 0.8, ringSpeed: 8, ringHalf: 0.35, ringH: 0.7, sing: [2.6, 2.4, 2.2],
  heartLow: 1.1, heartHigh: 4.6,
  staggerEvery: 8, stagger: 1.5,
  deathTime: 3.6,
};

/** A shard's drawn height (its origin above the floor; at SHARD_REST its tip is on the floor): it hangs shaking
 * through the telegraph, drops over the telegraph's last DROP s, lies through the fall, then sinks. */
export const SHARD_REST = 1.3;
export function shardDrop(s: { mode: string; t: number; phase: number }, prevShard = false): number | undefined {
  const T = GEODE.fallTele[Math.min(GEODE.fallTele.length - 1, s.phase)];
  if (s.mode === 'fallTele') return s.t < T - DROP ? 9 - 0.6 * ease(s.t, 0, T - DROP) : 8.4 + (SHARD_REST - 8.4) * ease(s.t, T - DROP, T);
  if (s.mode === 'fall') return SHARD_REST;
  if (s.mode === 'stalk' && prevShard && s.t < 0.9) return SHARD_REST - 1.6 * ease(s.t, 0.2, 0.9);
  return undefined;
}

export type GeodeMode = 'dormant' | 'wake' | 'stalk' | 'chargeTele' | 'charge' | 'stunned' | 'fallTele' | 'fall' | 'singTele' | 'sing' | 'stagger' | 'roar' | 'dead';
export interface GeodeState {
  mode: GeodeMode; t: number; hp: number; phase: number;
  x: number; dir: number;
  /** Shard marks; the two ring fronts; where the charge ends. */
  marks: number[]; rings: [number, number]; stop: number;
  count: number; lastStrike: number; recent?: number[]; win?: number; open?: { w: number; d: number }; sinceStagger: number;
  landed: boolean;
  rng: () => number;
}

export function newGeode(x: number, seed: number): GeodeState {
  return { mode: 'dormant', t: 0, hp: GEODE.hp, phase: 0, x, dir: -1, marks: [], rings: [x, x], stop: x, count: 0, lastStrike: -1, sinceStagger: 0, landed: false, rng: mulberry32(seed ^ 0x6e0d) };
}

function enter(s: GeodeState, m: GeodeMode): void { s.mode = m; s.t = 0; s.landed = false; s.win = (s.win ?? 0) + 1; }
const P = (a: number[], s: GeodeState) => a[Math.min(a.length - 1, s.phase)];
export const geodePhase = (hp: number): number => (hp > (GEODE.hp * 2) / 3 ? 0 : hp > GEODE.hp / 3 ? 1 : 2);

export function geodeOpen(s: GeodeState): boolean { return s.mode === 'stunned' || s.mode === 'sing' || s.mode === 'stagger'; }
/** Heart height above the floor: high while it sings, and whenever it opens in the last phase. */
export function geodeHeartY(s: GeodeState): number { return s.mode === 'sing' || s.phase >= 2 ? GEODE.heartHigh : GEODE.heartLow; }

/** Player hitboxes live this tick (px: player x, h: feet above the floor). */
export function geodeHits(s: GeodeState, px: number, h: number, hit: (fromX: number) => void, a?: Arena): void { hitZones(s, geodeZones(s, a), px, h, hit); }
export function geodeZones(s: GeodeState, a?: Arena): Zone[] {
  const G = GEODE, z: Zone[] = [];
  if (a) {
    if (s.mode === 'chargeTele') z.push(...lane(s.x, 0, G.chargeH, a)); // it turns to the player until it goes
    if (s.mode === 'charge') z.push(...lane(s.x - s.dir * G.chargeHalf, s.dir, G.chargeH, a));
    if (s.mode === 'fallTele' || s.mode === 'fall') for (const m of s.marks) z.push(warn(m - G.fallR, m + G.fallR, G.fallH));
    if (s.mode === 'singTele') z.push(...lane(s.x, 0, G.ringH, a));
    if (s.mode === 'sing' || s.mode === 'stagger') s.rings.forEach((r, k) => z.push(...lane(r, k ? 1 : -1, G.ringH, a, G.ringHalf + 0.2))); // ring 0 rolls left, ring 1 right
  }
  if (s.mode === 'charge') z.push(zone(s.x, G.chargeHalf + 0.2, G.chargeH, s.x - s.dir));
  if (s.mode === 'fall') for (const m of s.marks) z.push(zone(m, G.fallR, G.fallH, m));
  if (s.mode === 'sing' || s.mode === 'stagger') for (const r of s.rings) z.push(zone(r, G.ringHalf + 0.2, G.ringH, r + (r < s.x ? 1 : -1)));
  return clip(z, a);
}

export function stepGeode(s: GeodeState, dt: number, px: number, alive: boolean, arena: Arena): void {
  const G = GEODE;
  s.t += dt;
  const lo = arena.x0 + 3, hi = arena.x1 - 2.5;
  // Rings roll on through a stagger straight out of the song, off the arena's ends; once the song is over they are gone
  // (a later stagger does not wake rings that stopped where they were: no attack without its windup).
  if (s.mode !== 'sing' && s.mode !== 'stagger') s.rings = [-1e9, 1e9];
  if (s.mode === 'sing' || s.mode === 'stagger') { s.rings[0] -= G.ringSpeed * dt; s.rings[1] += G.ringSpeed * dt; }
  switch (s.mode) {
    case 'dead': return;
    case 'dormant': if (px > arena.x0 + G.wakeAt) enter(s, 'wake'); return;
    case 'wake': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= G.wake) enter(s, 'stalk'); return;
    case 'roar': if (s.t >= G.roar) enter(s, 'stalk'); return;
    case 'stalk': {
      if (!alive) return;
      s.dir = Math.sign(px - s.x) || s.dir;
      const want = Math.min(hi, Math.max(lo, px - s.dir * G.keep)), d = want - s.x, st = G.speed * dt;
      s.x += Math.max(-st, Math.min(st, d));
      if (s.t < P(G.rest, s)) return;
      const cycle: GeodeMode[] = s.phase === 0 ? ['chargeTele', 'fallTele', 'fallTele'] : s.phase === 1 ? ['chargeTele', 'fallTele', 'singTele'] : ['singTele', 'fallTele', 'chargeTele'];
      const next = cycle[s.count++ % cycle.length];
      enter(s, next);
      if (next === 'fallTele') {
        const n = P(G.fallN, s), off = s.rng() < 0.5 ? 0 : 0.5;
        s.marks = Array.from({ length: n }, (_, k) => Math.min(arena.x1 - 1.5, Math.max(arena.x0 + 1, px + (k - (n - 1) / 2 + (n % 2 ? 0 : off - 0.25)) * G.fallGap)));
      }
      return;
    }
    case 'chargeTele': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= P(G.chargeTele, s)) { enter(s, 'charge'); s.stop = Math.min(hi, Math.max(lo, px + s.dir * G.chargeOver)); } return;
    case 'charge': {
      s.x += s.dir * G.chargeSpeed * dt;
      if (s.dir * (s.x - s.stop) >= 0) { s.x = s.stop; enter(s, 'stunned'); }
      return;
    }
    case 'stunned': if (s.t >= P(G.stunned, s)) enter(s, 'stalk'); return;
    case 'fallTele': if (s.t >= P(G.fallTele, s)) enter(s, 'fall'); return;
    case 'fall': if (s.t >= G.fallLive) enter(s, 'stalk'); return;
    case 'singTele': if (s.t >= G.singTele) { enter(s, 'sing'); s.rings = [s.x, s.x]; } return;
    case 'sing': if (s.t >= P(G.sing, s)) enter(s, 'stalk'); return;
    case 'stagger': if (s.t >= G.stagger) enter(s, 'stalk'); return;
  }
}

/** A player strike sweeping xa..xb at body height y (from the floor). Lands only on the open heart. Returns damage. */
export function hitGeode(s: GeodeState, xa: number, xb: number, y: number, dmg: number, id: number): number {
  if (!geodeOpen(s) || struckBy(s, id) || dmg <= 0) return 0;
  if (s.x < Math.min(xa, xb) - 0.8 || s.x > Math.max(xa, xb) + 0.8 || Math.abs(y - geodeHeartY(s)) > 1.3) return 0;
  markStruck(s, id);
  dmg = capOpening(s, dmg, GEODE.hp * OPENING_SHARE); if (dmg <= 0) return 0;
  const dealt = Math.min(dmg, s.hp);
  s.hp -= dealt; s.sinceStagger += dealt;
  if (s.hp <= 0) { enter(s, 'dead'); s.marks.length = 0; return dealt; }
  const ph = geodePhase(s.hp);
  if (ph > s.phase) { s.phase = ph; s.sinceStagger = 0; enter(s, 'roar'); }
  else if (s.sinceStagger >= GEODE.staggerEvery && s.mode !== 'stagger') { s.sinceStagger = 0; enter(s, 'stagger'); }
  return dealt;
}

export function resetGeode(s: GeodeState, x: number): void {
  enter(s, 'dormant');
  Object.assign(s, { hp: GEODE.hp, phase: 0, x, dir: -1, count: 0, sinceStagger: 0, lastStrike: -1, rings: [x, x] });
  s.marks.length = 0;
}

/**
 * A rule-based player: dashes through the charge, steps clear of falling shards, jumps the rings, swings at a low
 * heart and casts Arc at a high one. scripts/check-boss.ts proves the fight with it; ?agent=geode plays it in the game.
 */
export function geodeAgent(s: GeodeState, x: number, facing: number, arena: Arena, tick: number, arcReady: boolean): { move: number; jump: boolean; attack: boolean; dash: boolean; arc: boolean } {
  const G = GEODE;
  let move = 0, attack = false, dash = false, jump = false, arc = false;
  const toward = Math.sign(s.x - x) || 1;
  if (s.mode === 'fallTele' || s.mode === 'fall') {
    const safe = (p: number) => p > arena.x0 + 0.5 && p < arena.x1 - 1.5 && s.marks.every((q) => Math.abs(p - q) > G.fallR + 0.5);
    if (!safe(x)) for (let o = 0.25; o < 8; o += 0.25) { if (safe(x + o)) { move = 1; break; } if (safe(x - o)) { move = -1; break; } }
  } else if (s.mode === 'chargeTele') {
    if (Math.abs(s.x - x) < 3) move = -toward; // room to meet it
  } else if (s.mode === 'charge') {
    const ahead = s.dir * (x - s.x);
    if (ahead > 0 && ahead < G.chargeHalf + 1.6) { dash = true; move = -s.dir; } // through it, invulnerable
    else if (ahead < 0) move = s.dir; // and after it, to the wall it will hit
  } else if (geodeOpen(s)) {
    if (geodeHeartY(s) > 2.5) { // high heart: Arc from a safe distance
      const d = Math.abs(s.x - x);
      const ringNear = s.rings.some((r) => Math.abs(r - x) < 3.5 && (r < s.x ? -1 : 1) * (x - r) > -0.5);
      if (ringNear) move = 0; else if (d > 4.5) move = toward; else if (d < 2.5) move = -toward;
      arc = arcReady && d < 5.5;
    } else {
      const side = Math.sign(x - s.x) || -1, want = s.x + side * 1.2;
      if (Math.abs(want - x) > 0.25) move = Math.sign(want - x);
      else if (facing !== toward) move = toward * 0.3;
      else attack = tick % 2 === 0;
    }
  } else if (s.mode === 'dormant') move = 1;
  else if (s.mode !== 'dead' && Math.abs(x - s.x) < 4) move = -toward;
  if (s.mode === 'sing' || s.mode === 'stagger') for (const r of s.rings) { const ahead = (r < s.x ? -1 : 1) * (x - r); if (ahead > 0 && ahead < 1.5) jump = true; }
  return { move, jump, attack, dash, arc };
}
