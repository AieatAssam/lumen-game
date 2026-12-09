// Review 7, major 3: every boss is won by a naive player who knows only generic moves (walk up to it, strike when
// close, jump what glows under its feet) and does whatever the fight's prompt says (game/needs.ts, the same table the
// game prompts from). With the prompts taken away it must not beat the Tempest, whose soar only the Well ends: so the
// prompts are what teaches it. Pure rules, like check-telegraph-sim.ts.
import assert from 'node:assert/strict';
import { bossHits, hitBoss, newBoss, stepBoss, bossZones } from '../src/game/boss.ts';
import { undertowHits, hitUndertow, newUndertow, stepUndertow, undertowZones } from '../src/game/undertow.ts';
import { geodeHits, hitGeode, newGeode, stepGeode, geodeZones } from '../src/game/geode.ts';
import { tempestHits, hitTempest, newTempest, stepTempest, tempestZones, wellTempest } from '../src/game/tempest.ts';
import { heartHits, hitHeart, newHeart, stepHeart, heartZones, wellHeart } from '../src/game/heart.ts';
import { bossNeed } from '../src/game/needs.ts';
import { ARC, NOVA, WELL, wellRadius, wellAt, COMBAT } from '../src/game/combat.ts';
import { LevelData } from '../src/world/levelgen.ts';

const DT = 1 / 60;
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const B: Record<string, Any> = {
  forest: { mk: newBoss, step: stepBoss, hits: bossHits, zones: bossZones, hit: hitBoss, at: 22 },
  city: { mk: newUndertow, step: stepUndertow, hits: undertowHits, zones: undertowZones, hit: hitUndertow, at: 22 },
  caverns: { mk: newGeode, step: stepGeode, hits: geodeHits, zones: geodeZones, hit: hitGeode, at: 24 },
  peaks: { mk: newTempest, step: stepTempest, hits: tempestHits, zones: tempestZones, hit: hitTempest, at: 24, well: wellTempest },
  core: { mk: newHeart, step: stepHeart, hits: heartHits, zones: heartZones, hit: hitHeart, at: 24, well: wellHeart },
};
const HEIGHTS = [0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8];

export function naive(biome: string, seed: number, prompts: boolean, limit = 600): { won: boolean; time: number; hits: number } {
  const K = B[biome], arena = new LevelData(seed, biome as never).arena, s = K.mk(arena.x0 + K.at, seed);
  let x = arena.x0 + 1, h = 0, vy = 0, inv = 0, dashT = 0, dashDir = 1, atkCd = 0, arcCd = 0, wellCd = 0, novaCd = 0, id = 1, hits = 0;
  for (let k = 0; k < limit / DT; k++) {
    const n = prompts ? bossNeed(biome, s, true) : null, does = (a: string) => n?.act === a || n?.also === a, bx = s.x, face = Math.sign(bx - x) || 1;
    const zs = K.zones(s, arena), under = zs.some((z: Any) => x > z.x0 - 0.6 && x < z.x1 + 0.6);
    let goal = bx - face * 1.2; // generic: walk up to it
    if (n?.act === 'arc') goal = Math.abs(bx - x) < ARC.reach - 1 ? x : bx - face * 3;
    if (dashT > 0) { x += dashDir * 22 * DT; dashT -= DT; }
    else if (Math.abs(goal - x) > 0.2) x += Math.sign(goal - x) * Math.min(Math.abs(goal - x), 6 * DT);
    x = Math.min(arena.x1 - 1, Math.max(arena.x0 + 0.5, x));
    if (under && h === 0 && n?.act !== 'dash') vy = 9; // jump what glows underfoot
    if (n?.act === 'dash' && under && dashT <= 0) { dashT = 0.3; dashDir = face; inv = Math.max(inv, 0.35); }
    h = Math.max(0, h + vy * DT); vy = h > 0 ? vy - 25 * DT : 0;
    atkCd -= DT; arcCd -= DT; wellCd -= DT; novaCd -= DT;
    if (atkCd <= 0 && Math.abs(bx - x) < 2.5) { atkCd = 0.35; for (const y of [h + 1.1]) K.hit(s, x, x + face * COMBAT.attackRange, y, COMBAT.attackDamage, id++); }
    if (does('arc') && arcCd <= 0 && Math.abs(bx - x) < ARC.reach) { arcCd = ARC.cooldown; const i = id++; for (const y of HEIGHTS) K.hit(s, bx - 0.1, bx + 0.1, y, ARC.damage, i); }
    // The Well through the game's own aiming (wellAt), cast from wherever the walk has got to, facing whichever way.
    if (does('well') && wellCd <= 0) { wellCd = WELL.cooldown; K.well(s, wellAt(x, k % 2 ? 1 : -1, 2, n ? bx : null), wellRadius(2)); }
    if (does('nova') && novaCd <= 0) { novaCd = NOVA.cooldown; K.hit(s, x - NOVA.radius, x + NOVA.radius, 4, NOVA.damage, id++, true); }
    K.step(s, DT, x, true, arena);
    inv -= DT;
    K.hits(s, x, h, () => { if (inv <= 0) { hits++; inv = 1; } }, arena);
    if (s.landed && inv > 0.9) s.landed = false;
    if (s.mode === 'dead') return { won: true, time: k * DT, hits };
  }
  return { won: false, time: limit, hits };
}

for (const biome of Object.keys(B)) for (const seed of [1, 7, 42]) {
  const r = naive(biome, seed, true);
  console.log(`check-naive: ${biome} seed ${seed}: following the prompts, ${r.won ? `won in ${r.time.toFixed(0)} s (${r.hits} hits taken)` : 'timed out'}`);
  assert.ok(r.won, `${biome} seed ${seed}: a player following the fight prompts must win`);
}
const blind = naive('peaks', 1, false, 400);
assert.ok(!blind.won, 'without the prompts the naive player must not bring the Tempest down (the check would not notice a missing prompt)');
console.log('check-naive: the Tempest without prompts: timed out (the soar is only ended by what the prompt says)');
// The Well's own radius decides: an upgraded 5 m Well cast 4 m off-centre drags the soaring Tempest (and the high
// Heart) down; a 3.4 m one at 4 m does not.
for (const [mk, well, mode] of [[newTempest, wellTempest, 'soar'], [newHeart, wellHeart, 'drift']] as const) {
  const a = (mk as Any)(100, 1); a.mode = mode; const b = (mk as Any)(100, 1); b.mode = mode;
  assert.ok((well as Any)(a, 104, wellRadius(2)) && !(well as Any)(b, 104, wellRadius(1)), `${mode}: the Well's radius decides`);
}
console.log('check-naive: a 5 m Well 4 m off-centre brings the Tempest and the Heart down; a 3.4 m one does not');
// Review 7 minor: a staggered Tempest with its balls parked off the world submits no phantom strips.
{ const arena = new LevelData(1, 'peaks').arena, s = newTempest(arena.x0 + 24, 1); s.mode = 'stagger'; s.balls = [-1e9, 1e9];
  const zs = tempestZones(s, arena); assert.equal(zs.length, 0, `parked balls drew ${JSON.stringify(zs)}`); console.log('check-naive: parked Tempest balls draw nothing'); }
// Review 9: the Tempest's 'strike' line only when a ground swing would land (the game's hit test), not at 2.72 m.
{ const s = newTempest(100, 1); s.mode = 'stagger'; s.y = 2.72; const hi = bossNeed('peaks', s, true)?.id; s.y = 1.6; const lo = bossNeed('peaks', s, true)?.id;
  assert.ok(hi !== 'tempest-low' && lo === 'tempest-low', `heart 2.72 m: ${hi}; 1.6 m: ${lo}`); console.log(`check-naive: Tempest heart 2.72 m says ${hi}, 1.6 m says ${lo}`); }
// Review 10: at every heart height, 'strike' is said exactly when a grounded swing, at the game's real height above the
// floor (the body centre CHAR_FOOT over the feet, + 0.2: 0.82 m), lands; the review's 2.38 m heart is not one.
{ const { CHAR_FOOT } = await import('../src/game/controller.ts'); let wrong = '';
  for (const mode of ['grounded', 'downed', 'stagger'] as const) for (let y = 0.4; y <= 4; y += 0.02) {
    const s = newTempest(100, 1); s.mode = mode; s.t = 0.01; s.y = y; const says = bossNeed('peaks', s, true)?.id === 'tempest-low';
    const lands = hitTempest({ ...s }, s.x - COMBAT.attackRange, s.x + COMBAT.attackRange, CHAR_FOOT + 0.2, 1, 7) > 0;
    if (says !== lands) wrong ||= `${mode} at ${y.toFixed(2)} m: says strike ${says}, a swing lands ${lands}`;
  }
  const s = newTempest(100, 1); s.mode = 'stagger'; s.t = 0.01; s.y = 2.38;
  assert.ok(!wrong && bossNeed('peaks', s, true)?.id !== 'tempest-low', wrong || 'the 2.38 m heart says strike');
  console.log('check-naive: the Tempest says strike exactly where a real-height grounded swing lands (0.4-4 m, three modes)'); }
