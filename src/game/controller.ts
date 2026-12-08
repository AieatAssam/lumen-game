// Pure platformer controller: no Rapier, no three. The physics layer supplies contacts and moves the body.
// Units: metres and seconds. Erasable TypeScript only, so scripts/check-controller.ts runs under Node's type stripping.

/** Character capsule (Rapier, physics.ts): half height of the straight part and radius. */
export const CHAR_HALF_HEIGHT = 0.42;
export const CHAR_RADIUS = 0.2;
/** Distance from the body centre down to the soles. */
export const CHAR_FOOT = CHAR_HALF_HEIGHT + CHAR_RADIUS;

export interface Input { move: number; jumpPressed: boolean; jumpHeld: boolean; attack?: boolean }
/** Wall contact: -1 wall on the left, +1 wall on the right, 0 none. */
export interface Contacts { grounded: boolean; wall: -1 | 0 | 1 }
export interface MoveState {
  vx: number; vy: number;
  grounded: boolean; wall: -1 | 0 | 1; wallSliding: boolean;
  coyote: number; buffer: number; jumping: boolean;
  wallLock: number; lockSide: -1 | 0 | 1;
}
export interface Events { jump: boolean; wallJump: boolean; land: boolean }

export const TUNING = {
  maxSpeed: 4.3,
  accelGround: 17, decelGround: 40,
  accelAir: 28, decelAir: 12,
  gravity: 36, fallMul: 1.6, lowJumpMul: 2.6,
  jumpV: 13.5,          // apex ~2.5 m when held
  coyoteTime: 0.1,
  bufferTime: 0.12,
  wallSlideMax: 3.0,
  wallJumpX: 8.0, wallJumpY: 12.5,
  wallLockTime: 0.2,
};

export function newMoveState(): MoveState {
  return { vx: 0, vy: 0, grounded: false, wall: 0, wallSliding: false, coyote: 0, buffer: 0, jumping: false, wallLock: 0, lockSide: 0 };
}

function approach(v: number, target: number, step: number): number {
  return v < target ? Math.min(v + step, target) : Math.max(v - step, target);
}

export function stepController(s: MoveState, inp: Input, c: Contacts, dt: number, t = TUNING): Events {
  const ev: Events = { jump: false, wallJump: false, land: false };
  if (c.grounded && !s.grounded && s.vy <= 0) ev.land = true;

  s.coyote = c.grounded ? t.coyoteTime : Math.max(0, s.coyote - dt);
  s.buffer = inp.jumpPressed ? t.bufferTime : Math.max(0, s.buffer - dt);
  s.wallLock = Math.max(0, s.wallLock - dt);

  // Horizontal: accelerate towards the target speed, never snap.
  const locked = s.wallLock > 0 && inp.move * s.lockSide > 0; // just wall-jumped: cannot push back into the wall
  const move = locked ? 0 : inp.move;
  const target = move * t.maxSpeed;
  const rate = move !== 0 ? (c.grounded ? t.accelGround : t.accelAir) : (c.grounded ? t.decelGround : t.decelAir);
  s.vx = approach(s.vx, target, rate * dt);

  // Jumps: ground/coyote jump, or wall jump away from a wall.
  if (s.buffer > 0 && s.coyote > 0) {
    s.vy = t.jumpV; s.coyote = 0; s.buffer = 0; s.jumping = true; ev.jump = true;
  } else if (s.buffer > 0 && !c.grounded && c.wall !== 0) {
    s.vx = -c.wall * t.wallJumpX; s.vy = t.wallJumpY; s.buffer = 0; s.jumping = true;
    s.lockSide = c.wall; s.wallLock = t.wallLockTime; ev.wallJump = true;
  }

  // Gravity: heavier when falling, lighter while rising with the button released (variable height).
  let g = t.gravity;
  if (s.vy < 0) g *= t.fallMul;
  else if (s.jumping && !inp.jumpHeld) g *= t.lowJumpMul;
  s.vy -= g * dt;

  s.wall = c.wall;
  s.wallSliding = !c.grounded && c.wall !== 0 && s.vy < 0;
  if (s.wallSliding) s.vy = Math.max(s.vy, -t.wallSlideMax);

  if (c.grounded && s.vy <= 0) { s.vy = 0; s.jumping = false; }
  s.grounded = c.grounded;
  return ev;
}
