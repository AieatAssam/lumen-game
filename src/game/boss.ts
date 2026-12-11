// The Cinder Warden: the ash forest's boss. Pure rules (no three, no Rapier), so scripts/check-boss.ts simulates the
// same boss the game draws. Positions are on the play plane; heights are measured from the arena floor.
// It is beaten with run, jump, wall jump and the basic attack: every attack is telegraphed and dodged on foot (step
// away from a slam, jump its shockwaves and the sweep, stand in the gaps of the ember rain), and its core is only
// open to strikes while it recovers from a slam or staggers. Erasable TypeScript only.
import { mulberry32 } from '../rng.ts';
import { hitZones, lane, warn, zone, type Zone, clip, struckBy, markStruck, capOpening, OPENING_SHARE } from './hazards.ts';

export const BOSS = {
  hp: 18,
  /** Player within this distance past the arena entrance wakes it. */
  wakeAt: 10,
  wake: 2.4, roar: 1.4,
  /** Distance it keeps from the player while stalking, and its walking speed. */
  keep: 3.4, speed: 1.7,
  /** Pause between attacks, per phase. */
  rest: [1.3, 1.0, 0.75],
  /** Slam: telegraph per phase, strike, recovery (the core is open), radius of the strike. */
  slamTele: [1.0, 0.85, 0.7], slamLive: 0.14, slamRecover: [1.9, 1.6, 1.4], slamR: 1.3, slamH: 1.2,
  /** Shockwaves from a slam: speed, half width, height (jump them), range per phase. */
  waveSpeed: 6.5, waveHalf: 0.35, waveH: 0.55, waveRange: [6, 10, 14],
  /** Sweep: a low arm swing across its front. Telegraph, live time, reach, height (jump it), recovery. */
  sweepTele: [0, 0.9, 0.75], sweepLive: 0.3, sweepReach: 5.5, sweepH: 1.0, sweepRecover: 1.0,
  /** Ember rain: marks appear around the player, then burn. Telegraph, live time, mark radius, spacing. */
  rainTele: 1.1, rainLive: 0.35, rainR: 0.55, rainGap: 2.2, rainN: 5,
  /** Every staggerEvery damage it staggers (core open). */
  staggerEvery: 6, stagger: 1.5,
  deathTime: 3.2,
  /** Core height (from the floor) while open, and while guarded high under the body. */
  coreLow: 0.55, coreHigh: 2.5,
  /** Arm's reach from the body: the slam lands at most this far ahead. */
  armReach: 2.6,
};

export type BossMode = 'dormant' | 'wake' | 'stalk' | 'slamTele' | 'slam' | 'recover' | 'sweepTele' | 'sweep' | 'rainTele' | 'rain' | 'stagger' | 'roar' | 'dead';
export interface Wave { x: number; dir: number; travelled: number; live: boolean }
export interface BossState {
  mode: BossMode; t: number; hp: number; phase: number;
  x: number; dir: number;
  /** Where the current slam lands, and the rain marks. */
  slamX: number; marks: number[];
  waves: Wave[];
  /** Attacks done, for the cycle; strike id that last hit; damage since the last stagger. */
  count: number; lastStrike: number; recent?: number[]; win?: number; open?: { w: number; d: number }; sinceStagger: number;
  /** This attack already hurt the player. */
  landed: boolean;
  rng: () => number;
}

export interface Arena { x0: number; x1: number }

export function newBoss(x: number, seed: number): BossState {
  return { mode: 'dormant', t: 0, hp: BOSS.hp, phase: 0, x, dir: -1, slamX: x, marks: [], waves: [], count: 0, lastStrike: -1, sinceStagger: 0, landed: false, rng: mulberry32(seed ^ 0xb055) };
}

function enter(s: BossState, m: BossMode): void { s.mode = m; s.t = 0; s.landed = false; s.win = (s.win ?? 0) + 1; }
const P = (a: number[], s: BossState) => a[Math.min(a.length - 1, s.phase)];

/** The core is open to strikes. */
export function coreOpen(s: BossState): boolean { return s.mode === 'recover' || s.mode === 'stagger'; }

/** Core position: ahead of the body, low while open, high and guarded otherwise. */
export function coreX(s: BossState): number { return s.x + s.dir * 0.9; }

/** Phase from health: 0 above two thirds, 1 above one third, else 2. */
export function phaseFor(hp: number): number { return hp > (BOSS.hp * 2) / 3 ? 0 : hp > BOSS.hp / 3 ? 1 : 2; }

/**
 * Player hitboxes live this tick, as pure functions of state: each calls hit(fromX) if the player at px with feet
 * at height h (above the floor) is inside it. The game and the check call this the same way.
 */
export function bossHits(s: BossState, px: number, h: number, hit: (fromX: number) => void, a?: Arena): void { hitZones(s, bossZones(s, a), px, h, hit); }
/** The Warden's hitboxes live now. */
export function bossZones(s: BossState, a?: Arena): Zone[] {
  const z: Zone[] = [];
  // Windups, from their first tick: where the attack will land (the rain: its marks; the gaps between are safe).
  if (a) {
    if (s.mode === 'slamTele') z.push(warn(s.slamX - BOSS.slamR, s.slamX + BOSS.slamR, BOSS.slamH), ...lane(s.slamX, 0, BOSS.waveH, a));
    if (s.mode === 'sweepTele') z.push(warn(s.x - BOSS.sweepReach, s.x + BOSS.sweepReach, BOSS.sweepH)); // it turns to face the player until it swings
    if (s.mode === 'rainTele' || s.mode === 'rain') for (const m of s.marks) z.push(warn(m - BOSS.rainR, m + BOSS.rainR, Infinity));
    for (const w of s.waves) if (w.live) z.push(...lane(w.x, w.dir, BOSS.waveH, a, BOSS.waveHalf)); // a wave's lane stays drawn until it is spent
  }
  if (s.mode === 'slam') z.push(zone(s.slamX, BOSS.slamR, BOSS.slamH, s.slamX));
  if (s.mode === 'sweep') { const a = s.x - 0.8 * s.dir, b = s.x + BOSS.sweepReach * s.dir; z.push({ x0: Math.min(a, b), x1: Math.max(a, b), h: BOSS.sweepH, from: s.x }); }
  if (s.mode === 'rain' && s.t < BOSS.rainLive) for (const m of s.marks) z.push(zone(m, BOSS.rainR, Infinity, m));
  for (const w of s.waves) if (w.live) z.push(zone(w.x, BOSS.waveHalf, BOSS.waveH, w.x - w.dir, () => { w.live = false; }));
  return clip(z, a);
}

/** One tick. px: player x; alive: the player can be targeted. Moves the boss inside the arena. */
export function stepBoss(s: BossState, dt: number, px: number, alive: boolean, arena: Arena): void {
  s.t += dt;
  for (const w of s.waves) if (w.live) {
    const d = BOSS.waveSpeed * dt;
    w.x += w.dir * d; w.travelled += d;
    if (w.travelled > P(BOSS.waveRange, s) || w.x < arena.x0 || w.x > arena.x1) w.live = false;
  }
  const lo = arena.x0 + 4, hi = arena.x1 - 3;
  const walk = (target: number, speed: number) => {
    const d = target - s.x, step = speed * dt;
    s.x = Math.min(hi, Math.max(lo, s.x + Math.max(-step, Math.min(step, d))));
  };
  switch (s.mode) {
    case 'dead': return;
    case 'dormant': if (px > arena.x0 + BOSS.wakeAt) enter(s, 'wake'); return;
    case 'wake': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= BOSS.wake) enter(s, 'stalk'); return;
    case 'roar': if (s.t >= BOSS.roar) enter(s, 'stalk'); return;
    case 'stalk': {
      if (!alive) return;
      s.dir = Math.sign(px - s.x) || s.dir;
      walk(px - s.dir * BOSS.keep, BOSS.speed);
      if (s.t < P(BOSS.rest, s)) return;
      // The cycle widens with the phase: slams; then slam and sweep; then slam, sweep and ember rain.
      const cycle: BossMode[] = s.phase === 0 ? ['slamTele'] : s.phase === 1 ? ['slamTele', 'sweepTele'] : ['slamTele', 'rainTele', 'sweepTele'];
      const next = cycle[s.count++ % cycle.length];
      enter(s, next);
      if (next === 'slamTele') s.slamX = Math.max(s.x - BOSS.armReach, Math.min(s.x + BOSS.armReach, px)); // locked at the start: step away
      if (next === 'rainTele') {
        // Marks every rainGap around the player, shifted at random so a gap is never in the same place twice.
        const off = (s.rng() - 0.5) * BOSS.rainGap;
        s.marks.length = 0;
        for (let k = 0; k < BOSS.rainN; k++) s.marks.push(px + off + (k - (BOSS.rainN - 1) / 2) * BOSS.rainGap);
      }
      return;
    }
    case 'slamTele': if (s.t >= P(BOSS.slamTele, s)) { enter(s, 'slam'); s.waves = s.waves.filter((w) => w.live); // spent waves dropped once per slam
      for (const dir of [-1, 1]) s.waves.push({ x: s.slamX, dir, travelled: 0, live: true }); } return;
    case 'slam': if (s.t >= BOSS.slamLive) enter(s, 'recover'); return;
    case 'recover': if (s.t >= P(BOSS.slamRecover, s)) enter(s, 'stalk'); return;
    case 'sweepTele': s.dir = Math.sign(px - s.x) || s.dir; if (s.t >= P(BOSS.sweepTele, s)) enter(s, 'sweep'); return;
    case 'sweep': if (s.t >= BOSS.sweepLive) { enter(s, 'stalk'); s.t = -BOSS.sweepRecover; } return;
    case 'rainTele': if (s.t >= BOSS.rainTele) enter(s, 'rain'); return;
    case 'rain': if (s.t >= BOSS.rainLive + 0.3) { enter(s, 'stalk'); s.marks.length = 0; } return;
    case 'stagger': if (s.t >= BOSS.stagger) enter(s, 'stalk'); return;
  }
}

/**
 * A player strike sweeping xa..xb at body height y (above the floor). Lands only while the core is open and within
 * reach. Returns the damage dealt.
 */
export function hitBoss(s: BossState, xa: number, xb: number, y: number, dmg: number, id: number): number {
  if (!coreOpen(s) || struckBy(s, id) || dmg <= 0) return 0;
  const cx = coreX(s);
  if (cx < Math.min(xa, xb) - 0.7 || cx > Math.max(xa, xb) + 0.7 || Math.abs(y - BOSS.coreLow) > 1.3) return 0;
  markStruck(s, id);
  dmg = capOpening(s, dmg, BOSS.hp * OPENING_SHARE); if (dmg <= 0) return 0;
  const dealt = Math.min(dmg, s.hp);
  s.hp -= dealt; s.sinceStagger += dealt;
  if (s.hp <= 0) { enter(s, 'dead'); s.waves.length = 0; s.marks.length = 0; return dealt; }
  const ph = phaseFor(s.hp);
  if (ph > s.phase) { s.phase = ph; s.sinceStagger = 0; enter(s, 'roar'); }
  else if (s.sinceStagger >= BOSS.staggerEvery && s.mode !== 'stagger') { s.sinceStagger = 0; enter(s, 'stagger'); }
  return dealt;
}

/** Back to sleep at full health (the player died in the fight and respawns at the arena checkpoint). */
export function resetBoss(s: BossState, x: number): void {
  enter(s, 'dormant');
  Object.assign(s, { hp: BOSS.hp, phase: 0, x, dir: -1, count: 0, sinceStagger: 0, lastStrike: -1 });
  s.waves.length = 0; s.marks.length = 0;
}
