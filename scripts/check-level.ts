// Completability and determinism of the generated ash-forest level (src/world/levelgen.ts). Run: npm run check.
//
// For each seed the whole level is assembled from its chunks and searched as a graph:
//  - nodes are standable surfaces (runs of terrain or block tops the body can walk along) and wall contacts
//    (a block face at a height, 0.25 m steps);
//  - edges come from flights of the real controller (stepController, TUNING) launched from points near every surface
//    end, in both directions, with run-up only where the surface allows it, and a fixed set of inputs (jump held for
//    1, 5, 12 ticks or throughout; steering forward or not), plus walking off edges, sliding down walls, and wall jumps
//    off every wall contact. The body is the capsule's bounding box, slightly widened; a ceiling bump stops the rise;
//    landing with the centre beyond a block's edge, or touching a terrain face, gives up that flight. No coyote time,
//    no dash. Every simplification can only lose paths, never invent them.
// The level passes if the arena is reachable from the start and every reachable node can still reach the arena
// without dying (no pocket, no dead end). Fails print the seed and the position.
import assert from 'node:assert/strict';
import { CHAR_FOOT, CHAR_RADIUS, GUST, newMoveState, stepController, TUNING, tuningFor, type MoveState } from '../src/game/controller.ts';
import { COMBAT, CRAWLER, dashMotion } from '../src/game/combat.ts';
import { ENVELOPE, SIM_DT } from '../src/world/envelope.ts';
import { searchLevel, BW, FOOT, CLEAR } from '../src/world/route.ts';
import { baseHeight, CHUNK, generateChunk, LEVEL_CHUNKS, LEVEL_X0, LevelData, LIFT_THICK, LIMITS, MOVER, type ChunkData, SAMPLES, START_X, STEP, type Box } from '../src/world/levelgen.ts';

const SEEDS = Number(process.env.SEEDS ?? 16);
const STEP_UP = 0.28;            // largest rise the body walks up between samples (50° slope limit over 0.25 m)

interface Surface { x0: number; x1: number; y: (x: number) => number; box: number }
interface Policy { v0: number; move: number; hold: number }

// gust: the storm peaks' gust zones blowing at full strength for the whole search (the worst case: every flight
// launched or passing through a zone drifts back at GUST.drift; feet on the ground grip, a dash cuts through).
// lift: the core's lifts frozen at that share of their travel (0 low, 1 high); the core is proved at 0, 0.5 and 1, so
// no crossing depends on catching a lift at the right moment. Gravity zones always apply (they do not cycle).
function verify(lv: LevelData, dash = lv.biome !== 'forest', gust = false, lift = 1, sunk = 0): { ok: true; nodes: number; flights: number } | { ok: false; why: string } {
  // The search itself lives in src/world/route.ts: the game's lessons read the same graph this proves.
  let g: ReturnType<typeof searchLevel>;
  try { g = searchLevel(lv, dash, gust, lift, sunk); } catch (e) { return { ok: false, why: (e as Error).message }; }
  const { surfaces, edges, reached, hAt, killAt, overlap, surfaceAt } = g;
  // The goal is the exit itself (arena.x1 - 4, where the game leaves the biome), not the arena's entrance: the route
  // must run on through the boss's wake point and the arena floor (a wall inside the arena used to pass).
  const exitX = lv.arena.x1 - 4;
  // The game leaves when the body's centre is past exitX (strictly): a wall face a hair beyond it stops the body short
  // (Rapier keeps a skin), so the surface must carry the centre clearly past it.
  // Any reached ground ending past it counts: the live rule fires mid-air too (a pit on the exit is crossed by a jump).
  const goal = (n: number) => n < surfaces.length && surfaces[n].x1 >= exitX + 0.05;
  const rev = new Map<number, number[]>();
  for (const n of reached) for (const m of edges[n]) { let l = rev.get(m); if (!l) rev.set(m, l = []); l.push(n); }
  const back = new Set<number>([...reached].filter(goal)), bq = [...back];
  if (!bq.length) {
    const far = [...reached].filter((n) => n < surfaces.length).reduce((a, n) => Math.max(a, surfaces[n].x1), -Infinity);
    return { ok: false, why: `arena unreachable: the search stops at x ${far.toFixed(2)}, y ${hAt(far).toFixed(2)} (chunk ${LevelData.indexAt(far)}, ${lv.chunk(LevelData.indexAt(far + 1)).section} ahead)` };
  }
  while (bq.length) { const n = bq.pop()!; for (const m of rev.get(n) ?? []) if (!back.has(m)) { back.add(m); bq.push(m); } }
  // Only footings count as traps: a wall contact with no way back is a slide into a lethal pit (a death and a respawn,
  // like any missed jump) or onto a footing, which is judged here itself.
  for (const n of reached) if (n < surfaces.length && !back.has(n)) {
    const x = surfaces[n].x0;
    return { ok: false, why: `trapped: surface x ${x.toFixed(2)}..${surfaces[n].x1.toFixed(2)} y ${surfaces[n].y(x).toFixed(2)} (chunk ${LevelData.indexAt(x)}, ${lv.chunk(LevelData.indexAt(x)).section}) cannot reach the arena` };
  }
  // Required pickups: the core's Nova orb (the final fight needs it) hangs 1.4 m over the terrain at its x, so that
  // terrain must be reached ground the body stands on (not a pit under a bridge, the orb below the kill plane).
  if (lv.biome === 'core') {
    const nx = lv.restSpots().find((x) => x > lv.arena.x0 / 2) ?? lv.arena.x0 - 20;
    const s = surfaceAt(nx, hAt(nx), -1);
    if (s < 0 || !reached.has(s) || hAt(nx) < killAt(nx) + 0.5) return { ok: false, why: `Nova orb at x ${nx.toFixed(2)} not over reached standing ground` };
  }
  // Every respawn point (rest spots and the arena's, as the game uses them) is open terrain the search reached: the
  // whole body fits there, no block over it, no pit under it.
  for (const rx of [...lv.restSpots(), lv.arena.x0 + 2]) {
    const s = surfaceAt(rx, hAt(rx), -1);
    if (s < 0 || !reached.has(s) || overlap(rx - BW, rx + BW, hAt(rx) + 0.02, hAt(rx) + CLEAR) >= 0 || hAt(rx) < killAt(rx) + 0.5) return { ok: false, why: `respawn point x ${rx.toFixed(2)} is not open reached ground` };
  }
  // Every power-up hangs over ground the search reached, and from which the arena is still reached.
  for (const u of lv.powerUps()) if (![...reached].some((n) => n < surfaces.length && u.x >= surfaces[n].x0 && u.x <= surfaces[n].x1 && Math.abs(surfaces[n].y(u.x) - hAt(u.x)) < 0.3))
    return { ok: false, why: `power-up ${u.kind} at x ${u.x.toFixed(2)} on ground the search never reached` };
  // Crawlers keep clear of every obstacle, their own chunk's and the neighbours'.
  for (let i = 0; i < LEVEL_CHUNKS; i++) for (const x of lv.chunk(i).crawlers) {
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS) for (const [a, b] of lv.chunk(j).features)
      if (x > a - CRAWLER.patrolRange - 2 && x < b + CRAWLER.patrolRange + 2) return { ok: false, why: `crawler at x ${x.toFixed(2)} within reach of an obstacle ${a.toFixed(2)}..${b.toFixed(2)}` };
  }
  return { ok: true, nodes: reached.size, flights: g.flights() };
}

// 1. Determinism: chunks generated twice, in order, in reverse and shuffled, on fresh levels, are identical.
const ser = (seed: number, i: number) => JSON.stringify(generateChunk(seed, i), (_, v) => (v instanceof Float32Array ? Array.from(v) : v));
for (const seed of [1, 2, 77, 123456, 0x7fffffff]) {
  const order = Array.from({ length: LEVEL_CHUNKS }, (_, i) => i);
  const a = order.map((i) => ser(seed, i));
  const rev = [...order].reverse().map((i) => [i, ser(seed, i)] as const);
  const shuf = [...order].sort((p, q) => ((p * 7919 + seed) % 31) - ((q * 7919 + seed) % 31));
  const lv = new LevelData(seed);
  for (const i of shuf) lv.chunk(i);
  for (const [i, s] of rev) assert.equal(s, a[i], `seed ${seed}: chunk ${i} differs when generated in reverse`);
  for (const i of shuf) assert.equal(JSON.stringify(lv.chunk(i), (_, v) => (v instanceof Float32Array ? Array.from(v) : v)), a[i], `seed ${seed}: chunk ${i} differs when generated shuffled`);
  assert.notEqual(ser(seed, 20), ser(seed + 1, 20), `seed ${seed}: neighbouring seeds give the same chunk`);
}

// 2. Generator limits sit inside the envelope.
assert.ok(LIMITS.gapMax < ENVELOPE.flatReach - 2 * BW, 'gaps beyond jump reach');
assert.ok(LIMITS.stepMax < ENVELOPE.heldApex, 'steps beyond jump height');
assert.ok(ENVELOPE.chimneyGain(LIMITS.chimneyMin) > 1 && ENVELOPE.chimneyGain(LIMITS.chimneyMax) > 1, 'shaft widths outside the wall-jump envelope');
assert.ok(LIMITS.dashGapMin > ENVELOPE.flatReach && LIMITS.dashGapMax < ENVELOPE.flatReach + ENVELOPE.dashReach - 2 * BW, 'city dash channels outside the jump-plus-dash envelope');
assert.ok(LIMITS.gustGapMax < ENVELOPE.gustReach - 2 * BW && LIMITS.gustGapMax >= LIMITS.gapMin + 0.25, 'gust-zone gaps outside the headwind envelope');
assert.ok(!ENVELOPE.singleWallClimb, 'envelope changed: a single wall can now be climbed (generator assumes shafts)');

// 3. The verifier catches what it must: a level with one chunk replaced by an impossible obstacle fails.
class Edited extends LevelData {
  edit?: (c: ChunkData) => void;
  constructor(seed: number, edit: (c: ChunkData) => void, biome: 'forest' | 'caverns' | 'peaks' | 'core' = 'forest', at = 20) { super(seed, biome); this.edit = edit; this.at = at; }
  at: number;
  override chunk(i: number): ChunkData {
    const c = super.chunk(i);
    if (i === this.at && this.edit && !(c as { edited?: boolean }).edited) { this.edit(c); (c as { edited?: boolean }).edited = true; }
    return c;
  }
}
const plain = (c: ChunkData, biome: 'forest' | 'caverns' | 'peaks' | 'core' = 'forest', seed = 1) => { const b = baseHeight(seed, biome); c.heights.forEach((_, k) => { c.heights[k] = b(c.x0 + k * STEP); }); c.boxes.length = 0; c.pits.length = 0; c.features.length = 0; c.crawlers.length = 0; c.gusts.length = 0; c.lifts.length = 0; c.gravity.length = 0; c.keys.length = 0; c.motes.length = 0; };
const pitIn = (c: ChunkData, u0: number, w: number, floorBelow: number) => {
  const floor = c.heights[Math.round(u0 / STEP)] - floorBelow;
  for (let k = Math.round(u0 / STEP) + 1; k < Math.round((u0 + w) / STEP); k++) c.heights[k] = floor;
  return floor;
};
const mustFail: [string, (c: ChunkData) => void][] = [
  ['a gap wider than the jump', (c) => { plain(c); const f = pitIn(c, 12, ENVELOPE.flatReach + 0.5, 14); c.pits.push({ x0: c.x0 + 12, x1: c.x0 + 12 + ENVELOPE.flatReach + 0.5, floor: f, ember: false }); }],
  ['a single wall taller than the jump', (c) => { plain(c); const t = Math.max(...c.heights) + ENVELOPE.heldApex + 0.6; c.boxes.push({ cx: c.x0 + 16, cy: t / 2 - 5, hx: 2, hy: t / 2 + 5, kind: 'wall' }); }],
  ['a shaft wider than the wall-jump reach', (c) => { plain(c); const t = Math.max(...c.heights) + 4.5; c.boxes.push({ cx: c.x0 + 18, cy: t / 2 - 5, hx: 2, hy: t / 2 + 5, kind: 'wall' }, { cx: c.x0 + 16 - ENVELOPE.chimneyMax - 1 - 1, cy: t + 0.4 - 1.5, hx: 1, hy: 1.9, kind: 'overhang' }); }],
  ['a pocket with a floor, too deep to climb out of', (c) => { plain(c); pitIn(c, 14, 3, ENVELOPE.heldApex + 1); }],
  ['a narrow pocket beside the path (jumpable, but a trap)', (c) => { plain(c); pitIn(c, 14, 1.5, ENVELOPE.heldApex + 1); }],
];
// Review finding 11: a wall inside the arena, past its entrance and before the boss and the exit, must fail.
{
  const lv0 = new LevelData(1), wx = lv0.arena.x0 + 7;
  const r = verify(new Edited(1, (c) => { const h = lv0.height(wx); c.boxes.push({ cx: wx, cy: h + 4, hx: 0.6, hy: 9, kind: 'wall' }); }, 'forest', LevelData.indexAt(wx)));
  assert.ok(!r.ok, 'verifier passed a level with a wall across the arena');
  console.log(`check-level: rejects a wall across the arena: ${(r as { why: string }).why}`);
}
// Review 2, A11: a wall face 0.22 m past the exit (the body stops short of it); a block over the arena's respawn point;
// the core's Nova orb over a pit spanned by a bridge (the orb hangs below the kill plane).
{
  const lv0 = new LevelData(1), ex = lv0.arena.x1 - 4, h = lv0.height(ex);
  const r1 = verify(new Edited(1, (c) => { c.boxes.push({ cx: ex + 0.22 + 0.6, cy: h + 4, hx: 0.6, hy: 9, kind: 'wall' }); }, 'forest', LevelData.indexAt(ex)));
  assert.ok(!r1.ok && /arena unreachable/.test(r1.why), 'verifier passed a wall face 0.22 m past the exit');
  const rx = lv0.arena.x0 + 2, hr = lv0.height(rx);
  const r2 = verify(new Edited(1, (c) => { c.boxes.push({ cx: rx, cy: hr + 1.2, hx: 0.5, hy: 0.4, kind: 'step' }); }, 'forest', LevelData.indexAt(rx)));
  assert.ok(!r2.ok && /respawn point/.test(r2.why), `verifier passed a block over the arena respawn (${(r2 as { why?: string }).why})`);
  const lc = new LevelData(1, 'core'), nx = lc.restSpots().find((x) => x > lc.arena.x0 / 2) ?? lc.arena.x0 - 20;
  const r3 = verify(new Edited(1, (c) => {
    const k0 = Math.round((nx - 1 - c.x0) / STEP), k1 = Math.round((nx + 1 - c.x0) / STEP), top = c.heights[k0];
    for (let k = k0 + 1; k < k1; k++) c.heights[k] = top - 14;
    c.pits.push({ x0: nx - 1, x1: nx + 1, floor: top - 14, ember: false });
    c.boxes.push({ cx: nx, cy: top - 0.25, hx: 1.6, hy: 0.25, kind: 'bridge' });
  }, 'core', LevelData.indexAt(nx)), true);
  assert.ok(!r3.ok && /Nova orb/.test(r3.why), `verifier passed the Nova orb hanging over a bridged pit: ${!r3.ok && r3.why}`);
  console.log(`check-level: rejects ${[r1, r2, r3].map((r) => (r as { why: string }).why).join('; ')}`);
}
// Review 3, B-new 1: a 1.5 m pit centred on the exit is crossed in the air, as the live rule allows: must pass.
{
  const lv0 = new LevelData(1), ex = lv0.arena.x1 - 4;
  const r = verify(new Edited(1, (c) => {
    const k0 = Math.round((ex - 0.75 - c.x0) / STEP), k1 = Math.round((ex + 0.75 - c.x0) / STEP), top = c.heights[k0];
    for (let k = k0 + 1; k < k1; k++) c.heights[k] = top - 14;
    c.pits.push({ x0: ex - 0.75, x1: ex + 0.75, floor: top - 14, ember: false });
  }, 'forest', LevelData.indexAt(ex)));
  assert.ok(r.ok, `verifier rejected an airborne exit crossing: ${!r.ok && r.why}`);
  console.log('check-level: accepts a pit on the exit, crossed in the air');
}
for (const [what, edit] of mustFail) {
  const r = verify(new Edited(1, edit));
  assert.ok(!r.ok, `verifier passed a level with ${what}`);
  if (what.includes('narrow')) assert.match(r.why, /trapped/, 'a side pocket must be reported as a trap');
  console.log(`check-level: rejects ${what}: ${(r as { why: string }).why}`);
}

// The caverns' generator must never leave a trap: a hollow too deep to climb out of fails, as does a chasm too wide
// for a jump plus Flare Dash.
for (const [what, edit] of [
  ['a cavern hollow too deep to climb out of', (c: ChunkData) => { plain(c, 'caverns'); pitIn(c, 14, 4, ENVELOPE.heldApex + 1); }],
  ['a cavern chasm wider than jump plus dash', (c: ChunkData) => { plain(c, 'caverns'); const w = ENVELOPE.flatReach + ENVELOPE.dashReach + 0.5, f = pitIn(c, 10, w, 14); c.pits.push({ x0: c.x0 + 10, x1: c.x0 + 10 + w, floor: f, ember: false }); }],
] as [string, (c: ChunkData) => void][]) {
  const r = verify(new Edited(1, edit, 'caverns'));
  assert.ok(!r.ok, `verifier passed a cavern level with ${what}`);
  console.log(`check-level: rejects ${what}: ${(r as { why: string }).why}`);
}

// 4. Completability over many seeds, and a traversal-time estimate.
const t0 = performance.now();
let flights = 0, nodes = 0;
const sections: Record<string, number> = {};
for (let seed = 1; seed <= SEEDS; seed++) {
  const r = verify(new LevelData(seed));
  if (!r.ok) { console.error(`check-level: seed ${seed}: ${r.why}`); process.exit(1); }
  flights += r.flights; nodes += r.nodes;
  const lv = new LevelData(seed);
  for (let i = 0; i < LEVEL_CHUNKS; i++) sections[lv.chunk(i).section] = (sections[lv.chunk(i).section] ?? 0) + 1;
}
console.log(`check-level: ${SEEDS} seeds completable and escapable (${nodes} nodes, ${flights} controller flights, ${((performance.now() - t0) / 1000).toFixed(1)} s); determinism ok`);
console.log(`  envelope: held apex ${ENVELOPE.heldApex.toFixed(2)} m, tap ${ENVELOPE.tapApex.toFixed(2)} m, flat reach ${ENVELOPE.flatReach.toFixed(2)} m, shaft width ${ENVELOPE.chimneyMin.toFixed(2)}-${ENVELOPE.chimneyMax.toFixed(2)} m, dash ${ENVELOPE.dashReach.toFixed(2)} m (not required)`);
console.log(`  limits: gap ≤ ${LIMITS.gapMax} m, step ≤ ${LIMITS.stepMax.toFixed(2)} m, shaft ${LIMITS.chimneyMin.toFixed(2)}-${LIMITS.chimneyMax.toFixed(2)} m wide, walls ${LIMITS.wallMin.toFixed(2)}-${LIMITS.wallMax.toFixed(2)} m`);
console.log(`  sections ${JSON.stringify(sections)}`);

// 5. The drowned city: completable with Flare Dash (one air dash a flight) with the tide frozen at five heights, low to
// high, the debris sunk under a pause on it: no crossing waits for the water. Count where the dash is required.
{
  const t1 = performance.now();
  let needDash = 0, cn = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, 'city');
    for (const [tide, sunk] of [[0, 0], [0, 1], [0.25, 1], [0.5, 1], [0.75, 1], [1, 1], [1, 0]]) {
      const r = verify(lv, true, false, tide, sunk);
      if (!r.ok) { console.error(`check-level: city seed ${seed} (tide ${tide}, debris sunk ${sunk}): ${r.why}`); process.exit(1); }
      cn += r.nodes;
    }
    if (seed <= 40 && !verify(new LevelData(seed, 'city'), false).ok) needDash++;
  }
  console.log(`check-level: city ${SEEDS} seeds completable with Flare Dash at every tide (${cn} nodes, ${((performance.now() - t1) / 1000).toFixed(1)} s); dash required on ${needDash} of the first ${Math.min(40, SEEDS)}`);
  // Mutant: a tide that falls 1.5 m further, below any climb out, and no way over it
  class Deep extends LevelData { override chunk(i: number): ChunkData { const c = super.chunk(i); if (c.section === 'tide' && !(c as { edited?: boolean }).edited) { (c as { edited?: boolean }).edited = true; c.boxes.length = 0; for (const l of c.lifts) l.y0 -= 1.5; } return c; } }
  const rs = verify(new Deep(1, 'city'), true, false, 0, 1);
  assert.ok(!rs.ok, 'verifier passed a city whose low tide is a dead end');
  console.log(`check-level: rejects a channel with no way out at low tide: ${(rs as { why: string }).why}`);
}

// 6. The crystal caverns: completable and escapable over the same seeds with Flare Dash; count where it is required
// and how much the level climbs (its vertical range).
{
  const t1 = performance.now();
  let needDash = 0, cn = 0, rise = 0;
  const secs: Record<string, number> = {};
  for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, 'caverns');
    const r = verify(lv);
    if (!r.ok) { console.error(`check-level: caverns seed ${seed}: ${r.why}`); process.exit(1); }
    cn += r.nodes;
    for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i); secs[c.section] = (secs[c.section] ?? 0) + 1; for (const b of c.boxes) if (b.kind !== 'end') rise = Math.max(rise, b.cy + b.hy - c.heights[0]); }
    if (seed <= 40 && !verify(new LevelData(seed, 'caverns'), false).ok) needDash++;
  }
  console.log(`check-level: caverns ${SEEDS} seeds completable and escapable with Flare Dash (${cn} nodes, ${((performance.now() - t1) / 1000).toFixed(1)} s); dash required on ${needDash} of the first ${Math.min(40, SEEDS)}; highest climb ${rise.toFixed(1)} m; sections ${JSON.stringify(secs)}`);
  assert.ok(needDash > 0, 'the caverns never require Flare Dash');
}

// 7. The storm peaks: completable and escapable over the same seeds with Flare Dash, both calm and with every gust
// zone blowing at full strength throughout (a gust can never make a required jump impossible). Mutants: a gap in a
// gust zone sized for a calm jump but not a gusting one, and a chasm wider than jump plus dash, must fail.
{
  const flatPit = (c: ChunkData, u0: number, w: number) => { const f = pitIn(c, u0, w, 14); c.pits.push({ x0: c.x0 + u0, x1: c.x0 + u0 + w, floor: f, ember: false }); };
  const calmOnly = Math.round((ENVELOPE.flatReach + ENVELOPE.gustReach) / 2 / STEP) * STEP; // between the gusting and the calm reach
  assert.ok(calmOnly > ENVELOPE.gustReach + 0.1, 'the gust envelope is no tighter than calm');
  // On a seed that needs no dash (Flare Dash cuts through a gust, so the mutant is judged without it).
  let ms = 1; while (ms < 400 && !verify(new LevelData(ms, 'peaks'), false).ok) ms++;
  const gustMutant = (c: ChunkData) => { plain(c, 'peaks', ms); const L = c.heights[48]; for (let k = 0; k <= SAMPLES; k++) { const u = k * STEP, w = u < 6 ? Math.max(0, (u - 1) / 5) : u > 26 ? Math.max(0, (31 - u) / 5) : 1; c.heights[k] += (L - c.heights[k]) * w; } flatPit(c, 12, calmOnly); c.gusts.push([c.x0 + 6, c.x0 + 24]); };
  { const r0 = verify(new Edited(ms, gustMutant, 'peaks'), false); assert.ok(r0.ok, `mutant precondition: the calm-sized gap is crossable calm (${(r0 as { why?: string }).why})`); }
  const rg = verify(new Edited(ms, gustMutant, 'peaks'), false, true); // without the dash, which cuts through a gust
  assert.ok(!rg.ok, 'verifier passed a gust zone whose gap only a calm jump crosses');
  console.log(`check-level: rejects a gust-zone gap only a calm jump crosses: ${(rg as { why: string }).why}`);
  const rc = verify(new Edited(1, (c) => { plain(c, 'peaks'); flatPit(c, 10, ENVELOPE.flatReach + ENVELOPE.dashReach + 0.5); }, 'peaks'));
  assert.ok(!rc.ok, 'verifier passed a peak chasm wider than jump plus dash');
  console.log(`check-level: rejects a peak chasm wider than jump plus dash: ${(rc as { why: string }).why}`);
  const t1 = performance.now();
  let needDash = 0, cn = 0, zones = 0, gaps = 0;
  const secs: Record<string, number> = {};
  for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, 'peaks');
    for (const g of [false, true]) {
      const r = verify(lv, true, g);
      if (!r.ok) { console.error(`check-level: peaks seed ${seed}${g ? ' (gusting)' : ''}: ${r.why}`); process.exit(1); }
      cn += r.nodes;
    }
    for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i); secs[c.section] = (secs[c.section] ?? 0) + 1; zones += c.gusts.length; gaps += c.pits.filter((p) => c.gusts.some(([a, b]) => p.x0 >= a && p.x1 <= b)).length; }
    if (seed <= 40 && !verify(new LevelData(seed, 'peaks'), false).ok) needDash++;
  }
  console.log(`check-level: peaks ${SEEDS} seeds completable and escapable with Flare Dash, calm and gusting (${cn} nodes, ${((performance.now() - t1) / 1000).toFixed(1)} s); ${zones} gust zones over ${gaps} lethal gaps; dash required on ${needDash} of the first ${Math.min(40, SEEDS)}; gust reach ${ENVELOPE.gustReach.toFixed(2)} m, gust gaps ≤ ${LIMITS.gustGapMax} m; sections ${JSON.stringify(secs)}`);
  assert.ok(needDash > 0, 'the peaks never require Flare Dash');
  assert.ok(gaps > SEEDS, 'too few lethal gaps under gusts');
}

// The core: completable and escapable with the lifts frozen low, half way and high, and the gravity
// zones in force. Mutants: a light zone's step-up and channel without the light zone, a normal-sized gap inside a
// heavy zone, and a lift too far from the rim, must fail.
{
  assert.ok(LIMITS.heavyGapMax < ENVELOPE.heavyReach - 2 * BW && LIMITS.heavyStepMax < ENVELOPE.heavyApex, 'heavy-zone obstacles outside the heavy envelope');
  assert.ok(LIMITS.lightStepMin > ENVELOPE.heldApex && LIMITS.lightStepMax < ENVELOPE.lightApex, 'light-zone steps not between the normal and the light apex');
  assert.ok(LIMITS.lightGapMin > ENVELOPE.flatReach && LIMITS.lightGapMax < ENVELOPE.lightReach - 2 * BW, 'light-zone channels not between the normal and the light reach');
  // A seed that has a light section, then that level with every gravity zone removed.
  let ls = 1; const hasLight = (s: number) => { const lv = new LevelData(s, 'core'); for (let i = 0; i < LEVEL_CHUNKS; i++) if (lv.chunk(i).section === 'light') return true; return false; };
  while (!hasLight(ls)) ls++;
  class NoGrav extends LevelData { override chunk(i: number): ChunkData { const c = super.chunk(i); c.gravity.length = 0; return c; } }
  const rl = verify(new NoGrav(ls, 'core'));
  assert.ok(!rl.ok, 'verifier passed a light-zone step-up and channel with the light zone taken away');
  console.log(`check-level: rejects a core level whose light zones are taken away: ${(rl as { why: string }).why}`);
  // Judged without the dash (it streaks flat through any pull) on a core level made plain everywhere but the mutant.
  class PlainCore extends LevelData {
    ed: (c: ChunkData) => void;
    constructor(ed: (c: ChunkData) => void) { super(1, 'core'); this.ed = ed; }
    override chunk(i: number): ChunkData { const c = super.chunk(i); if (!(c as { edited?: boolean }).edited && i > 0 && i < LEVEL_CHUNKS - 2) { (c as { edited?: boolean }).edited = true; plain(c, 'core'); c.swarm.length = 0; if (i === 20) this.ed(c); } return c; }
  }
  const heavyMutant = (zone: boolean) => (c: ChunkData) => { plain(c, 'core'); const w = Math.ceil((ENVELOPE.heavyReach + 0.4) / STEP) * STEP, f = pitIn(c, 12, w, 14); c.pits.push({ x0: c.x0 + 12, x1: c.x0 + 12 + w, floor: f, ember: false }); if (zone) c.gravity.push([c.x0 + 5, c.x0 + 27, 1.45]); };
  { const r0 = verify(new PlainCore(heavyMutant(false)), false); assert.ok(r0.ok, `mutant precondition: a gap past the heavy reach is crossable without the heavy zone (${(r0 as { why?: string }).why})`); }
  const rh = verify(new PlainCore(heavyMutant(true)), false);
  assert.ok(!rh.ok, 'verifier passed a gap past the heavy reach inside a heavy zone');
  console.log(`check-level: rejects a gap past the heavy reach inside a heavy zone: ${(rh as { why: string }).why}`);
  const liftMutant = (c: ChunkData) => { plain(c, 'core'); const rim = c.heights[48], w = 2.6 + 2 + ENVELOPE.flatReach + 0.6, f = pitIn(c, 12, w, 14); c.pits.push({ x0: c.x0 + 12, x1: c.x0 + 12 + w, floor: f, ember: false, water: rim - 0.8 }); c.lifts.push({ cx: c.x0 + 12 + 1.25 + 1, hx: 1, y0: rim - 0.55, y1: rim + 0.65, period: 4, phase: 0 }); };
  { const ok = (u: (c: ChunkData) => void) => [0, 0.5, 1].every((p) => verify(new PlainCore(u), false, false, p).ok); assert.ok(ok((c) => { liftMutant(c); c.lifts.length = 0; c.pits.length = 0; plain(c, 'core'); }), 'mutant precondition: the plain level passes'); }
  const rf = [0, 0.5, 1].map((p) => verify(new PlainCore(liftMutant), false, false, p));
  assert.ok(rf.some((r) => !r.ok), 'verifier passed a lift whose far side is out of reach');
  console.log(`check-level: rejects a lift whose far gap is out of reach: ${(rf.find((r) => !r.ok) as { why: string }).why}`);
  const t1 = performance.now();
  let cn = 0, lifts = 0, light = 0, heavy = 0, swarm = 0;
  const secs: Record<string, number> = {};
  for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, 'core');
    for (const p of [0, 0.5, 1]) {
      const r = verify(lv, true, false, p);
      if (!r.ok) { console.error(`check-level: core seed ${seed} (lifts at ${p}): ${r.why}`); process.exit(1); }
      cn += r.nodes;
    }
    for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i); secs[c.section] = (secs[c.section] ?? 0) + 1; lifts += c.lifts.length; for (const z of c.gravity) z[2] < 1 ? light++ : heavy++; if (i >= LEVEL_CHUNKS / 2) swarm = Math.max(swarm, c.swarm.length + c.swarmFlyers.length); }
  }
  console.log(`check-level: core ${SEEDS} seeds completable and escapable with the lifts low, half way and high (${cn} nodes, ${((performance.now() - t1) / 1000).toFixed(1)} s); ${lifts} lifts, ${light} light and ${heavy} heavy zones; largest late swarm ${swarm}; light apex ${ENVELOPE.lightApex.toFixed(2)} m reach ${ENVELOPE.lightReach.toFixed(2)} m, heavy apex ${ENVELOPE.heavyApex.toFixed(2)} m reach ${ENVELOPE.heavyReach.toFixed(2)} m; sections ${JSON.stringify(secs)}`);
  assert.ok(lifts > SEEDS && light > SEEDS / 2 && heavy > SEEDS / 2, 'too few lifts or gravity zones');
  assert.ok(swarm >= 30, 'the late core has no swarm of thirty');
}

// Power-ups: every biome has them, every kind appears, and one hung over a lethal pit is caught.
{
  for (const b of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) {
    const kinds = new Set<string>();
    for (let seed = 1; seed <= 5; seed++) { const u = new LevelData(seed, b).powerUps(); assert.ok(u.length >= 3, `${b} seed ${seed}: only ${u.length} power-ups`); u.forEach((p) => kinds.add(p.kind)); }
    assert.equal(kinds.size, 5, `${b}: not every power-up kind appears`);
  }
  const lv = new LevelData(1, 'forest');
  let pit = NaN;
  for (let i = 0; i < LEVEL_CHUNKS && pit !== pit; i++) for (const p of lv.chunk(i).pits) if (p.x1 - p.x0 > 1.2) { pit = (p.x0 + p.x1) / 2; break; }
  class PitUp extends LevelData { override powerUps() { return [{ x: pit, kind: 'magnet' as const }]; } }
  const r = verify(new PitUp(1, 'forest'), false);
  assert.ok(!r.ok, 'verifier passed a power-up hung over a pit');
  console.log(`check-level: power-ups in every biome, all five kinds; rejects one over a pit: ${(r as { why: string }).why}`);
}

// Pace and rewards (the playtest: "super boring", long runs past nothing). Over every area: never more than PACE
// seconds of flat running between things to do or gain; motes lie on the main path and on side paths, about half and
// half, and every one is reached from a footing the search reaches; foes stand on ground; each area has its own
// mechanic, met in all three stages. Mutants: a chunk left bare, a mote out of reach.
{
  const PACE = 5, GRAB = 1.2, AREA = { forest: 'boughs', city: 'tide', caverns: 'lumes', peaks: 'draught', core: 'channel' } as const;
  const emptiest = (lv: LevelData): [number, number] => {
    const xs = [START_X, lv.arena.x0];
    for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i);
      xs.push(...c.motes.map((m) => m.x), ...c.foes.map((f) => f.x), ...c.crawlers, ...c.flyers, ...c.shards, ...c.striders, ...c.swarm, ...c.landmarks.map((l) => l.x), ...c.lifts.map((l) => l.cx), ...c.keys.map((k) => k.x));
      for (const [a, b] of c.features) for (let x = a; x < b; x += 2) xs.push(x); }
    xs.sort((a, b) => a - b); let max = 0, at = 0;
    for (let i = 1; i < xs.length; i++) if (xs[i] > START_X && xs[i] <= lv.arena.x0 && xs[i] - xs[i - 1] > max) { max = xs[i] - xs[i - 1]; at = xs[i - 1]; }
    return [max / TUNING.maxSpeed, at];
  };
  // A mote is in reach where a jump from a reached footing (a light zone's own jump inside it) passes within a grab of it.
  const outOfReach = (lv: LevelData): string[] => {
    const spans: { x0: number; x1: number; y: (x: number) => number }[] = [];
    for (const tide of lv.biome === 'city' ? [0, 1] : [1]) { const g = searchLevel(lv, lv.biome !== 'forest', false, tide); for (const n of g.reached) if (n < g.surfaces.length) spans.push(g.surfaces[n]); }
    const out: string[] = [];
    for (let i = 0; i < LEVEL_CHUNKS; i++) for (const m of lv.chunk(i).motes) {
      const light = lv.chunk(i).gravity.some(([a, b, k]) => k < 1 && m.x > a && m.x < b), up = (light ? ENVELOPE.lightApex : ENVELOPE.heldApex) * 0.9 + 2 * CHAR_FOOT;
      const side = m.side ? 1 : 2.6;
      if (!spans.some((s) => { if (m.x < s.x0 - side || m.x > s.x1 + side) return false; const y = m.y - s.y(Math.min(s.x1, Math.max(s.x0, m.x))); return y > -GRAB && y < up; })) out.push(`${lv.chunk(i).section} x ${m.x.toFixed(1)}`);
    }
    return out;
  };
  for (const b of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) {
    let worst = 0, main = 0, side = 0, foes = 0, signature = 0, rests = 0;
    for (let seed = 1; seed <= SEEDS; seed++) {
      const lv = new LevelData(seed, b), [t, x] = emptiest(lv);
      assert.ok(t <= PACE, `${b} seed ${seed}: ${t.toFixed(1)} s of running past nothing from x ${x.toFixed(0)}`); worst = Math.max(worst, t);
      const miss = outOfReach(lv); assert.equal(miss.length, 0, `${b} seed ${seed}: motes out of reach: ${miss.join(', ')}`);
      let run = 0;
      for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i);
        for (const m of c.motes) m.side ? side++ : main++;
        run = c.section === 'rest' ? run + 1 : 0; if (i > 0) assert.ok(run < 2, `${b} seed ${seed}: two rest chunks in a row at ${i}`); if (run) rests++;
        if (c.section === AREA[b]) signature++;
        for (const l of c.lifts) if (l.kind === 'bough') assert.ok(2 * l.hx / TUNING.maxSpeed + 0.2 < MOVER.hold, `${b} seed ${seed}: a bough too long to cross before it crumbles`);
        for (const f of c.foes) { foes++; const y = f.y ?? lv.height(f.x), p = lv.pitAt(f.x); assert.ok(f.y !== undefined ? c.boxes.some((q) => Math.abs(f.x - q.cx) < q.hx && Math.abs(q.cy + q.hy - y) < 0.05) || c.lifts.some((l) => Math.abs(f.x - l.cx) < l.hx) : !p, `${b} seed ${seed}: a ${f.kind} stands on nothing at x ${f.x.toFixed(1)}`); }
      }
    }
    const share = main / (main + side);
    console.log(`check-level: ${b}: longest run past nothing ${worst.toFixed(1)} s; ${((main + side) / SEEDS).toFixed(0)} motes a level, ${(share * 100).toFixed(0)}% on the main path, all in reach; ${(foes / SEEDS).toFixed(1)} terrain foes, ${(signature / SEEDS).toFixed(1)} ${AREA[b]} chunks, ${(rests / SEEDS).toFixed(1)} rests`);
    assert.ok(share > 0.4 && share < 0.62, `${b}: ${(share * 100).toFixed(0)}% of the motes are on the main path`);
    assert.ok(signature / SEEDS >= 3, `${b}: the ${AREA[b]} are met fewer than three times`);
  }
  // Variety: the first block and shelf a chunk is climbed by never stand the same way in the next chunk, and every section
  // has at least three layouts.
  const module = (c: ChunkData): [string, number[]] | null => {
    const [p, q] = c.boxes.filter((b) => b.kind === 'step' || b.kind === 'perch').sort((a, b) => a.cx - a.hx - b.cx + b.hx);
    return q ? [p.kind! + q.kind!, [2 * p.hx, 2 * q.hx, q.cx - p.cx, q.cy + q.hy - p.cy - p.hy, p.cy + p.hy - c.heights[0]]] : null; // the first two blocks as they stand to each other and to the ground
  };
  let compared = 0;
  const twins = (chunks: ChunkData[]) => chunks.filter((c, i) => { const a = i ? module(chunks[i - 1]) : null, b = module(c); if (!a || !b) return false; compared++; return a[0] === b[0] && a[1].every((v, k) => Math.abs(v - b[1][k]) < 0.3); });
  const layouts = new Map<string, Set<number>>();
  for (const b of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, b), cs = Array.from({ length: LEVEL_CHUNKS }, (_, i) => lv.chunk(i)), t = twins(cs);
    assert.equal(t.length, 0, `${b} seed ${seed}: the same climb in neighbouring chunks at ${t.map((c) => `${c.index} (${c.section}: ${module(c)![1].map((v) => v.toFixed(1))})`).join(', ')}`);
    for (const c of cs) if (c.form !== undefined) (layouts.get(c.section) ?? layouts.set(c.section, new Set()).get(c.section)!).add(c.form);
  }
  for (const [k, v] of layouts) assert.equal(v.size, 3, `${k}: ${v.size} layouts`);
  const pairs = compared, c0 = Array.from({ length: LEVEL_CHUNKS }, (_, i) => new LevelData(1, 'forest').chunk(i)).find((c) => module(c))!;
  assert.equal(twins([c0, c0]).length, 1, 'the variety check passed a chunk beside its twin');
  console.log(`check-level: no two neighbours open with the same two blocks (${pairs} pairs compared, to 30 cm); three layouts for each of ${layouts.size} sections`);
  const bare = emptiest(new Edited(1, (c) => { plain(c); c.foes.length = 0; c.landmarks.length = 0; }));
  assert.ok(bare[0] > PACE, `the pace check passed a bare chunk (${bare[0].toFixed(1)} s)`);
  assert.equal(outOfReach(new Edited(1, (c) => { c.motes.push({ x: c.x0 + 2, y: c.heights[8] + 9, side: true }); })).length, 1, 'the reach check passed a mote 9 m up');
  console.log(`check-level: the pace check rejects a bare chunk (${bare[0].toFixed(1)} s), the reach check a mote 9 m up`);
}
