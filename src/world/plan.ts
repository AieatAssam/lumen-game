// Plays a level as the verifier's route graph says it can be played: the quickest sure way from any footing to the
// boss arena, and the input that follows it tick by tick. The Node replay (scripts/check-replay.ts) and the in-page
// playtest agent both drive the game with it, so a level is proven by being played. Not used in normal play.
import { CHAR_FOOT, TUNING } from '../game/controller.ts';
import type { Game } from '../game/game.ts';
import { ENVELOPE } from './envelope.ts';
import { LevelData } from './levelgen.ts';
import { searchLevel, type Edge, type Surface } from './route.ts';

type Graph = ReturnType<typeof searchLevel>;
interface Way { g: Graph; next: Map<number, [number, Edge]>; /** Per edge (from:to), how often it was set out on without getting further. */ tried: Map<string, number> }
/** One way per height of the water (the city's tide), spread evenly from low to high; elsewhere one. */
export type Plan = Way[];
const TIDES = 5;

/** Seconds an edge costs, with what a careful player avoids priced in: standing starts, slivers to land on. */
function cost(e: Edge, to: Surface | null): number {
  if (e.drop) return 1e6;
  const dir = Math.sign(e.x1 - e.x0), room = to && to.x1 - to.x0 > 1.5 ? (dir > 0 ? to.x1 - e.x1 : e.x1 - to.x0) : 1; // room to stop in, past where it lands
  const edge = to ? Math.min(e.x1 - to.x0, to.x1 - e.x1) : 1;
  const down = to ? e.y0 - to.y(e.x1) : 0; // down is walked off, not hopped; and never far down onto something small
  return 0.4 + (e.hold > 0 && down > 0.5 ? 1.5 : 0) + (to && to.box >= 0 && down > 1.8 ? 6 : 0) + Math.max(0, 1 - room) * 5 + (e.run && e.move === 0 && e.hold > 0 ? 2 : 0) + Math.abs(e.x1 - e.x0) / TUNING.maxSpeed + (e.slow ? 60 : 0) + (edge < 0.15 ? 12 : edge < 0.35 ? 2 : 0)
    + (e.tech === 'walljump' ? 2 : 0) + (to ? 0 : 1.5) + (e.dash >= 0 ? 8 : 0) + (e.hold > 0 && !e.run && e.tech !== 'walljump' ? 1.5 : 0);
}

export function makePlan(lv: LevelData, dash = lv.biome !== 'forest'): Plan {
  return lv.biome === 'city' ? Array.from({ length: TIDES }, (_, i) => way(lv, dash, i / (TIDES - 1))) : [way(lv, dash, lv.biome === 'core' ? 0.5 : 1)];
}
function way(lv: LevelData, dash: boolean, lift: number): Way {
  const g = searchLevel(lv, dash, false, lift, 0.4, cost), p: Way = { g, next: new Map(), tried: new Map() };
  solve(p, lv); return p;
}
/** Every node's way on: Dijkstra back from the arena, leaving out what has been tried twice. */
function solve(p: Way, lv: LevelData): void {
  const g = p.g, S = g.surfaces.length;
  const rev = new Map<number, [number, Edge][]>(), next = p.next = new Map<number, [number, Edge]>(), dist = new Map<number, number>(), done = new Set<number>();
  for (const n of g.reached) for (const [m, e] of g.via[n] ?? []) if ((p.tried.get(`${n}:${m}`) ?? 0) < 2) (rev.get(m) ?? rev.set(m, []).get(m)!).push([n, e]);
  const open: number[] = [];
  for (const n of g.reached) if (n < S && g.surfaces[n].x1 >= lv.arena.x0 + 1) { dist.set(n, 0); open.push(n); }
  while (open.length) {
    let bi = 0; for (let i = 1; i < open.length; i++) if (dist.get(open[i])! < dist.get(open[bi])!) bi = i;
    const m = open.splice(bi, 1)[0]; if (done.has(m)) continue; done.add(m);
    const len = m < S ? (g.surfaces[m].x1 - g.surfaces[m].x0) / TUNING.maxSpeed : 0;
    for (const [n, e] of rev.get(m) ?? []) {
      const d = dist.get(m)! + cost(e, m < S ? g.surfaces[m] : null) + len * 0.5 + (m < S && g.surfaces[m].box >= 0 && g.boxes[g.surfaces[m].box].kind === 'perch' ? 15 : 0); // the main path, not the perches
      if (d < (dist.get(n) ?? Infinity)) { dist.set(n, d); next.set(n, [m, e]); open.push(n); }
    }
  }
}

/** What the follower remembers between ticks. */
export interface Walker { air: { e: Edge; t: number; wall: boolean; p: Way } | null; back: boolean; why: string; /** The jump was held last tick: a wall kick needs a fresh press. */ held: boolean; best: number; /** Ticks of pushing on and going nowhere. */ stuck: number }
export const newWalker = (): Walker => ({ air: null, back: false, why: '', held: false, best: -1e9, stuck: 0 });
export interface Steer { move: number; jump: boolean; dash: boolean; attack: boolean }

/** One tick of input. */
export function follow(plan: Plan, g: Game, lv: LevelData, w: Walker): Steer {
  const p = w.air?.p ?? plan[Math.round(lv.tide * (plan.length - 1))];
  const o: Steer = { move: 0, jump: false, dash: false, attack: false }, mv = g.move, x = g.x, feet = g.y - CHAR_FOOT, G = p.g, S = G.surfaces.length;
  const play = (): Steer => {
    const a = w.air!, e = a.e; o.move = e.move; o.jump = a.t < e.hold; o.dash = e.dash >= 0 && a.t >= e.dash && a.t < e.dash + 3; a.t++; w.held = o.jump;
    return o;
  };
  const standing = mv.grounded && mv.vy < 0.5, held = w.held; w.held = false;
  if (!standing && !(w.air === null && mv.grounded)) {
    if (w.air && w.air.t < 3) return play(); // still leaving the last footing
    const wall = mv.wall;
    if (wall !== 0 && (!w.air || w.air.wall || w.air.t > 70)) { // a flight to a footing may brush a face on its way up: it plays on
      // The wall's own node nearest this height, if the route goes on from it.
      let best = -1, bd = 0.6;
      for (let i = 0; i < G.wallInfo.length; i++) {
        const q = G.wallInfo[i], b = G.boxes[q.b], face = q.side > 0 ? b.cx - b.hx : b.cx + b.hx;
        if (q.side === wall && Math.abs(face - x) < 0.5 && Math.abs(q.y - g.y) < bd && p.next.has(S + i)) { bd = Math.abs(q.y - g.y); best = S + i; }
      }
      const nx = best >= 0 ? p.next.get(best)![1] : null;
      if (nx?.tech === 'walljump' && mv.vy < 2.5) { w.why = 'kick'; if (w.air?.e.tech === 'walljump' && w.air.t < 8) return play(); if (held) { o.move = wall; return o; } w.air = { e: nx, t: 0, wall: p.next.get(best)![0] >= S, p }; return play(); }
      if (nx) { o.move = w.air?.e.move ?? wall; return o; }
    }
    if (w.air) return play();
    o.move = 1; return o;
  }
  if (w.air && w.air.e.hold === 0 && w.air.t < 15) { o.move = Math.sign(w.air.e.x1 - w.air.e.x0) || w.air.e.move; w.air.t++; return o; } // walking off: on until the edge is behind
  w.air = null;
  // The footing under the feet: the surface whose top is nearest.
  let n = -1, nd = 0.5;
  for (let i = 0; i < S; i++) {
    const s = G.surfaces[i]; if (x < s.x0 - 0.25 || x > s.x1 + 0.25 || !p.next.has(i) && s.x1 < lv.arena.x0) continue;
    const mov = s.box >= 0 ? g.lifts.find((L) => L.on && Math.abs(L.l.cx - G.boxes[s.box].cx) < 0.01 && Math.abs(L.l.hx - G.boxes[s.box].hx) < 0.01 && Math.abs(L.top - feet) < 0.3 && Math.abs(L.l.y1 - G.boxes[s.box].cy - G.boxes[s.box].hy) < 2.5) : undefined; // not a shelf right above it
    const d = mov ? 0.01 : Math.abs(s.y(Math.min(s.x1, Math.max(s.x0, x))) - feet); if (d < nd) { nd = d; n = i; }
  }
  const nx = n >= 0 ? p.next.get(n) : undefined;
  if (!nx) { w.why = 'off the route'; o.move = 1; o.jump = Math.abs(mv.vx) < 0.5 && g.simTime % 0.6 < 0.2; return o; } // the arena's own floor, or nowhere the search knows
  const [m, e] = nx, d = e.move || Math.sign(e.x1 - e.x0) || 1;
  // Solids that come and go: is the next one there, and will the one after it be?
  const moverOf = (q: number) => { const b = q < S && G.surfaces[q].box >= 0 ? G.boxes[G.surfaces[q].box] : null; return b ? g.lifts.find((L) => Math.abs(L.l.cx - b.cx) < 0.01 && Math.abs(L.l.hx - b.hx) < 0.01 && Math.abs(L.l.y1 - b.cy - b.hy) < 2.5) : undefined; };
  const T = moverOf(m), here = moverOf(n); let wait = false;
  if (T) {
    const kind = T.l.kind ?? 'lift', soon = Math.abs(e.x1 - x) / TUNING.maxSpeed + 0.35;
    if (kind === 'bough') wait = !T.on || T.t > 0.1;
    else if (kind === 'lume') {
      const key = g.keys.find((k) => k.k.group === T.l.group)!, need = here?.l.kind === 'lume' ? 0.5 : 4.5;
      if (key.lit < need) { // go and strike its crystal
        w.why = 'crystal'; const dx = key.k.x - x;
        if (feet > key.k.y + 1.6) { o.move = 1; return o; } // down off a perch first
        if (dx * g.facing > -0.1 && Math.abs(dx) < 1.1) { o.attack = true; return o; }
        if (Math.abs(dx) < 1.1 && Math.abs(mv.vx) > 1) return o; // past it: stop, then turn
        o.move = Math.sign(dx); return o;
      }
    } else if (kind === 'lift') { const at = T.l.y0 + (T.l.y1 - T.l.y0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * ((g.worldTime + soon) / T.l.period + T.l.phase))); const b = G.boxes[G.surfaces[m].box]; wait = at - b.cy - b.hy > Math.max(0.35, feet - G.surfaces[n].y(x)); }
  }
  if (g.gust.k > 0.05 || (lv.gustZone(x) === lv.gustZone(x) && g.gust.warn)) wait ||= lv.gustZone(e.x0) === lv.gustZone(e.x0) && e.hold > 0;
  if ((here?.l.kind ?? (here ? 'lift' : '')) === 'lift' && here!.top < G.surfaces[n].y(x) - 0.3) wait = true; // a lift down low: ride it up first
  if (here?.l.kind === 'debris' || here?.l.kind === 'bough') wait = false; // no waiting on what gives way
  if (wait) w.why = 'wait';
  const s = G.surfaces[n], go = (to: number, tol: number) => { const dx = to - x, brake = mv.vx * mv.vx / (2 * 40); o.move = Math.abs(dx) < tol + (mv.vx * dx > 0 ? brake : 0) ? 0 : Math.sign(dx); return o.move === 0 && Math.abs(mv.vx) < 0.4; };
  const set = () => { // setting out: a way that keeps leading back here is given up for another, as a player would
    if (x > w.best + 1) { w.best = x; for (const q of plan) q.tried.clear(); }
    const k = `${n}:${m}`, c = (p.tried.get(k) ?? 0) + 1; p.tried.set(k, c); if (c >= 2) solve(p, lv);
  };
  const start = (): Steer => { set(); w.back = false; w.air = { e, t: 0, wall: m >= S, p }; return play(); };
  if (e.hold === 0) { if (wait) { go(e.x0 - d * 0.5, 0.15); return o; } w.why = 'walk off'; o.move = e.move || d; if ((x - e.x0) * d > -0.1) { set(); w.air = { e, t: 0, wall: m >= S, p }; } return o; }
  if (!e.run) { w.why = 'standing jump'; if (go(e.x0, 0.07) && !wait) return start(); return o; }
  // A running jump: room to reach full speed, then off at x0.
  const past = (x - e.x0) * d, fast = mv.vx * d > TUNING.maxSpeed * 0.96, room = ENVELOPE.runUp + 0.25;
  const from = d > 0 ? Math.max(s.x0 + 0.05, e.x0 - room) : Math.min(s.x1 - 0.05, e.x0 + room);
  if (fast && past > -0.4) wait = false; // too late to stop
  if (!wait && past > -0.05 && past < 0.2 && fast) return start();
  if (!wait && mv.wall === d && past > -0.6) return start(); // hard against the face it climbs: no run to be had
  if (wait || past > 0.15 || (!fast && -past < ENVELOPE.runUp * (1 - (mv.vx * d / TUNING.maxSpeed) ** 2) - 0.02)) w.back = true;
  if (w.back) { w.why = wait ? 'wait' : 'back up'; if (go(from, 0.1) && !wait) w.back = false; return o; }
  w.stuck = Math.abs(mv.vx) < 0.1 ? w.stuck + 1 : 0; // caught on a pit's lip: a hop frees it
  w.why = 'run up'; o.move = d; o.jump = w.stuck > 12 && w.stuck % 20 < 10; return o;
}
