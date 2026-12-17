// The level's route graph, as the verifier searches it (scripts/check-level.ts proves completability with it), and
// the route a player takes through it: each crossing tagged with the simplest technique that makes it. The game teaches
// from that route (prompts on approach to the first crossing of each kind it has not seen the player make).
import { CHAR_FOOT, CHAR_RADIUS, GUST, newMoveState, stepController, TUNING, tuningFor, type MoveState } from '../game/controller.ts';
import { COMBAT, dashMotion } from '../game/combat.ts';
import { ENVELOPE, SIM_DT } from './envelope.ts';
import { LEVEL_CHUNKS, LEVEL_X0, LevelData, LIFT_THICK, MOVER, SAMPLES, START_X, STEP, type Box } from './levelgen.ts';

/** How a crossing is made: the simplest technique on the route's edge. */
export type Tech = 'walk' | 'jump' | 'hold' | 'walljump' | 'lift' | 'jumpdash';
/** Strongly separated costs: the route uses a harder technique only where nothing simpler crosses. */
export const TECH_COST: Record<Tech, number> = { walk: 1, jump: 3, hold: 9, walljump: 400, lift: 400, jumpdash: 160000 };
/** x0, x1: where it launches and lands; y0: the soles' height at its start. The input that makes it (plan.ts plays it back): move held, the jump's hold in
 * ticks (0: none), run: launched at full speed, dash: the tick it dashes (-1: never). drop: a footing giving way. */
export interface Edge { tech: Tech; x0: number; x1: number; y0: number; move: number; hold: number; run: boolean; dash: number; drop: boolean; slow: boolean }
export const BW = CHAR_RADIUS + 0.02;  // body half width, widened
export const FOOT = CHAR_FOOT;          // centre to soles, and to the top of the head
export const CLEAR = 2 * FOOT + 0.06;   // headroom a standing body needs
export const STEP_UP = 0.28;            // largest rise the body walks up between samples (50° slope limit over 0.25 m)

export interface Surface { x0: number; x1: number; y: (x: number) => number; box: number }
interface Policy { v0: number; move: number; hold: number }

export function searchLevel(lv: LevelData, dash = lv.biome !== 'forest', gust = false, lift = 1, sunk = 0, cost: (e: Edge, to: Surface | null) => number = (e) => TECH_COST[e.tech]) {
  const seed = lv.seed;
  const N = LEVEL_CHUNKS * SAMPLES + 1;
  const H = new Float64Array(N), KILL = new Float64Array(N);
  const boxes: Box[] = [], liftBox = new Set<number>(), vanishes = new Set<number>();
  const tide = lv.tide; lv.tide = lift; // lift: the share of their travel the lifts (the core) and the tide with its rafts (the city) are frozen at
  const zones: [number, number][] = [];
  const driftAt = (x: number) => zones.some(([a, b]) => x >= a && x <= b) ? -GUST.drift : 0;
  for (let i = 0; i < LEVEL_CHUNKS; i++) {
    const c = lv.chunk(i);
    if (i > 0 && c.heights[0] !== lv.chunk(i - 1).heights[SAMPLES]) throw new Error(`seed ${seed}: seam at chunk ${i} does not meet`);
    for (let k = 0; k <= SAMPLES; k++) { H[i * SAMPLES + k] = c.heights[k]; KILL[i * SAMPLES + k] = lv.killY(c.x0 + k * STEP); }
    boxes.push(...c.boxes);
    for (const l of c.lifts) {
      // Each kind where it stands at its worst: debris as deep as a pause on it sinks it (sunk = 1); a bough or a lit
      // platform whole, but dropping the body through from any point of it (the drop edges in expand).
      const k = l.kind ?? 'lift', top = l.y0 + (l.y1 - l.y0) * lift - (k === 'debris' ? MOVER.sink * MOVER.dwell * sunk : 0);
      if (k === 'lift') liftBox.add(boxes.length); else if (k === 'bough' || k === 'lume') vanishes.add(boxes.length); boxes.push({ cx: l.cx, cy: top - LIFT_THICK / 2, hx: l.hx, hy: LIFT_THICK / 2, kind: 'step' });
    }
    if (gust) zones.push(...c.gusts);
  }
  lv.tide = tide;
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
    const top = b.cy + b.hy, ok = (x: number) => hAt(x) < top + 0.02 && // up to where the terrain rises through the top: the walk continues onto it
      overlap(x - BW, x + BW, top + 0.02, top + CLEAR) < 0;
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
    if (sup < killAt(x)) return -1; // a footing under the water drowns
    if (sb >= 0 && Math.abs(x - boxes[sb].cx) > boxes[sb].hx + 0.02) return -1; // centre beyond the edge: slips off
    if (tMax(x - BW, x + BW) > sup + STEP_UP) return -1;                       // straddling a terrain face
    return surfaceAt(x, sup, sb);
  };
  let flights = 0;
  // One flight of the controller from (x, y) with state s. Calls add() with each wall it touches (the player may
  // jump off any of them) and with the surface it lands on; ends on landing, death or giving up.
  function fly(x: number, y: number, s: MoveState, pol: (t: number) => { move: number; press: boolean; held: boolean }, wall0: -1 | 0 | 1, add: (n: number, x: number) => void, dashAt = -1, dashDir = 0): void {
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
        if (y - FOOT <= sup + 0.06) { add(land(x, sup, sb), x); return; } // standing against the face, not on it
        if (y - FOOT < killAt(x)) return; // already under (deep water): no wall to climb
        if (hb !== lastWall) { add(wallNode(hb, side, y), x); lastWall = hb; }
        if (p.move * side > 0) wall = side as -1 | 1; // held into the face: the controller slides on it
      }
      else if (tMax(nx - BW, nx + BW) > y - FOOT + STEP_UP) { s.vx = 0; nx = x; }
      x = nx;
      // Vertical: land on terrain or a block top, or bump a ceiling.
      const ny = y + s.vy * SIM_DT;
      if (s.vy <= 0) {
        const [sup, sb] = support(x, y);
        if (ny - FOOT <= sup) { add(land(x, sup, sb), x); return; }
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
  /** Per node: the simplest technique reaching each neighbour, with where it launched and landed. */
  const via: Map<number, Edge>[] = [];
  let T: Tech = 'walk', X0 = 0, I = { move: 0, hold: 0, run: false, dash: -1, drop: false, slow: false };
  const by = (move: number, hold = 0, run = false, dash = -1, drop = false, slow = false) => { I = { move, hold, run, dash, drop, slow }; };
  function expand(n: number): number[] {
    const out = new Set<number>(), v = new Map<number, Edge>(); via[n] = v;
    const add = (m: number, xl = X0) => {
      if (m < 0 || m === n) return; out.add(m);
      const e = v.get(m), t = liftBox.has(m < surfaces.length ? surfaces[m].box : -1) || liftBox.has(n < surfaces.length ? surfaces[n].box : -1) ? (TECH_COST[T] > TECH_COST.lift ? T : 'lift') : T;
      const to = m < surfaces.length ? surfaces[m] : null, n1: Edge = { tech: t, x0: X0, x1: xl, y0: n < surfaces.length ? surfaces[n].y(X0) : wallInfo[n - surfaces.length].y - FOOT, ...I };
      if (!e || cost(n1, to) < cost(e, to)) v.set(m, n1);
    };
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
              T = hold > 12 ? 'hold' : 'jump'; X0 = x; by(p.move, hold, p.v0 !== 0);
              fly(x, y, s, (t) => ({ move: p.move, press: false, held: t + 1 < p.hold }), 0, add);
              // Dash cooldown (review 3, A12): dashes launch only here, from a standing surface, never from a wall node or
              // mid-chain, and one per flight: a player can always stand on the surface out the 0.6 s cooldown first, so
              // no state needs carrying. The live replay (check-replay.ts) runs the real cooldown.
              if (dash && p.hold > 5 && p.move !== 0) for (const at of [4, 14, 26]) {
                const s2 = newMoveState(); s2.vx = p.v0; s2.vy = TUNING.jumpV; s2.jumping = true;
                T = 'jumpdash'; X0 = x; by(p.move, hold, p.v0 !== 0, at);
                fly(x, y, s2, (t) => ({ move: p.move, press: false, held: t + 1 < p.hold }), 0, add, at, d);
              }
            }
          }
        }
        // A bough crumbles, a crystal's light goes out: straight down from anywhere on it.
        if (sf.box >= 0 && vanishes.has(sf.box) && d > 0) for (const x of pts) {
          const y = boxes[sf.box].cy - boxes[sf.box].hy - FOOT - 0.05;
          if (overlap(x - BW, x + BW, y - FOOT, y + FOOT) >= 0) continue;
          T = 'walk'; X0 = x; by(0, 0, false, -1, true); fly(x, y, newMoveState(), () => ({ move: 0, press: false, held: false }), 0, add);
        }
        // Walking off the end.
        for (const [v, m] of [[TUNING.maxSpeed, d], [TUNING.maxSpeed, 0], [1.2, d]] as const) {
          const s = newMoveState(); s.vx = v * d;
          T = 'walk'; X0 = end; by(m, 0, true, -1, false, v < 2);
          // Off a block: from where the body hangs clear of its edge.
          const bx = sf.box >= 0 ? boxes[sf.box] : null, edge = bx ? bx.cx + d * bx.hx : NaN;
          fly(bx && Math.abs(edge - end) < 0.1 ? edge + d * (BW + 0.01) : end + d * 0.02, sf.y(end) + FOOT, s, () => ({ move: m, press: false, held: false }), 0, add);
        }
      }
    } else {
      const { b, side, y } = wallInfo[n - surfaces.length], bx = boxes[b];
      const x = side > 0 ? bx.cx - bx.hx - BW - 1e-4 : bx.cx + bx.hx + BW + 1e-4;
      // Slide a step down the face, or fall off its bottom.
      const ny = y - 0.25; T = 'walk'; X0 = x; by(0);
      const [sup, sb] = support(x, y);
      if (ny - FOOT <= sup) add(land(x, sup, sb));
      else if (ny - FOOT < killAt(x)) { /* slid under the water */ }
      else if (ny - FOOT < bx.cy + bx.hy - 0.05 && ny + FOOT > bx.cy - bx.hy + 0.05) add(wallNode(b, side, ny));
      else { const s = newMoveState(); s.vy = -TUNING.wallSlideMax; fly(x, ny, s, () => ({ move: 0, press: false, held: false }), 0, add); }
      // Wall jumps: away, neutral, or steering back; held throughout or short.
      for (const m of [-side, 0, side]) for (const hold of [1e9, 8]) {
        const s = newMoveState(); s.vy = -1;
        T = 'walljump'; X0 = x; by(m, hold);
        fly(x, y, s, (t) => ({ move: m, press: t === 0, held: t < hold }), side as -1 | 1, add);
      }
    }
    return [...out];
  }

  // Forward search from the start; then every reached node must reach the arena.
  const start = surfaceAt(START_X, hAt(START_X), -1);
  if (start < 0) throw new Error(`no surface at the start x ${START_X}`);
  const reached = new Set<number>([start]), queue = [start];
  while (queue.length) {
    const n = queue.pop()!;
    edges[n] = expand(n);
    for (const m of edges[n]) if (!reached.has(m)) { reached.add(m); queue.push(m); }
  }
  return { surfaces, wallInfo, boxes, edges, via, reached, start, hAt, killAt, overlap, surfaceAt, flights: () => flights, seed };
}

/** A crossing on the route that needs more than walking: where it starts and ends, and how it is made. */
export interface Crossing { x0: number; x1: number; tech: Tech }

/** The cheapest way through the level by TECH_COST (Dijkstra from the start to the exit), as its crossings in order.
 * Consecutive edges of one technique (a chain of lifts, a wall climbed in jumps) merge into one crossing. */
export function route(lv: LevelData, lift = lv.biome === 'core' ? 0.5 : 1): Crossing[] {
  const g = searchLevel(lv, lv.biome !== 'forest', false, lift);
  const exitX = lv.arena.x1 - 4, goal = (n: number) => n < g.surfaces.length && g.surfaces[n].x1 >= exitX + 0.05;
  const dist = new Map<number, number>([[g.start, 0]]), prev = new Map<number, [number, Edge]>(), done = new Set<number>();
  const open: number[] = [g.start];
  let end = -1;
  while (open.length) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (dist.get(open[i])! < dist.get(open[bi])!) bi = i; // ponytail: linear-scan queue; a heap if levels grow
    const n = open.splice(bi, 1)[0]; if (done.has(n)) continue; done.add(n);
    if (goal(n)) { end = n; break; }
    for (const [m, e] of g.via[n] ?? []) {
      const box = m < g.surfaces.length ? g.surfaces[m].box : -1;
      const d = dist.get(n)! + TECH_COST[e.tech] + (box >= 0 && g.boxes[box].kind === 'perch' ? 1000 : 0); // lessons follow the main path, not the high one
      if (d < (dist.get(m) ?? Infinity)) { dist.set(m, d); prev.set(m, [n, e]); open.push(m); }
    }
  }
  if (end < 0) return [];
  const path: Edge[] = [];
  for (let n = end; prev.has(n); n = prev.get(n)![0]) path.unshift(prev.get(n)![1]);
  const out: Crossing[] = [];
  for (const e of path) {
    if (e.tech === 'walk') continue;
    const last = out[out.length - 1], a = Math.min(e.x0, e.x1), b = Math.max(e.x0, e.x1);
    if (last && last.tech === e.tech && a - last.x1 < 3) last.x1 = Math.max(last.x1, b);
    else out.push({ x0: a, x1: b, tech: e.tech });
  }
  return out;
}

/** What to teach at x: the nearest crossing ahead (within reach of a prompt) whose technique is not yet learned. */
/** A crossing counts as passed this far before its end: a body held on a wall at an edge's end (the forest shaft)
 * would otherwise flicker between that edge and the wall climb after it. */
export const PAST = 0.25;

export function aheadTech(cs: Crossing[], x: number, learned: (t: Tech) => boolean, range = 14): Tech | null {
  return cs.find((k) => k.x1 > x + PAST && k.x0 - x < range && k.tech !== 'walk' && !learned(k.tech))?.tech ?? null;
}

/** That crossing's technique only if it also starts within `near` m (the front crossing, never one behind it). */
export function nearTech(cs: Crossing[], x: number, learned: (t: Tech) => boolean, near: number): Tech | null {
  const k = cs.find((c) => c.x1 > x + PAST && c.x0 - x < 14 && c.tech !== 'walk' && !learned(c.tech));
  return k && k.x0 - x < near ? k.tech : null;
}
