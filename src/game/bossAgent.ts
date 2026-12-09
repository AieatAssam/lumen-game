// A rule-based player for the boss fight: dodges what is telegraphed, strikes the open core, otherwise keeps out of
// the slam's reach. Never dashes. scripts/check-boss.ts proves the fight with it; ?demo=boss plays it in the game.
// Other bosses (the demo in every biome) lack waves and marks: read as none.
// Erasable TypeScript only.
import { BOSS, coreOpen, coreX, type Arena, type BossState } from './boss.ts';

/** x: player x; facing: last direction of travel; tick: simulation tick (attack is a press, so it is released every
 * other tick). Returns the input for this tick. */
export function bossAgent(b: BossState, x: number, facing: number, arena: Arena, tick: number): { move: number; jump: boolean; attack: boolean } {
  let move = 0, attack = false;
  const toB = Math.sign(b.x - x) || 1;
  const awayFrom = (ax: number) => { let d = Math.sign(x - ax) || -toB; if ((d > 0 && x > arena.x1 - 2.5) || (d < 0 && x < arena.x0 + 1.5)) d = -d; return d; };
  if (b.mode === 'slamTele' && Math.abs(x - b.slamX) < BOSS.slamR + 1.0) move = awayFrom(b.slamX);
  else if (b.mode === 'rainTele' || (b.mode === 'rain' && b.t < BOSS.rainLive)) {
    let best = x, bd = Infinity;
    for (let k = 0; k + 1 < (b.marks?.length ?? 0); k++) { const g = (b.marks[k] + b.marks[k + 1]) / 2; if (Math.abs(g - x) < bd) { bd = Math.abs(g - x); best = g; } }
    if (Math.abs(best - x) > 0.15) move = Math.sign(best - x);
  } else if (coreOpen(b)) {
    const cx = coreX(b), want = cx - toB * 1.1;
    if (Math.abs(want - x) > 0.25) move = Math.sign(want - x);
    else if (facing !== Math.sign(cx - x)) move = Math.sign(cx - x) * 0.3;
    else attack = tick % 2 === 0;
  } else if (b.mode !== 'dormant' && b.mode !== 'dead') {
    let want = b.x - toB * 4.6;
    // Cornered against the arena's ends: walk under the body to the open side (it does not block).
    if (want < arena.x0 + 3 || want > arena.x1 - 3) want = b.x + toB * 4.6;
    if (Math.abs(want - x) > 0.4) move = Math.sign(want - x);
  } else if (b.mode === 'dormant') move = 1; // walk in and wake it
  const sweepSoon = b.mode === 'sweepTele' && b.t > BOSS.sweepTele[b.phase] - 0.12;
  const waveNear = (b.waves ?? []).some((w) => w.live && w.dir * (x - w.x) > 0 && w.dir * (x - w.x) < 1.3);
  return { move, jump: sweepSoon || waveNear || b.mode === 'sweep', attack };
}
