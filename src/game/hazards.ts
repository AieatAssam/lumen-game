// Damaging zones as data: each boss lists the hitboxes live this tick, and the same list decides the hit and draws the
// warning (render/telegraph.ts) on every tier, so no attack's only cue is particles and the two cannot drift apart.
/** A live hitbox: x0..x1, up to height h above the floor (Infinity: any height); a hit knocks back from `from`.
 * `once` (a travelling wave): the hit spends this zone only, not the attack. */
export interface Zone { x0: number; x1: number; h: number; from: number; once?: () => void; /** A warning only (the windup): drawn, never hurts. */ warn?: boolean; /** Not a hazard: where the needed power lands (drawn cool, floor only). */ cue?: boolean }

export const zone = (x: number, half: number, h: number, from: number, once?: () => void): Zone => ({ x0: x - half, x1: x + half, h, from, once });

/** The first zone holding the player (x px, feet h above the floor) lands: one hit per attack (s.landed). */
export function hitZones(s: { landed: boolean }, zones: Zone[], px: number, h: number, hit: (fromX: number) => void): void {
  if (s.landed) return;
  for (const z of zones) if (!z.warn && px > z.x0 && px < z.x1 && h < z.h) { if (z.once) z.once(); else s.landed = true; hit(z.from); return; }
}

/** A warning zone: where an attack whose windup has begun will hurt. */
export const warn = (x0: number, x1: number, h: number): Zone => ({ x0: Math.min(x0, x1), x1: Math.max(x0, x1), h, from: 0, warn: true });
/** The lane a travelling attack starting at x will sweep, to the arena's end in direction dir (both ways: dir 0). */
export const lane = (x: number, dir: number, h: number, a: { x0: number; x1: number }, half = 0): Zone[] =>
  dir === 0 ? [warn(a.x0, a.x1, h)] : [warn(x - dir * (half + 0.2), dir > 0 ? a.x1 : a.x0, h)]; // from the hitbox's back edge

/** Every zone cut to the arena: the one list both the hit and the warning come from, so damage never lands outside
 * the arena or outside what is drawn. */
export const clip = (zs: Zone[], a?: { x0: number; x1: number }): Zone[] =>
  !a ? zs : zs.map((z) => ({ ...z, x0: Math.max(z.x0, a.x0), x1: Math.min(z.x1, a.x1) })).filter((z) => z.x1 > z.x0);

/** The one strike memory every target shares (crawlers, flyers, all five bosses): a strike id lands once per target,
 * and the last few ids are remembered, so overlapping strikes (Time Dilation's echoes) cannot re-enable each other. */
export interface Struck { lastStrike: number; recent?: number[] }
export const struckBy = (s: Struck, id: number): boolean => s.lastStrike === id || !!s.recent?.includes(id);
export function markStruck(s: Struck, id: number): void { s.lastStrike = id; (s.recent ??= []).push(id); if (s.recent.length > 8) s.recent.shift(); }

/** One opening takes at most `max` (a share of the boss's whole): no single power, however upgraded, ends a fight
 * inside one opening. An opening is one stay in a mode: each boss's enter() counts `win` up, and a new count is a new
 * budget (never inferred from hit timing: strikes at the same moment of each recovery are each a new opening). */
export interface Opening { mode: string; t: number; win?: number; open?: { w: number; d: number } }
export function capOpening(s: Opening, dmg: number, max: number): number {
  const w = s.win ?? 0;
  if (!s.open || s.open.w !== w) s.open = { w, d: 0 };
  const d = Math.max(0, Math.min(dmg, max - s.open.d)); s.open.d += d;
  // Spent: the opening ends now, as its own clock would end it (every open mode leaves on s.t past its length), so
  // the boss never looks open, or is prompted as open, while it takes nothing.
  if (s.open.d >= max - 1e-9) s.t = 1e3;
  return d;
}
/** The share of a boss's whole that one opening can take. */
export const OPENING_SHARE = 0.6;
/** A falling strike (shard, cinders, spear tip, slam hand) is drawn landing over the last DROP s of its telegraph, so
 * it is on the floor when its hitbox goes live at the strike's first tick. */
export const DROP = 0.12;
/** Smoothstep (0 at a, 1 at b), for drawn curves the rules also read. */
export const ease = (x: number, a: number, b: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
