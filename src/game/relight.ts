// Relighting: landmarks (braziers, lamps, ember trees) catch fire when the player passes close or dashes through.
// Pure logic, erasable TypeScript only, so checks run it under Node's type stripping.

/** Horizontal reach (m) that relights a landmark on foot, and while dashing (the streak ignites what it passes). */
export const RELIGHT_REACH = 1.6;
export const RELIGHT_DASH = 3.2;
/** Motes a landmark drops, once, when relit. */
export const RELIGHT_MOTES = 3;

/**
 * Relights every unlit landmark within reach of x: adds its id to relit and calls onRelit for it. Ember trees stand
 * further back, so their reach is wider. Returns how many were relit.
 */
export function relightNear(marks: Iterable<{ id: string; kind: string; x: number }>, x: number, dashing: boolean, relit: Set<string>, onRelit?: (id: string) => void): number {
  let n = 0;
  for (const m of marks) {
    if (relit.has(m.id)) continue;
    const reach = (dashing ? RELIGHT_DASH : RELIGHT_REACH) + (m.kind === 'emberTree' ? 1 : 0);
    if (Math.abs(m.x - x) > reach) continue;
    relit.add(m.id); n++;
    onRelit?.(m.id);
  }
  return n;
}
