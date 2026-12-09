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
import { baseHeight, CHUNK, generateChunk, LEVEL_CHUNKS, LEVEL_X0, LevelData, LIFT_THICK, LIMITS, type ChunkData, SAMPLES, START_X, STEP, type Box } from '../src/world/levelgen.ts';

const SEEDS = Number(process.env.SEEDS ?? 200);
const BW = CHAR_RADIUS + 0.02;  // body half width, widened
const FOOT = CHAR_FOOT;          // centre to soles, and to the top of the head
const CLEAR = 2 * FOOT + 0.06;   // headroom a standing body needs
const STEP_UP = 0.28;            // largest rise the body walks up between samples (50° slope limit over 0.25 m)

interface Surface { x0: number; x1: number; y: (x: number) => number; box: number }
interface Policy { v0: number; move: number; hold: number }

// gust: the storm peaks' gust zones blowing at full strength for the whole search (the worst case: every flight
// launched or passing through a zone drifts back at GUST.drift; feet on the ground grip, a dash cuts through).
// lift: the core's lifts frozen at that share of their travel (0 low, 1 high); the core is proved at 0, 0.5 and 1, so
// no crossing depends on catching a lift at the right moment. Gravity zones always apply (they do not cycle).
function verify(lv: LevelData, dash = lv.biome !== 'forest', gust = false, lift = 0): { ok: true; nodes: number; flights: number } | { ok: false; why: string } {
  const seed = lv.seed;
  const N = LEVEL_CHUNKS * SAMPLES + 1;
  const H = new Float64Array(N), KILL = new Float64Array(N);
  const boxes: Box[] = [];
  const zones: [number, number][] = [];
  const driftAt = (x: number) => zones.some(([a, b]) => x >= a && x <= b) ? -GUST.drift : 0;
  for (let i = 0; i < LEVEL_CHUNKS; i++) {
    const c = lv.chunk(i);
    if (i > 0) assert.equal(c.heights[0], lv.chunk(i - 1).heights[SAMPLES], `seed ${seed}: seam at chunk ${i} does not meet`);
    for (let k = 0; k <= SAMPLES; k++) { H[i * SAMPLES + k] = c.heights[k]; KILL[i * SAMPLES + k] = lv.killY(c.x0 + k * STEP); }
    boxes.push(...c.boxes);
    for (const l of c.lifts) { const top = l.y0 + (l.y1 - l.y0) * lift; boxes.push({ cx: l.cx, cy: top - LIFT_THICK / 2, hx: l.hx, hy: LIFT_THICK / 2, kind: 'step' }); }
    if (gust) zones.push(...c.gusts);
  }
  const grav: [number, number, number][] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) grav.push(...lv.chunk(i).gravity);
  const tuningAt = (x: number) => { for (const [a, b, k] of grav) if (x >= a && x <= b) return tuningFor(k); return TUNING; };
  const X1 = LEVEL_X0 + (N - 1) * STEP;
  const hAt = (x: number) => { const f = Math.min(N - 1.001, Math.max(0, (x - LEVEL_X0) / STEP)), k = Math.floor(f); return H[k] + (H[k + 1] - H[k]) * (f - k); };
  const killAt = (x: number) => KILL[Math.min(N - 1, Math.max(0, Math.round((x - LEVEL_X0) / STEP)))];
  const tMax = (xa: number, xb: number) => {
    let m = Math.max(hAt(xa), hAt(xb));
    for (let k = Math.ceil((xa - LEVEL_X0) / STEP); k <= Math.floor((xb - LEVEL_X0) / STEP); k++) if (k >= 0 && k < N) m = Math.max(m, H[k]);
    return m;
  };
  // Boxes bucketed per 2 m.
  const CELL = 2, cells: number[][] = Array.from({ length: Math.ceil((X1 - LEVEL_X0) / CELL) + 4 }, () => []);
  const cellOf = (x: number) => Math.min(cells.length - 1, Math.max(0, Math.floor((x - LEVEL_X0) / CELL) + 2));
  boxes.forEach((b, i) => { for (let c = cellOf(b.cx - b.hx - 1); c <= cellOf(b.cx + b.hx + 1); c++) cells[c].push(i); });
  const seen = new Set<number>();
  const overlap = (xa: number, xb: number, ya: number, yb: number): number => {
    for (let c = cellOf(xa); c <= cellOf(xb); c++) for (const i of cells[c]) {
      const b = boxes[i];
      if (xb > b.cx - b.hx && xa < b.cx + b.hx && yb > b.cy - b.hy && ya < b.cy + b.hy) return i;
    }
    return -1;
  };

  // Surfaces: terrain samples first, then block tops; each split wherever a block leaves too little headroom.
  const surfaces: Surface[] = [];
  const surfAtSample = new Int32Array(N).fill(-1);
  const terrainOk = (k: number) => {
    const x = LEVEL_X0 + k * STEP, t = H[k];
    return t > KILL[k] + 0.5 && overlap(x - BW, x + BW, t + 0.02, t + CLEAR) < 0;
  };
  for (let k = 0; k < N;) {
    if (!terrainOk(k)) { k++; continue; }
    let e = k;
    while (e + 1 < N && terrainOk(e + 1) && Math.abs(H[e + 1] - H[e]) <= STEP_UP) e++;
    for (let j = k; j <= e; j++) surfAtSample[j] = surfaces.length;
    surfaces.push({ x0: LEVEL_X0 + k * STEP, x1: LEVEL_X0 + e * STEP, y: hAt, box: -1 });
    k = e + 1;
  }
  const boxSurfs: number[][] = boxes.map(() => []);
  boxes.forEach((b, i) => {
    if (b.kind === 'end') return;
    const top = b.cy + b.hy, ok = (x: number) => hAt(x) < top - 0.05 && overlap(x - BW, x + BW, top + 0.02, top + CLEAR) < 0;
    const xs: number[] = [];
    for (let x = b.cx - b.hx + 0.05; x <= b.cx + b.hx - 0.05 + 1e-9; x += STEP / 2) xs.push(x);
    xs.push(b.cx + b.hx - 0.05);
    for (let j = 0; j < xs.length;) {
      if (!ok(xs[j])) { j++; continue; }
      let e = j;
      while (e + 1 < xs.length && ok(xs[e + 1])) e++;
      boxSurfs[i].push(surfaces.length);
      surfaces.push({ x0: xs[j], x1: xs[e], y: () => top, box: i });
      j = e + 1;
    }
  });

  // Nodes: surfaces 0..S-1, then wall contacts.
  const wallKey = new Map<string, number>();
  const wallInfo: { b: number; side: number; y: number }[] = [];
  const wallNode = (b: number, side: number, y: number) => {
    const yq = Math.round(y / 0.25) * 0.25, key = `${b}:${side}:${yq}`;
    let id = wallKey.get(key);
    if (id === undefined) { id = surfaces.length + wallInfo.length; wallKey.set(key, id); wallInfo.push({ b, side, y }); } // y: the first arrival's exact height, a real reachable state
    return id;
  };
  const surfaceAt = (x: number, feet: number, box: number): number => {
    if (box >= 0) { for (const s of boxSurfs[box]) if (x >= surfaces[s].x0 - 0.1 && x <= surfaces[s].x1 + 0.1) return s; return -1; }
    const k = Math.round((x - LEVEL_X0) / STEP);
    for (const j of [k, k - 1, k + 1]) if (j >= 0 && j < N && surfAtSample[j] >= 0 && Math.abs(H[j] - feet) < 0.35) return surfAtSample[j];
    return -1;
  };

  // Highest terrain or block top under the body whose top the soles are at or above (with the side tolerance).
  const support = (x: number, y: number): [number, number] => {
    let sup = tMax(x - 0.03, x + 0.03), sb = -1; // the centre over the ground: a capsule hanging past an edge slides off
    for (let c = cellOf(x - BW); c <= cellOf(x + BW); c++) for (const i of cells[c]) {
      const b = boxes[i], top = b.cy + b.hy;
      if (x + BW > b.cx - b.hx && x - BW < b.cx + b.hx && top <= y - FOOT + 0.035 && top > sup) { sup = top; sb = i; }
    }
    return [sup, sb];
  };
  const land = (x: number, sup: number, sb: number): number => {
    if (sb >= 0 && Math.abs(x - boxes[sb].cx) > boxes[sb].hx + 0.02) return -1; // centre beyond the edge: slips off
    if (tMax(x - BW, x + BW) > sup + STEP_UP) return -1;                       // straddling a terrain face
    return surfaceAt(x, sup, sb);
  };
  let flights = 0;
  // One flight of the controller from (x, y) with state s. Calls add() with each wall it touches (the player may
  // jump off any of them) and with the surface it lands on; ends on landing, death or giving up.
  function fly(x: number, y: number, s: MoveState, pol: (t: number) => { move: number; press: boolean; held: boolean }, wall0: -1 | 0 | 1, add: (n: number) => void, dashAt = -1, dashDir = 0): void {
    flights++;
    let wall: -1 | 0 | 1 = wall0, lastWall = -1;
    const dashTicks = Math.round(COMBAT.dashTime / SIM_DT);
    for (let t = 0; t < 240; t++) {
      const p = pol(t);
      stepController(s, { move: p.move, jumpPressed: p.press, jumpHeld: p.held }, { grounded: false, wall }, SIM_DT, tuningAt(x));
      const dashingNow = dashAt >= 0 && t >= dashAt && t < dashAt + dashTicks;
      if (dashingNow) dashMotion(s, dashDir, (t - dashAt) * SIM_DT, SIM_DT, TUNING.maxSpeed); // Flare Dash (the city): one air dash
      wall = 0;
      // Horizontal: blocks stop the body and give a wall contact; a terrain face only stops it.
      let nx = x + (s.vx + (dashingNow ? 0 : driftAt(x))) * SIM_DT;
      const hb = overlap(nx - BW, nx + BW, y - FOOT + 0.03, y + FOOT - 0.03);
      if (hb >= 0) {
        const b = boxes[hb], side = s.vx > 0 ? 1 : -1;
        nx = side > 0 ? b.cx - b.hx - BW - 1e-4 : b.cx + b.hx + BW + 1e-4;
        if (overlap(nx - BW, nx + BW, y - FOOT + 0.03, y + FOOT - 0.03) >= 0) return; // wedged
        x = nx; s.vx = 0;
        const [sup, sb] = support(x, y);
        if (y - FOOT <= sup + 0.06) { add(land(x, sup, sb)); return; } // standing against the face, not on it
        if (y - FOOT < killAt(x)) return; // already under (deep water): no wall to climb
        if (hb !== lastWall) { add(wallNode(hb, side, y)); lastWall = hb; }
        if (p.move * side > 0) wall = side as -1 | 1; // held into the face: the controller slides on it
      }
      else if (tMax(nx - BW, nx + BW) > y - FOOT + STEP_UP) { s.vx = 0; nx = x; }
      x = nx;
      // Vertical: land on terrain or a block top, or bump a ceiling.
      const ny = y + s.vy * SIM_DT;
      if (s.vy <= 0) {
        const [sup, sb] = support(x, y);
        if (ny - FOOT <= sup) { add(land(x, sup, sb)); return; }
      } else {
        const cb = overlap(x - BW, x + BW, y + FOOT, ny + FOOT);
        if (cb >= 0) { const b = boxes[cb]; s.vy = 0; y = Math.min(y, b.cy - b.hy - FOOT - 1e-4); continue; }
      }
      y = ny;
      if (y - FOOT < killAt(x)) return;
    }
  }

  const HOLDS = [1e9, 12, 5, 1];
  const edges: number[][] = [];
  function expand(n: number): number[] {
    const out = new Set<number>();
    const add = (m: number) => { if (m >= 0 && m !== n) out.add(m); };
    if (n < surfaces.length) {
      const sf = surfaces[n];
      for (const d of [1, -1]) {
        const end = d > 0 ? sf.x1 : sf.x0;
        // Launch points: the end itself and every 0.5 m back within jump range, from both ends, both directions.
        const pts = new Set<number>();
        for (const e of [sf.x0, sf.x1]) for (let o = 0; o <= 3.6; o += 0.5) { const x = e === sf.x1 ? e - o : e + o; if (x >= sf.x0 && x <= sf.x1) pts.add(x); }
        for (const x of pts) {
          const runUp = d > 0 ? x - sf.x0 : sf.x1 - x;
          const y = sf.y(x) + FOOT;
          for (const hold of HOLDS) {
            const pols: Policy[] = [{ v0: 0, move: d, hold }];
            if (runUp >= ENVELOPE.runUp + 0.05) pols.push({ v0: TUNING.maxSpeed * d, move: d, hold }, { v0: TUNING.maxSpeed * d, move: 0, hold });
            for (const p of pols) {
              const s = newMoveState(); s.vx = p.v0;
              s.vy = TUNING.jumpV; s.jumping = true; // the jump tick itself (stepController's ground jump)
              fly(x, y, s, (t) => ({ move: p.move, press: false, held: t + 1 < p.hold }), 0, add);
              // Dash cooldown (review 3, A12): dashes launch only here, from a standing surface, never from a wall node or
              // mid-chain, and one per flight: a player can always stand on the surface out the 0.6 s cooldown first, so
              // no state needs carrying. The live replay (check-replay.ts) runs the real cooldown.
              if (dash && p.hold > 5 && p.move !== 0) for (const at of [4, 14, 26]) {
                const s2 = newMoveState(); s2.vx = p.v0; s2.vy = TUNING.jumpV; s2.jumping = true;
                fly(x, y, s2, (t) => ({ move: p.move, press: false, held: t + 1 < p.hold }), 0, add, at, d);
              }
            }
          }
        }
        // Walking off the end.
        for (const [v, m] of [[TUNING.maxSpeed, d], [TUNING.maxSpeed, 0], [1.2, d]] as const) {
          const s = newMoveState(); s.vx = v * d;
          fly(end + d * 0.02, sf.y(end) + FOOT, s, () => ({ move: m, press: false, held: false }), 0, add);
        }
      }
    } else {
      const { b, side, y } = wallInfo[n - surfaces.length], bx = boxes[b];
      const x = side > 0 ? bx.cx - bx.hx - BW - 1e-4 : bx.cx + bx.hx + BW + 1e-4;
      // Slide a step down the face, or fall off its bottom.
      const ny = y - 0.25;
      const [sup, sb] = support(x, y);
      if (ny - FOOT <= sup) add(land(x, sup, sb));
      else if (ny - FOOT < killAt(x)) { /* slid under the water */ }
      else if (ny - FOOT < bx.cy + bx.hy - 0.05 && ny + FOOT > bx.cy - bx.hy + 0.05) add(wallNode(b, side, ny));
      else { const s = newMoveState(); s.vy = -TUNING.wallSlideMax; fly(x, ny, s, () => ({ move: 0, press: false, held: false }), 0, add); }
      // Wall jumps: away, neutral, or steering back; held throughout or short.
      for (const m of [-side, 0, side]) for (const hold of [1e9, 8]) {
        const s = newMoveState(); s.vy = -1;
        fly(x, y, s, (t) => ({ move: m, press: t === 0, held: t < hold }), side as -1 | 1, add);
      }
    }
    return [...out];
  }

  // Forward search from the start; then every reached node must reach the arena.
  const start = surfaceAt(START_X, hAt(START_X), -1);
  if (start < 0) return { ok: false, why: `no surface at the start x ${START_X}` };
  const reached = new Set<number>([start]), queue = [start];
  while (queue.length) {
    const n = queue.pop()!;
    edges[n] = expand(n);
    for (const m of edges[n]) if (!reached.has(m)) { reached.add(m); queue.push(m); }
  }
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
  for (const n of reached) if (!back.has(n)) {
    const where = n < surfaces.length ? `surface x ${surfaces[n].x0.toFixed(2)}..${surfaces[n].x1.toFixed(2)} y ${surfaces[n].y(surfaces[n].x0).toFixed(2)}` : `wall of box ${JSON.stringify(boxes[wallInfo[n - surfaces.length].b])} side ${wallInfo[n - surfaces.length].side} kill ${killAt(boxes[wallInfo[n - surfaces.length].b].cx).toFixed(2)} at y ${wallInfo[n - surfaces.length].y}`;
    const x = n < surfaces.length ? surfaces[n].x0 : boxes[wallInfo[n - surfaces.length].b].cx;
    if (process.env.DEBUG) { const dump = (m: number, dep: number): void => { if (dep > 12) return; console.log(" ".repeat(dep), m, m < surfaces.length ? surfaces[m] : wallInfo[m - surfaces.length], edges[m]); for (const e of edges[m] ?? []) if (e > m - 1 || dep < 2) dump(e, dep + 1); }; dump(n, 0); }
    return { ok: false, why: `trapped: ${where} (chunk ${LevelData.indexAt(x)}, ${lv.chunk(LevelData.indexAt(x)).section}) cannot reach the arena` };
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
  return { ok: true, nodes: reached.size, flights };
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
const plain = (c: ChunkData, biome: 'forest' | 'caverns' | 'peaks' | 'core' = 'forest', seed = 1) => { const b = baseHeight(seed, biome); c.heights.forEach((_, k) => { c.heights[k] = b(c.x0 + k * STEP); }); c.boxes.length = 0; c.pits.length = 0; c.features.length = 0; c.crawlers.length = 0; c.gusts.length = 0; c.lifts.length = 0; c.gravity.length = 0; };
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
  assert.ok(!r2.ok && /respawn point/.test(r2.why), 'verifier passed a block over the arena respawn');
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
let flights = 0, nodes = 0, est = 0;
const sections: Record<string, number> = {};
for (let seed = 1; seed <= SEEDS; seed++) {
  const r = verify(new LevelData(seed));
  if (!r.ok) { console.error(`check-level: seed ${seed}: ${r.why}`); process.exit(1); }
  flights += r.flights; nodes += r.nodes;
  // Running time plus fights and obstacles, from the play-testing feel of the strip: ~5 s a crawler, ~6 s a shaft,
  // ~2 s other obstacles. A rough guide that the level is the length the brief asks for.
  const lv = new LevelData(seed);
  let t = (LEVEL_CHUNKS * CHUNK - (START_X - LEVEL_X0)) / (TUNING.maxSpeed * 0.85);
  for (let i = 0; i < LEVEL_CHUNKS; i++) {
    const c = lv.chunk(i);
    sections[c.section] = (sections[c.section] ?? 0) + 1;
    t += c.crawlers.length * 5 + c.boxes.filter((b) => b.kind === 'wall').length * 6 + (c.pits.length + c.boxes.filter((b) => b.kind === 'step').length) * 2;
  }
  est += t;
}
const minutes = est / SEEDS / 60;
console.log(`check-level: ${SEEDS} seeds completable and escapable (${nodes} nodes, ${flights} controller flights, ${((performance.now() - t0) / 1000).toFixed(1)} s); determinism ok`);
console.log(`  envelope: held apex ${ENVELOPE.heldApex.toFixed(2)} m, tap ${ENVELOPE.tapApex.toFixed(2)} m, flat reach ${ENVELOPE.flatReach.toFixed(2)} m, shaft width ${ENVELOPE.chimneyMin.toFixed(2)}-${ENVELOPE.chimneyMax.toFixed(2)} m, dash ${ENVELOPE.dashReach.toFixed(2)} m (not required)`);
console.log(`  limits: gap ≤ ${LIMITS.gapMax} m, step ≤ ${LIMITS.stepMax.toFixed(2)} m, shaft ${LIMITS.chimneyMin.toFixed(2)}-${LIMITS.chimneyMax.toFixed(2)} m wide, walls ${LIMITS.wallMin.toFixed(2)}-${LIMITS.wallMax.toFixed(2)} m`);
console.log(`  estimated traversal ${minutes.toFixed(1)} min; sections ${JSON.stringify(sections)}`);
assert.ok(minutes > 8 && minutes < 12, `estimated traversal ${minutes.toFixed(1)} min is outside 8-12`);

// 5. The drowned city: completable over the same seeds with Flare Dash (one air dash a flight); count where it is required.
{
  const t1 = performance.now();
  let needDash = 0, cn = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const lv = new LevelData(seed, 'city');
    const r = verify(lv);
    if (!r.ok) { console.error(`check-level: city seed ${seed}: ${r.why}`); process.exit(1); }
    cn += r.nodes;
    if (seed <= 40 && !verify(new LevelData(seed, 'city'), false).ok) needDash++;
  }
  console.log(`check-level: city ${SEEDS} seeds completable with Flare Dash (${cn} nodes, ${((performance.now() - t1) / 1000).toFixed(1)} s); dash required on ${needDash} of the first ${Math.min(40, SEEDS)}`);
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

// The core: completable and escapable on 200 seeds with the lifts frozen low, half way and high, and the gravity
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
