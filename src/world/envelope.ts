// The player's movement envelope, measured by running the real controller (stepController with TUNING) in free
// flight: no numbers are copied from the controller. The level generator keeps every obstacle inside this
// envelope with a margin; scripts/check-level.ts then proves each generated level passable with the same controller.
// Pure and erasable TypeScript, so Node runs it under type stripping.
import { CHAR_RADIUS, GUST, newMoveState, stepController, TUNING, TUNING_HEAVY, TUNING_LIGHT, type Input } from '../game/controller.ts';
import { COMBAT } from '../game/combat.ts';

export const SIM_DT = 1 / 60;

/** Body-centre offsets per tick of one free-flight jump. */
export interface Arc { dx: number[]; dy: number[] }

/** A ground jump at run-up speed v0, jump held for `hold` ticks, `move` held throughout. Ends 6 m below takeoff. */
export function jumpArc(v0: number, hold: number, move: number, tuning = TUNING): Arc {
  const s = newMoveState();
  s.vx = v0;
  const arc: Arc = { dx: [], dy: [] };
  let x = 0, y = 0;
  for (let t = 0; t < 400 && y > -6; t++) {
    const inp: Input = { move, jumpPressed: t === 0, jumpHeld: t < hold };
    stepController(s, inp, { grounded: t === 0, wall: 0 }, SIM_DT, tuning);
    x += s.vx * SIM_DT; y += s.vy * SIM_DT;
    arc.dx.push(x); arc.dy.push(y);
  }
  return arc;
}

/** A wall jump off a wall on the left (kick to +x), jump held `hold` ticks, `move` held throughout. */
export function wallJumpArc(hold: number, move: number): Arc {
  const s = newMoveState();
  const arc: Arc = { dx: [], dy: [] };
  let x = 0, y = 0;
  for (let t = 0; t < 400 && y > -6; t++) {
    stepController(s, { move, jumpPressed: t === 0, jumpHeld: t < hold }, { grounded: false, wall: t === 0 ? -1 : 0 }, SIM_DT, TUNING);
    x += s.vx * SIM_DT; y += s.vy * SIM_DT;
    arc.dx.push(x); arc.dy.push(y);
  }
  return arc;
}

const maxOf = (a: number[]) => a.reduce((m, v) => Math.max(m, v), -Infinity);

/** Horizontal distance the body centre covers before the arc falls back below dy (relative height). */
export function reachAt(arc: Arc, dy: number): number {
  let best = 0;
  for (let i = 0; i < arc.dy.length; i++) if (arc.dy[i] >= dy) best = Math.max(best, arc.dx[i]);
  return best;
}

export interface Envelope {
  /** Feet rise at the apex: jump held throughout, and a one-tick tap. */
  heldApex: number; tapApex: number;
  /** Ground speed after a run-up, and the run-up distance needed to reach it from rest. */
  runSpeed: number; runUp: number;
  /** Farthest horizontal centre travel landing at the same height (held jump at run speed). */
  flatReach: number;
  /** Centre travel landing `dy` higher (positive) or lower. */
  reach(dy: number): number;
  /** Height gained between two facing walls `w` apart (face to face), kicking from one and reaching the other. */
  chimneyGain(w: number): number;
  /** Chimney widths with a gain of at least 1 m per kick. */
  chimneyMin: number; chimneyMax: number;
  /** Whether a single wall can be climbed by kicking off it and steering back (it cannot with these constants). */
  singleWallClimb: boolean;
  /** Farthest centre travel landing level when the whole flight is made in a full headwind gust (storm peaks). */
  gustReach: number;
  /** The core's gravity zones: held-jump apex and level reach in a light and in a heavy zone. */
  lightApex: number; lightReach: number; heavyApex: number; heavyReach: number;
  /** Flare Dash: horizontal distance of one dash. A separate ability set: the ash forest may never require it. */
  dashReach: number;
}

function compute(): Envelope {
  const run = TUNING.maxSpeed;
  const held = jumpArc(run, 1e9, 1), tap = jumpArc(run, 1, 1);
  const chimneyGain = (w: number) => {
    // Body centre leaves the first face at +radius and touches the far face at w - radius.
    // Best of holding away and holding nothing (the kick's speed carries through the lock when nothing is held).
    const need = w - 2 * CHAR_RADIUS;
    let best = -Infinity;
    for (const move of [1, 0]) { const a = wallJumpArc(1e9, move); for (let i = 0; i < a.dx.length; i++) if (a.dx[i] >= need) { best = Math.max(best, a.dy[i]); break; } }
    return best;
  };
  let chimneyMin = Infinity, chimneyMax = 0;
  for (let w = 0.6; w <= 6; w += 0.05) if (chimneyGain(w) >= 1) { chimneyMin = Math.min(chimneyMin, w); chimneyMax = Math.max(chimneyMax, w); }
  // Single wall: kick off, then steer back into the same wall as soon as the lock allows. Climbable if it gets back
  // to the wall higher than it left.
  const back = wallJumpArc(1e9, -1);
  let singleWallClimb = false;
  for (let i = 1; i < back.dx.length; i++) if (back.dx[i] <= 0 && back.dx[i - 1] > 0) { singleWallClimb = back.dy[i] > 0; break; }
  const dashReach = COMBAT.dashSpeed * (COMBAT.dashTime - COMBAT.dashWindup) + 1.5 * COMBAT.dashWindup;
  return {
    heldApex: maxOf(held.dy), tapApex: maxOf(tap.dy),
    runSpeed: run, runUp: (run * run) / (2 * TUNING.accelGround),
    flatReach: reachAt(held, 0),
    gustReach: reachAt({ dx: held.dx.map((x, i) => x - GUST.drift * (i + 1) * SIM_DT), dy: held.dy }, 0),
    reach: (dy: number) => reachAt(held, dy),
    chimneyGain, chimneyMin, chimneyMax, singleWallClimb, dashReach,
    ...(() => { const l = jumpArc(run, 1e9, 1, TUNING_LIGHT), h = jumpArc(run, 1e9, 1, TUNING_HEAVY); return { lightApex: maxOf(l.dy), lightReach: reachAt(l, 0), heavyApex: maxOf(h.dy), heavyReach: reachAt(h, 0) }; })(),
  };
}

export const ENVELOPE: Envelope = compute();
