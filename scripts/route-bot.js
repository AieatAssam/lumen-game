// The route rules shared by the in-page playtest agent and the Node replay (check-replay.ts): from the game and the
// level data alone, which way to go, when to jump (and for how long), when to dash. Plain script: the page gets it
// ahead of playtest-agent.js; Node imports it for the side effect. Writes o.right/left/jump/dash (o.right set by the caller first); keeps its state in A.
globalThis.routeBot = function routeBot(g, lv, A, o, rnd) {
  const x = g.x, mv = g.move; // o.right is the caller's (a fight may have turned it)
  // Terrain ahead: walls, steps and pits (from the level data).
  const c = lv.chunk(Math.max(0, Math.min(lv.constructor.indexAt ? lv.constructor.indexAt(x + 2) : 0, 999)));
  const feet = g.y - 0.9; // a reach margin below the real foot (thresholds below are tuned on it)
  const foot = g.y - 0.62; // CHAR_FOOT (half height 0.42 + radius 0.2): lifts are timed on the real foot
  let jumpNeed = false, longJ = false;
  for (const ch of [lv.chunk(lv.constructor.indexAt(x)), c]) {
    for (const b of ch.boxes) if (b.cx - b.hx > x && b.cx - b.hx - x < 1.4 && b.cy + b.hy > feet + 0.25 && b.cy - b.hy < feet + 1.6) { jumpNeed = true; if (b.cy + b.hy > feet + 1.6) longJ = true; } // a tall step: the held jump
    // Pits: take off near the rim; under a low ceiling (a short flat hop) right at it.
    const low = ch.boxes.some((b) => b.kind === 'ceiling' && Math.abs(b.cx - x) < b.hx + 1 && b.cy - b.hy - feet < 3.2);
    for (const p of ch.pits) { if (ch.lifts.some((l) => l.cx > p.x0 && l.cx < p.x1)) continue; /* a lift crossing: the lift logic times it */ const wide = p.x1 - p.x0 > 3; if (!p.shallow && p.x0 > x && p.x0 - x < (low || wide ? 0.35 : 1.2) + A.jit) { jumpNeed = true; longJ = true; if (A.retry > 1 || wide) A.dashPit = true; } } // wide: from the rim, with a dash, as a player would
  }
  if (lv.height(x + 0.9) > feet + 0.35) jumpNeed = true;
  // Lifts (the core): wait at the rim until the next lift's top is near our feet, and on a lift, ride it up before
  // jumping on: a player watches them, they do not jump blind.
  const lifts = [lv.chunk(lv.constructor.indexAt(x)), lv.chunk(lv.constructor.indexAt(x + 3))].flatMap((ch) => ch.lifts);
  const top = (l) => l.y0 + (l.y1 - l.y0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (g.worldTime / l.period + l.phase)));
  const at = (l, dt) => top({ ...l, phase: l.phase + dt / l.period }); // its top dt seconds from now
  const on = lifts.find((l) => Math.abs(x - l.cx) < l.hx + 0.1 && Math.abs(foot - top(l)) < 0.25);
  const next = lifts.filter((l) => l.cx - l.hx > x + 0.2 && l.cx - l.hx - x < (on ? 3 : 1.8)).sort((a, b) => a.cx - b.cx)[0];
  // Land on it where it will be: its top at arrival within a fall below and a jump above.
  const lands = (l) => { const t = at(l, Math.min(0.8, Math.max(0.25, (l.cx - x) / 4.3))); return t > foot - 1.0 && t < foot + 0.9; };
  if (mv.grounded && on && x < on.cx + on.hx - 0.35) { jumpNeed = false; A.stallT = 0; } // ride to its far edge first
  else if (mv.grounded && next) {
    if (lands(next)) { jumpNeed = true; longJ = true; } else { o.right = false; jumpNeed = false; A.stallT = 0; }
  } else if (mv.grounded && on) { // the far bank: go when the lift is high
    if (top(on) < on.y1 - 0.15) { o.right = false; jumpNeed = false; A.stallT = 0; } else { jumpNeed = true; longJ = true; }
  }
  // Stall ladder: back off and long-jump, then dash-jump, then wall-jump rhythm.
  if (A.stallT > 1.5) { jumpNeed = true; longJ = true; }
  if (A.stallT > 3 && A.stallT < 3.4) { o.right = false; o.left = true; }
  if (A.stallT > 5 && g.dashUnlocked && mv.vy > 0 && rnd() < 0.2) o.dash = true;
  if (mv.wall !== 0 && !mv.grounded && mv.vy < 1) jumpNeed = true; // climb: press again on every wall, once the rise is spent (a held jump still rising clears a low ledge; a kick would throw it off)
  // Jump: press, hold for a long one.
  if (jumpNeed && A.jumpT <= 0 && (mv.grounded || mv.wall !== 0 || mv.coyote > 0)) A.jumpT = longJ || A.stallT > 1.5 ? 22 : 12;
  // A new wall in the air (the other side of a shaft): let go one tick so the next press is a fresh wall kick.
  if (!mv.grounded && mv.wall !== 0 && mv.wall !== A.wallSide) { A.wallSide = mv.wall; A.jumpT = 0; A.relT = 1; }
  if (mv.grounded) A.wallSide = 0;
  if (A.relT > 0) { A.relT--; o.jump = false; return longJ; }
  if (A.jumpT > 0) { o.jump = A.jumpT > 1; A.jumpT--; }
  if (A.dashPit && g.dashUnlocked && !mv.grounded && mv.vy < 1) { o.dash = true; A.dashPit = false; } // a dash across what jumping missed
  return longJ;
};
