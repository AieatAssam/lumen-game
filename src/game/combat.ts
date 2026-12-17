// Pure combat rules: health, invulnerability, cooldowns, dash state. No Rapier, no three.
// Units: seconds and hit points. Erasable TypeScript only, so scripts/check-combat.ts runs under Node's type stripping.
import { struckBy, markStruck } from './hazards.ts';

/** Flip to true when Milestone 4 unlocks Flare Dash (after the first boss). */
export const DASH_UNLOCKED = false; // unlocked per run by the first boss's death (Progression.powers)

export const COMBAT = {
  maxHealth: 5,
  invulnTime: 1.0,
  hurtKnock: 5.5,
  attackCooldown: 0.35,
  attackTime: 0.3,
  /** Seconds from the press to the strike (the end of the coil): damage lands here. */
  attackStrike: 0.085,
  attackRange: 1.8,
  attackDamage: 1,
  dashCooldown: 0.6,
  dashTime: 0.28,
  dashSpeed: 15,
  /** Seconds at the start of a dash spent gathering (anticipation) before the streak. */
  dashWindup: 0.05,
  dashDamage: 2,
  /** Dashes in one chain: 1 is a single dash; the Flare Dash chain upgrade sets 3. */
  dashChain: 1,
};
/** Standing still: after still seconds, patrolling enemies within range of the figure come for it (no safe spot to wait in). */
export const PRESSURE = { still: 2, range: 20 };
/** The light meter: what the powers spend. Melee and dashing are free; motes and landed strikes refill it. */
/** Motes a foe drops on death, by biome: the peaks' and the core's swarms are cut, else they out-earn the early shrine. */
export const KILL_MOTES: Record<string, number> = { forest: 2, city: 2, caverns: 2, peaks: 0, core: 0 };
export const LIGHT = { max: 100, start: 60, mote: 12, dropMote: 0.4, strike: 2, trickle: 8, floor: 30, cost: { arc: 25, well: 30, dilation: 35, nova: 30, swarm: 8 } };
// Gate powers cost at most `floor`; during a boss fight light trickles up to `floor`, so every boss gate stays reachable.
/** Seconds after a chained dash's streak in which the next dash may start. */
export const CHAIN_WINDOW = 0.3;
/** A chained air dash runs this fraction of a dash (and falls). */
export const AIR_CHAIN_K = 0.6;

export interface CombatState {
  hp: number;
  invuln: number;   // seconds of invulnerability left
  attackCd: number; // seconds until the next attack
  attackT: number;  // seconds left in the current attack (0 = idle)
  dashCd: number;
  dashT: number;    // seconds left in the current dash (0 = not dashing)
  dashUses: number; // dashes in the current chain (0 when the chain has ended)
  airDash: boolean; // a dash began since the body last stood
  airDashes: number; // dashes begun since the body last stood (the chain's count at most)
  dashLen: number; // seconds this dash runs
  dashFall: boolean; // this dash is a chained air dash: shorter, and it falls (no chain hovers across a lift section)
}

export function newCombatState(): CombatState {
  return { hp: COMBAT.maxHealth, invuln: 0, attackCd: 0, attackT: 0, dashCd: 0, dashT: 0, dashUses: 0, airDash: false, airDashes: 0, dashLen: 0, dashFall: false };
}

export function resetCombat(s: CombatState): void {
  Object.assign(s, newCombatState());
}

/** Whether a dash would start now: the one rule tryDash applies, and the touch ring shows. Unlocked, not dashing,
 * this airtime's dashes not spent (standing resets them), and cooled down or inside a chain's continuation window. */
export function canDash(s: CombatState, unlocked: boolean, grounded: boolean): boolean {
  if (!unlocked || s.dashT > 0 || (!grounded && s.airDashes >= COMBAT.dashChain)) return false;
  return s.dashCd === 0 || (s.dashUses > 0 && s.dashUses < COMBAT.dashChain && s.dashCd <= CHAIN_WINDOW);
}
/** Advances timers by dt seconds. Never negative. */
export function tickCombat(s: CombatState, dt: number): void {
  s.invuln = Math.max(0, s.invuln - dt);
  s.attackCd = Math.max(0, s.attackCd - dt);
  s.attackT = Math.max(0, s.attackT - dt);
  s.dashCd = Math.max(0, s.dashCd - dt);
  s.dashT = Math.max(0, s.dashT - dt);
  if (s.dashCd === 0) s.dashUses = 0; // the chain ends when its window closes
}

/** Starts an attack if off cooldown and not already attacking. Returns true when it started. */
export function tryAttack(s: CombatState): boolean {
  if (s.attackCd > 0 || s.attackT > 0) return false;
  s.attackT = COMBAT.attackTime;
  s.attackCd = COMBAT.attackCooldown;
  return true;
}

/** Starts a dash if unlocked, off cooldown and not already dashing. Invulnerable while dashing. */
export function tryDash(s: CombatState, unlocked = DASH_UNLOCKED, grounded = true): boolean {
  if (grounded) { s.airDash = false; s.airDashes = 0; }
  if (!canDash(s, unlocked, grounded)) return false; // a chain continues in its window; otherwise the full cooldown
  // The first dash of an airtime (or any on the ground) is the full flat streak; a chained one in the air is 60 %
  // as long, falls under gravity and moves at running speed: a strike and a turn in the air, never extra reach. A ground dash that leaves a lip counts as this airtime's first.
  s.dashFall = !grounded && s.airDashes >= 1; s.airDash = true; s.airDashes++;
  s.dashT = s.dashLen = COMBAT.dashTime * (s.dashFall ? AIR_CHAIN_K : 1);
  s.invuln = Math.max(s.invuln, s.dashT);
  s.dashUses++;
  if (s.dashUses < COMBAT.dashChain) s.dashCd = s.dashT + CHAIN_WINDOW;
  else { s.dashCd = s.dashT + COMBAT.dashCooldown; s.dashUses = 0; } // recovery starts when the last dash ends (else a long dash outlasts it and chains repeat)
  return true;
}

/**
 * One tick of a Flare Dash's motion, t seconds after it began: a short gather (slow, rise damped), then a flat streak
 * at dash speed; on its last tick the body leaves at running speed (follow-through). The game, the movement envelope
 * and the level verifier all move a dash with this, so the levels are checked against the dash the player has.
 */
export function dashMotion(s: { vx: number; vy: number }, dir: number, t: number, dt: number, runSpeed: number, fall = 0, len = COMBAT.dashTime): void {
  if (fall > 0) { s.vx = dir * runSpeed; s.vy = Math.min(s.vy, 0) - fall * dt; } // a chained air dash: a falling turn and strike at running speed, no extra reach
  else { s.vx = dir * (t < COMBAT.dashWindup ? 1.5 : COMBAT.dashSpeed); s.vy = t < COMBAT.dashWindup ? Math.max(0, s.vy) * 0.5 : 0; }
  if (t + dt >= len - 1e-9) s.vx = dir * runSpeed;
}

/**
 * Applies damage. Ignored while invulnerable or dead. Returns the damage dealt (0 if ignored).
 * A hit grants the invulnerability window.
 */
export function takeDamage(s: CombatState, amount: number): number {
  if (s.invuln > 0 || s.hp <= 0 || amount <= 0) return 0;
  const dealt = Math.min(amount, s.hp);
  s.hp -= dealt;
  s.invuln = COMBAT.invulnTime;
  return dealt;
}

// Crawler: patrol, notice, approach, telegraphed lunge, recovery; staggers when hit, dies at zero hp.
export const CRAWLER = {
  hp: 3, sight: 8.5, lose: 13, patrolRange: 3.5, patrolSpeed: 0.8, approachSpeed: 2.4, lungeRange: 3.0,
  notice: 0.45, telegraph: 0.6, lunge: 0.34, lungeSpeed: 9.5, recover: 0.85, stagger: 0.42, deathTime: 1.4,
};
// Shardback (the crystal caverns): a heavier crawler under a crystal carapace. Its front is guarded: a swing from
// the side it faces glances off (the dash and Arc pierce it); it telegraphs longer and charges harder.
export const SHARD = { ...CRAWLER, hp: 5, sight: 9.5, approachSpeed: 2.0, lungeRange: 3.6, telegraph: 0.9, lunge: 0.42, lungeSpeed: 12, recover: 1.1 };
// Stormstrider (the storm peaks): a stilt-legged crawler with a lightning rod on its back. It charges the rod (the
// telegraph), pounces from far off in a high leap, and its landing discharges a shock along the ground: jump it.
export const STRIDER = { ...CRAWLER, hp: 3, sight: 11, approachSpeed: 2.8, lungeRange: 5.5, telegraph: 0.8, lunge: 0.55, lungeSpeed: 9.5, recover: 1.1, shock: 2.4, leap: 6.6 }; // leap: airtime 2·leap/24 matches the lunge;
// Swarm (the storm peaks): small crawlers in packs of twenty and more, quick to close but dying to any blow.
export const SWARM = { ...CRAWLER, hp: 1, sight: 10, approachSpeed: 3.1, lungeRange: 2.4, telegraph: 0.5, lunge: 0.28, recover: 0.7 };
export type CrawlerKind = 'crawler' | 'shard' | 'strider' | 'swarm';
const KINDS = { crawler: CRAWLER, shard: SHARD, strider: STRIDER, swarm: SWARM };
export const crawlerRules = (k: CrawlerKind = 'crawler') => KINDS[k];
export type CrawlerMode = 'patrol' | 'notice' | 'approach' | 'telegraph' | 'lunge' | 'recover' | 'stagger' | 'dead';
export interface CrawlerState {
  mode: CrawlerMode;
  t: number;          // seconds in the current mode
  hp: number;
  dir: number;        // facing, +1 right
  lungeHit: boolean;  // this lunge already landed
  lastStrike: number; // id of the last swing or dash that hit, so one strike hits once
  /** The last few strike ids that hit (Time Dilation's echoes overlap: each echo is its own strike, landing once). */
  recent?: number[];
  guard?: boolean;    // a Shardback: frontal swings glance off
  kind?: CrawlerKind;
  shock?: boolean;    // a Stormstrider landed its pounce this tick: the ground discharges
}

export function newCrawler(dir = 1, kind: CrawlerKind = 'crawler'): CrawlerState {
  return { mode: 'patrol', t: 0, hp: KINDS[kind].hp, dir, lungeHit: false, lastStrike: -1, guard: kind === 'shard', kind };
}

function enter(s: CrawlerState, m: CrawlerMode): void { s.mode = m; s.t = 0; }

/**
 * One AI tick. toPlayer: player x minus crawler x; fromHome: crawler x minus its patrol centre.
 * Returns the horizontal speed the crawler wants (m/s).
 */
export function thinkCrawler(s: CrawlerState, dt: number, toPlayer: number, fromHome: number, playerAlive: boolean): number {
  s.t += dt; s.shock = false;
  const d = Math.abs(toPlayer), C = KINDS[s.kind ?? 'crawler'];
  switch (s.mode) {
    case 'dead': return 0;
    case 'stagger': if (s.t >= C.stagger) enter(s, 'approach'); return 0;
    case 'patrol':
      if (Math.abs(fromHome) > C.patrolRange && Math.sign(fromHome) === s.dir) s.dir = -s.dir;
      if (playerAlive && d < C.sight) { s.dir = Math.sign(toPlayer) || s.dir; enter(s, 'notice'); return 0; }
      return s.dir * C.patrolSpeed;
    case 'notice': if (s.t >= C.notice) enter(s, 'approach'); return 0;
    case 'approach':
      if (!playerAlive || d > C.lose) { enter(s, 'patrol'); return 0; }
      s.dir = Math.sign(toPlayer) || s.dir;
      if (d < C.lungeRange) { enter(s, 'telegraph'); return 0; }
      return s.dir * C.approachSpeed;
    case 'telegraph': if (s.t >= C.telegraph) { enter(s, 'lunge'); s.lungeHit = false; } return -s.dir * 0.4; // draws back
    case 'lunge': if (s.t >= C.lunge) { enter(s, 'recover'); s.shock = s.kind === 'strider'; return 0; } return s.lungeHit ? 0 : s.dir * C.lungeSpeed * (1 - 0.5 * s.t / C.lunge); // a landed lunge stops dead
    case 'recover': if (s.t >= C.recover) enter(s, 'approach'); return 0;
  }
}

/** A Shardback's carapace turns this strike: an unpiercing blow from the side it faces, unless it is reeling. */
export function guarded(s: CrawlerState, fromDir: number, pierce: boolean): boolean {
  return !!s.guard && !pierce && fromDir === -s.dir && s.mode !== 'recover' && s.mode !== 'stagger';
}

/** A Stormstrider's landing shock reaches a grounded player within its radius; a jump clears it. */
export function shockHits(dx: number, dy: number, grounded: boolean): boolean {
  return grounded && Math.abs(dx) < STRIDER.shock && Math.abs(dy) < 0.8;
}

/** The lunge can still land this tick. */
export function lungeLive(s: CrawlerState): boolean { return s.mode === 'lunge' && !s.lungeHit; }

/**
 * A strike (swing or dash, identified by strikeId) from direction fromDir (+1: attacker on the left).
 * Returns damage dealt; a strike hits once. Interrupts any action with a stagger; zero hp kills.
 */
export function hitCrawler(s: CrawlerState, amount: number, fromDir: number, strikeId: number, pierce = false): number {
  if (s.mode === 'dead' || struckBy(s, strikeId) || amount <= 0) return 0;
  markStruck(s, strikeId);
  if (guarded(s, fromDir, pierce)) return 0;
  const dealt = Math.min(amount, s.hp);
  s.hp -= dealt;
  s.dir = -fromDir || s.dir; // turns to face the attacker
  enter(s, s.hp <= 0 ? 'dead' : 'stagger');
  return dealt;
}

// Flyer (the drowned city): hovers over its beat, notices, closes to a perch above and behind the player, hangs
// and shrieks (telegraph), then dives along the line it locked at the end of the telegraph; climbs away to recover.
export const FLYER = {
  hp: 2, sight: 9.5, lose: 15, beat: 4, hover: 2.6, drift: 1.1, approach: 3.4, perch: 2.6, diveRange: 4.8,
  notice: 0.4, telegraph: 0.75, dive: 0.5, diveSpeed: 11, recover: 1.1, stagger: 0.45, deathTime: 1.4,
};
export interface FlyerState extends CrawlerState { ax: number; ay: number }
export function newFlyer(dir = 1): FlyerState { return { ...newCrawler(dir), hp: FLYER.hp, ax: 0, ay: -1 }; }

/**
 * One flyer AI tick. (dx, dy): player minus flyer; fromHome: flyer x minus its beat centre; above: flyer height over
 * the ground. Writes the wanted velocity into out.
 */
export function thinkFlyer(s: FlyerState, dt: number, dx: number, dy: number, fromHome: number, above: number, alive: boolean, out: { vx: number; vy: number }): void {
  s.t += dt;
  const F = FLYER, d = Math.hypot(dx, dy), hold = (F.hover - above) * 1.5;
  out.vx = 0; out.vy = 0;
  switch (s.mode) {
    case 'dead': out.vy = -3; return;
    case 'stagger': out.vy = 0.6; if (s.t >= F.stagger) enter(s, 'approach'); return;
    case 'patrol':
      if (Math.abs(fromHome) > F.beat && Math.sign(fromHome) === s.dir) s.dir = -s.dir;
      out.vx = s.dir * F.drift; out.vy = hold;
      if (alive && d < F.sight) { s.dir = Math.sign(dx) || s.dir; enter(s, 'notice'); }
      return;
    case 'notice': out.vy = hold; if (s.t >= F.notice) enter(s, 'approach'); return;
    case 'approach': {
      if (!alive || d > F.lose) { enter(s, 'patrol'); return; }
      s.dir = Math.sign(dx) || s.dir;
      const tx = dx - s.dir * F.perch, ty = dy + F.hover; // the perch: above and short of the player
      const m = Math.hypot(tx, ty) || 1;
      out.vx = (tx / m) * Math.min(F.approach, m * 3); out.vy = (ty / m) * Math.min(F.approach, m * 3);
      if (m < 0.6 && d < F.diveRange) enter(s, 'telegraph');
      return;
    }
    case 'telegraph':
      out.vy = 0.5; // rears up
      if (s.t >= F.telegraph) { const m = Math.hypot(dx, dy) || 1; s.ax = dx / m; s.ay = Math.min(-0.25, dy / m); const n = Math.hypot(s.ax, s.ay); s.ax /= n; s.ay /= n; enter(s, 'lunge'); s.lungeHit = false; }
      return;
    case 'lunge': out.vx = s.ax * F.diveSpeed; out.vy = s.ay * F.diveSpeed; if (s.t >= F.dive || s.lungeHit) enter(s, 'recover'); return;
    case 'recover': out.vx = -s.ax * 1.5; out.vy = 2.2; if (s.t >= F.recover) enter(s, 'approach'); return;
  }
}

// Arc (the drowned city's power, from the Undertow's death): chain lightning from the figure to the nearest target,
// then hop to the next nearest unhit target. Evolutions: 3 hops, then 8, then forks (every struck target throws two
// bolts; at most ARC.forkCap strikes in all).
export const ARC = { cooldown: 1.1, reach: 6.5, hop: 4.6, damage: 2, hops: [3, 8, 8], forkCap: 16 };
/** Arc level from the progression: 1 with the power, +1 for each evolution bought. */
export const arcLevel = (powers: Set<string>, lv: (id: string) => number): number => (powers.has('arc') ? 1 + lv('arcChain') + lv('arcFork') : 0);

/**
 * The bolts of one Arc cast: [from, to] pairs, from -1 = the figure at (x, y), else a target index. Nearest first,
 * deterministic. Level 1: a chain of 3; level 2: a chain of 8; level 3: forks (each struck target throws two).
 */
export function arcChain(x: number, y: number, targets: { x: number; y: number }[], level: number): [number, number][] {
  if (level < 1) return [];
  const hit = new Set<number>(), out: [number, number][] = [];
  const nearest = (fx: number, fy: number, r: number, n: number) => targets.map((t, i) => [i, Math.hypot(t.x - fx, t.y - fy)] as const)
    .filter(([i, d]) => !hit.has(i) && d <= r).sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, n).map(([i]) => i);
  const first = nearest(x, y, ARC.reach, 1)[0];
  if (first === undefined) return out;
  hit.add(first); out.push([-1, first]);
  if (level < 3) {
    let at = first;
    for (let k = 1; k < ARC.hops[level - 1]; k++) { const n = nearest(targets[at].x, targets[at].y, ARC.hop, 1)[0]; if (n === undefined) break; hit.add(n); out.push([at, n]); at = n; }
    return out;
  }
  const queue = [first];
  while (queue.length && out.length < ARC.forkCap) {
    const at = queue.shift()!;
    for (const n of nearest(targets[at].x, targets[at].y, ARC.hop, 2)) { if (out.length >= ARC.forkCap) break; hit.add(n); out.push([at, n]); queue.push(n); }
  }
  return out;
}

// Gravity Well (the Geode's gift): a point of collapse cast ahead. For its hold it drags enemies (and loose debris)
// in and holds them reeling; then it detonates, striking everything inside. Enemies held in a well take Arc from each
// other: a bolt that strikes one held enemy leaps to every other one held. Upgrades: a wider pull, then the
// detonation's debris orbits the figure as a shield that turns hits.
// Time Dilation (the Tempest's gift): the world slows round the figure, which keeps its own time. Enemies, bosses,
// projectiles, the Well's hold, weather and particles step on world time (DT × scale); the controller, attack, dash
// and every cooldown step on the figure's own. Upgrades: longer, then afterimages left along its path that strike.
export const DILATION = { cooldown: 10, time: [3.2, 4.8], scale: 0.3, ramp: 0.3, echoEvery: 0.1, echoLife: 0.6, echoDamage: 1, echoReach: 0.55, bossEvery: 0.5 };
export const dilationLevel = (powers: Set<string>, lv: (id: string) => number): number => (powers.has('dilation') ? 1 + lv('dilateLong') + lv('dilateEcho') : 0);
export const dilationTime = (level: number): number => DILATION.time[level >= 2 ? 1 : 0];
/** World time scale t s into a dilation lasting dur s: eases down over the ramp, holds, eases back up at the end. */
export function dilationScale(t: number, dur: number): number {
  if (!(t >= 0 && t < dur)) return 1;
  const k = Math.min(1, t / DILATION.ramp, (dur - t) / DILATION.ramp), e = k * k * (3 - 2 * k);
  return 1 - (1 - DILATION.scale) * e;
}

/** Dilation state: the figure keeps it and ticks it on its own time; the world reads scale. */
export interface DilationState { bossAt?: number; bossId?: number; level: number; cd: number; t: number; dur: number; scale: number; acc: number; echoes: { x: number; y: number; t: number; id: number }[] }
export const newDilation = (): DilationState => ({ level: 0, cd: 0, t: -1, dur: 0, scale: 1, acc: 0, echoes: [] });
/** One figure tick (dt is the figure's, never scaled): a press starts it off cooldown; the scale eases down and back;
 * afterimages are left every echoEvery s and age out. Returns 'start' or 'end' on those ticks. */
export function tickDilation(s: DilationState, dt: number, press: boolean, alive: boolean, x: number, y: number, nextId: () => number): 'start' | 'end' | null {
  let ev: 'start' | 'end' | null = null;
  s.cd = Math.max(0, s.cd - dt);
  if (press && s.level > 0 && s.cd === 0 && s.t < 0 && alive) { s.t = 0; s.dur = dilationTime(s.level); s.cd = DILATION.cooldown; s.acc = 0; s.bossAt = undefined; ev = 'start'; } // each cast strikes a boss afresh
  if (s.t >= 0 && (s.t += dt) >= s.dur) { s.t = -1; ev = 'end'; }
  s.scale = s.t >= 0 ? dilationScale(s.t, s.dur) : 1;
  // On a boss the afterimages strike as one, once per DILATION.bossEvery: a crowd of them is not a crowd of swings.
  if (s.t >= 0 && !(s.t - (s.bossAt ?? -9) < DILATION.bossEvery)) { s.bossAt = s.t; s.bossId = nextId(); }
  if (s.t >= 0 && (s.acc += dt) >= DILATION.echoEvery) { s.acc -= DILATION.echoEvery; s.echoes.push({ x, y, t: 0, id: nextId() }); }
  for (let i = s.echoes.length - 1; i >= 0; i--) if ((s.echoes[i].t += dt) >= DILATION.echoLife) s.echoes.splice(i, 1);
  return ev;
}
/** Afterimages strike only at the third level. */
export const echoesStrike = (level: number): boolean => level >= 3;

export const WELL = { cooldown: 5, cast: 3.2, radius: [3.4, 5.0], pull: 9, hold: 1.25, damage: 3, shield: 3, shieldTime: 10 };
export const wellLevel = (powers: Set<string>, lv: (id: string) => number): number => (powers.has('well') ? 1 + lv('wellRadius') + lv('wellShield') : 0);
export const wellRadius = (level: number): number => WELL.radius[level >= 2 ? 1 : 0];
/** Where a Well cast from x lands: ahead of the figure, or under a target (a boss phase only the Well ends) within reach either way. */
export const wellAt = (x: number, facing: number, level: number, target: number | null): number =>
  target !== null && Math.abs(target - x) <= WELL.cast + wellRadius(level) ? target : x + facing * WELL.cast;

/** Pull toward the well at (wx, wy) on something at (x, y): a velocity, strongest near the rim's inside, 0 outside. */
export function wellPull(x: number, y: number, wx: number, wy: number, r: number, out: { vx: number; vy: number }): boolean {
  const dx = wx - x, dy = wy - y, d = Math.hypot(dx, dy);
  if (d > r || d < 1e-4) { out.vx = out.vy = 0; return d <= r; }
  const k = WELL.pull * Math.min(1, d / 0.8) * (0.4 + 0.6 * (1 - d / r));
  out.vx = (dx / d) * k; out.vy = (dy / d) * k;
  return true;
}

/** Arc through a well: every target the chain strikes that is held passes the bolt to every other held target. */
export function arcThroughWell(chain: [number, number][], held: Set<number>): [number, number][] {
  if (held.size < 2) return chain;
  const hit = new Set(chain.map(([, b]) => b)), out = chain.slice();
  for (const [, b] of chain) if (held.has(b)) for (const h of held) if (!hit.has(h)) { hit.add(h); out.push([b, h]); }
  return out;
}

/** The orbiting debris shield turns one hit per piece while it lasts. Returns true if the hit was turned. */
export function shieldTurns(s: { shield: number; shieldT: number }): boolean {
  if (s.shield <= 0 || s.shieldT <= 0) return false;
  s.shield--;
  return true;
}

/** Nova (the core): hold to gather light, release at full charge to burst over the whole screen. Level 2 charges
 * faster; level 3 leaves a burning field where it went off. The charge runs on the figure's time, the field on the world's. */
export const NOVA = { charge: [1.4, 0.8], cooldown: 6, radius: 13, damage: 6, burnTime: 3, burnTick: 0.3, burnR: 4.5, burnDamage: 1, slow: 0.5 };
export const novaLevel = (powers: Set<string>, lv: (id: string) => number): number => (powers.has('nova') ? 1 + lv('novaFast') + lv('novaBurn') : 0);
export const novaCharge = (level: number): number => NOVA.charge[level >= 2 ? 1 : 0];
/** Indices of the targets a burst at (x, y) reaches. */
export function novaReach(T: { x: number; y: number }[], x: number, y: number, r = NOVA.radius): number[] {
  const out: number[] = [];
  T.forEach((t, i) => { if (Math.hypot(t.x - x, t.y - y) <= r) out.push(i); });
  return out;
}
/** One tick of the Nova: held gathers (t from 0), a release at full charge bursts and starts the cooldown, short of it cancels. */
export function tickNova(s: { level: number; cd: number; t: number }, held: boolean, dt: number, alive: boolean): 'charge' | 'burst' | 'cancel' | null {
  s.cd = Math.max(0, s.cd - dt);
  if (s.t < 0) { if (held && s.level > 0 && s.cd === 0 && alive) { s.t = 0; return 'charge'; } return null; }
  if (held && alive) { s.t += dt; return null; }
  const full = s.t >= novaCharge(s.level);
  s.t = -1;
  if (!full) return 'cancel';
  s.cd = NOVA.cooldown;
  return 'burst';
}

/** Level power-ups: picked up from the ground, they last until the end of the level. Overcharge doubles the light's
 * radius and every damage; Swarm, motes orbit and strike the nearest foe; Prism, every swing splits into three; Magnet,
 * motes fly in from afar; Phoenix, one free revive at zero health, with a shockwave. */
export type PowerUp = 'overcharge' | 'swarm' | 'prism' | 'magnet' | 'phoenix';
export const POWERUPS: PowerUp[] = ['overcharge', 'swarm', 'prism', 'magnet', 'phoenix'];
export const BOON = { overcharge: 2, swarmEvery: 0.55, swarmReach: 6, swarmDamage: 1, prismRise: 1.1, magnet: 14, phoenixR: 7, phoenixDamage: 4, pickR: 1.2 };
/** Heights (from the swing's) of the swing's beams: one, or three with Prism. */
export const prismBeams = (on: boolean): number[] => (on ? [0, BOON.prismRise, -BOON.prismRise] : [0]);
/** Zero health: Phoenix (once) brings the figure back where it stands; otherwise back to the checkpoint. */
export function phoenixSaves(ups: Set<PowerUp>): boolean { return ups.delete('phoenix'); }
