// The envelope survives the real physics: each section template at its generator limits (widest gap, highest step,
// tallest wall in the narrowest and the widest shaft, lowest cave) is crossed by a simple reactive agent driving the
// real controller through the real Rapier body (Physics, moveBody: the same calls Game.step makes). check-level.ts
// proves every seed with a simplified collision model; this proves that model is not kinder than Rapier at the limits.
// Run: npm run check.
import assert from 'node:assert/strict';
import { CHAR_FOOT, newMoveState, stepController, TUNING } from '../src/game/controller.ts';
import { initRapier, moveBody, Physics } from '../src/game/physics.ts';
import { LIMITS } from '../src/world/levelgen.ts';

await initRapier();
const DT = 1 / 60;

interface Course { name: string; heights: (x: number) => number; boxes: [number, number, number, number][]; jumpAt: number; done: (x: number, feet: number, grounded: boolean) => boolean }

function run(c: Course): void {
  const phys = new Physics(4, c.heights(4));
  const hs: number[] = [];
  for (let x = 0; x <= 80; x += 0.25) hs.push(c.heights(x));
  phys.addTerrain(0, 0.25, hs);
  for (const [x0, x1, y0, y1] of c.boxes) phys.addBox((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2);
  const m = newMoveState();
  let x = 4, y = c.heights(4) + CHAR_FOOT, dir = 1, prevJump = false, jumped = false;
  phys.move(x, y, 0, -0.01);
  for (let t = 0; t < 60 * 12; t++) {
    const ct = phys.contacts;
    // Run right; jump once at jumpAt; off any wall while airborne, kick away (fresh press each time); hold while rising.
    let jump = false;
    if (!jumped && x >= c.jumpAt) { jump = true; jumped = true; }
    else if (jumped && !ct.grounded && ct.wall !== 0 && !prevJump) { jump = true; dir = -ct.wall; }
    else if (jumped && m.vy > 0) jump = prevJump || m.jumping; // keep holding a jump in progress
    const pressed = jump && !prevJump;
    stepController(m, { move: dir, jumpPressed: pressed, jumpHeld: jump }, ct, DT, TUNING);
    prevJump = jump;
    const r = moveBody(phys, x, y, m, 0, DT);
    x = r.x; y = r.y;
    if (c.done(x, y - CHAR_FOOT, phys.contacts.grounded)) { console.log(`check-level-physics: ${c.name}: crossed in ${(t * DT).toFixed(2)} s`); return; }
    assert.ok(y - CHAR_FOOT > -6, `${c.name}: fell in at x ${x.toFixed(2)}`);
  }
  assert.fail(`${c.name}: not crossed (stuck at x ${x.toFixed(2)}, feet ${(y - CHAR_FOOT).toFixed(2)})`);
}

const flat = () => 0;
// Widest gap: the rims are the last and first solid samples, as the generator cuts pits.
const g0 = 20, g1 = 20 + LIMITS.gapMax;
run({ name: `gap ${LIMITS.gapMax} m`, heights: (x) => (x > g0 + 0.01 && x < g1 - 0.01 ? -14 : 0), boxes: [], jumpAt: g0 - 0.15, done: (x, f, g) => g && x > g1 + 0.5 && f > -0.1 });
// Highest step.
run({ name: `step ${LIMITS.stepMax.toFixed(2)} m`, heights: flat, boxes: [[20, 26, -2, LIMITS.stepMax]], jumpAt: 19.0, done: (x, f, g) => g && x > 20.3 && f > LIMITS.stepMax - 0.05 });
// Tallest wall in the narrowest and the widest shaft, with the lowest overhang.
for (const w of [LIMITS.chimneyMin, LIMITS.chimneyMax]) {
  const top = LIMITS.wallMax, wf = 30;
  run({
    name: `shaft ${w.toFixed(2)} m wide, wall ${top.toFixed(2)} m`, heights: flat,
    boxes: [[wf, wf + 4, -2, top], [wf - w - 4, wf - w, LIMITS.headroom, top + 0.8]],
    jumpAt: wf - 0.5, done: (x, f, g) => g && x > wf && f > top - 0.05,
  });
}
// Lowest cave roof, jumped under.
run({ name: `cave roof ${LIMITS.headroom} m`, heights: flat, boxes: [[16, 34, LIMITS.headroom, 8]], jumpAt: 20, done: (x, f, g) => g && x > 36 });
// Caverns: a crystal bridge (thin slab) between two widest gaps over a chasm, and climbing out of the deepest hollow.
{
  const a = 20, b = a + LIMITS.gapMax, c = b + 3, e = c + LIMITS.gapMax;
  // Onto the slab across the widest gap (leaving it is the same gap mirrored, crossed above).
  run({ name: `crystal bridge 0.35 m thick across a ${LIMITS.gapMax} m gap`, heights: (x) => (x > a + 0.01 && x < e - 0.01 ? -14 : 0), boxes: [[b, c, -0.35, 0]], jumpAt: a - 0.15, done: (x, f, g) => g && x > b + 0.3 && f > -0.05 });
  // The agent jumps once: let it drop in first, then the jump at the far wall is its one jump.
  const h0 = 20, h1 = 26, dep = LIMITS.stepMax;
  run({ name: `hollow ${dep.toFixed(2)} m deep`, heights: (x) => (x > h0 && x < h1 ? -dep : 0), boxes: [], jumpAt: h1 - 1.2, done: (x, f, g) => g && x > h1 + 0.5 && f > -0.1 });
}
