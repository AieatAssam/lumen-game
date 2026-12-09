// Damaging zones as data: each boss lists the hitboxes live this tick, and the same list decides the hit and draws the
// warning (render/telegraph.ts) on every tier, so no attack's only cue is particles and the two cannot drift apart.
/** A live hitbox: x0..x1, up to height h above the floor (Infinity: any height); a hit knocks back from `from`.
 * `once` (a travelling wave): the hit spends this zone only, not the attack. */
export interface Zone { x0: number; x1: number; h: number; from: number; once?: () => void }

export const zone = (x: number, half: number, h: number, from: number, once?: () => void): Zone => ({ x0: x - half, x1: x + half, h, from, once });

/** The first zone holding the player (x px, feet h above the floor) lands: one hit per attack (s.landed). */
export function hitZones(s: { landed: boolean }, zones: Zone[], px: number, h: number, hit: (fromX: number) => void): void {
  if (s.landed) return;
  for (const z of zones) if (px > z.x0 && px < z.x1 && h < z.h) { if (z.once) z.once(); else s.landed = true; hit(z.from); return; }
}
