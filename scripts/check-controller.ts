// Runnable check for src/game/controller.ts: coyote time, jump buffer, variable jump height, wall slide.
// Run: npm run check. Flat ground at y=0 and a wall at the right side are simulated here.
import { newMoveState, stepController, TUNING, type Contacts, type Input, type MoveState } from '../src/game/controller.ts';

const DT = 1 / 60;

// Minimal integrator: flat ground at y=0; optional wall at x=wallX (player stops at wallX - 0.3).
function run(frames: number, inputAt: (f: number, s: MoveState, y: number) => Input, opts: { wallX?: number; x0?: number; y0?: number } = {}) {
  const s = newMoveState();
  let x = opts.x0 ?? 0, y = opts.y0 ?? 0;
  const log: { f: number; x: number; y: number; ev: ReturnType<typeof stepController>; s: MoveState }[] = [];
  let maxY = y;
  for (let f = 0; f < frames; f++) {
    const grounded = y <= 1e-9 && s.vy <= 0;
    const wall: Contacts['wall'] = opts.wallX !== undefined && x >= opts.wallX - 0.3 ? 1 : 0;
    const ev = stepController(s, inputAt(f, s, y), { grounded, wall }, DT);
    x += s.vx * DT; y += s.vy * DT;
    if (opts.wallX !== undefined && x > opts.wallX - 0.3) { x = opts.wallX - 0.3; s.vx = 0; }
    if (y < 0) { y = 0; s.vy = 0; }
    maxY = Math.max(maxY, y);
    log.push({ f, x, y, ev, s: { ...s } });
  }
  return { log, maxY };
}

const hold = (frames: number[], pressAt: number, heldFor: number) => (f: number): Input => ({
  move: 0, jumpPressed: f === pressAt, jumpHeld: f >= pressAt && f < pressAt + heldFor,
});

// 1. Variable jump height: held jump rises higher than a tap released after 3 frames.
{
  const held = run(120, (f) => ({ move: 0, jumpPressed: f === 5, jumpHeld: f >= 5 && f < 5 + 60 }));
  const tap = run(120, (f) => ({ move: 0, jumpPressed: f === 5, jumpHeld: f >= 5 && f < 5 + 3 }));
  console.log(`apex held ${held.maxY.toFixed(2)} m, tap ${tap.maxY.toFixed(2)} m`);
  if (!(held.maxY > 2.0 && tap.maxY < held.maxY * 0.6)) throw new Error('variable jump height failed');
}

// 2. Coyote time: walking off a ledge, a jump 0.08 s later still works; 0.25 s later does not.
{
  const jumpAfter = (delay: number) => {
    const s = newMoveState();
    // Stand on ground for 10 frames, then airborne with no vertical motion (walked off).
    let jumped = false;
    for (let f = 0; f < 10; f++) stepController(s, { move: 0, jumpPressed: false, jumpHeld: false }, { grounded: true, wall: 0 }, DT);
    for (let f = 0; f < 60 && !jumped; f++) {
      const press = f === Math.round(delay / DT);
      const ev = stepController(s, { move: 0, jumpPressed: press, jumpHeld: false }, { grounded: false, wall: 0 }, DT);
      jumped = ev.jump;
    }
    return jumped;
  };
  if (!jumpAfter(0.08)) throw new Error('coyote time: jump 0.08 s after leaving ground should work');
  if (jumpAfter(0.25)) throw new Error('coyote time: jump 0.25 s after leaving ground should not work');
}

// 3. Jump buffer: pressing 0.08 s before landing jumps on the landing frame; 0.3 s before does not.
{
  const bufferedJump = (pressBefore: number) => {
    const s = newMoveState();
    s.vy = -6; // falling
    let jumped = false, landedAt = -1;
    for (let f = 0; f < 120 && !jumped; f++) {
      // Stand-in landing: ground contact begins after 24 frames.
      const grounded = f >= 24;
      if (grounded && landedAt < 0) landedAt = f;
      const press = f === 24 - Math.round(pressBefore / DT);
      const ev = stepController(s, { move: 0, jumpPressed: press, jumpHeld: false }, { grounded, wall: 0 }, DT);
      if (ev.jump) jumped = true;
      if (ev.jump && f < 24) return false;
    }
    return jumped;
  };
  if (!bufferedJump(0.08)) throw new Error('jump buffer: 0.08 s early press should jump on landing');
  if (bufferedJump(0.3)) throw new Error('jump buffer: 0.3 s early press should have expired');
}

// 4. Wall slide caps fall speed; wall jump pushes away from the wall.
{
  const s = newMoveState();
  for (let f = 0; f < 120; f++) stepController(s, { move: 1, jumpPressed: false, jumpHeld: false }, { grounded: false, wall: 1 }, DT);
  if (!s.wallSliding) throw new Error('wall slide: not sliding');
  if (Math.abs(s.vy + TUNING.wallSlideMax) > 1e-6) throw new Error(`wall slide: vy ${s.vy} not at cap ${-TUNING.wallSlideMax}`);
  stepController(s, { move: -1, jumpPressed: true, jumpHeld: true }, { grounded: false, wall: 1 }, DT);
  if (!(s.vy > 0 && s.vx < 0)) throw new Error('wall jump: should go up and away from the wall');
}

console.log('check-controller: all checks passed');
