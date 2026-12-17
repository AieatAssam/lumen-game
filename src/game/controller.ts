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
  /** Seconds a wall jump is still allowed after leaving a wall, and that wall's side. */
  wallCoyote: number; coyoteSide: -1 | 0 | 1;
}
export interface Events { jump: boolean; wallJump: boolean; land: boolean }

export const TUNING = {
  maxSpeed: 5.0, // jump reach, and every generator limit, follow from it (envelope.ts)
  accelGround: 17, decelGround: 40,
  accelAir: 28, decelAir: 12,
  gravity: 36, fallMul: 1.85, lowJumpMul: 2.6, // snappy: falls faster than it rises
  jumpV: 13.5,          // apex ~2.5 m when held
  coyoteTime: 0.1,
  bufferTime: 0.12,
  wallSlideMax: 3.0, wallSlideEase: 22, // the slide catches a fall over a few frames, not in one
  wallJumpX: 8.0, wallJumpY: 12.5,
  wallLockTime: 0.2,     // after a kick: cannot steer back into the wall, and speed carries without a direction held
  wallCoyoteTime: 0.1,
};

/** Storm-peak gusts: they blow against the way through the level (toward -x) in a fixed cycle per zone: calm, a
 * telegraphed warning, then the gust. While it blows, an airborne body drifts with the air at up to `drift` m/s; feet
 * on the ground grip (a player standing still is never pushed off a ledge). Gaps inside gust zones are sized for a
 * jump made in a full gust (envelope.ts gustReach), and check-level proves every peaks level both calm and in gusts. */
export const GUST = { drift: 1.0, period: 7.5, warn: 1.6, blow: 2.2, rise: 0.3 };
/** Gust strength 0..1 at time t for the zone starting at x0, and whether its warning is showing. */
export function gustAt(t: number, x0: number): { k: number; warn: boolean } {
  const ph = (t + ((x0 * 0.618) % GUST.period + GUST.period)) % GUST.period;
  const calm = GUST.period - GUST.warn - GUST.blow;
  if (ph < calm) return { k: 0, warn: false };
  if (ph < calm + GUST.warn) return { k: 0, warn: true };
  const u = ph - calm - GUST.warn;
  return { k: Math.min(1, u / GUST.rise, (GUST.blow - u) / GUST.rise), warn: false };
}

/** The core's gravity zones: the controller's tuning with gravity scaled (jump speeds unchanged), so a light zone
 * carries a jump higher and farther and a heavy one cuts it short. Precomputed: no allocation per tick. */
export const GRAVITY = { light: 0.55, heavy: 1.45 };
export const TUNING_LIGHT = { ...TUNING, gravity: TUNING.gravity * GRAVITY.light };
export const TUNING_HEAVY = { ...TUNING, gravity: TUNING.gravity * GRAVITY.heavy };
/** Tuning for a zone's gravity factor (1: none). */
export function tuningFor(k: number): typeof TUNING { return k < 1 ? TUNING_LIGHT : k > 1 ? TUNING_HEAVY : TUNING; }

export function newMoveState(): MoveState {
  return { vx: 0, vy: 0, grounded: false, wall: 0, wallSliding: false, coyote: 0, buffer: 0, jumping: false, wallLock: 0, lockSide: 0, wallCoyote: 0, coyoteSide: 0 };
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
  if (c.wall !== 0 && !c.grounded) { s.wallCoyote = t.wallCoyoteTime; s.coyoteSide = c.wall; } else s.wallCoyote = Math.max(0, s.wallCoyote - dt);
  if (c.grounded) s.wallCoyote = 0;

  // Horizontal: accelerate towards the target speed, never snap.
  const locked = s.wallLock > 0 && inp.move * s.lockSide > 0; // just wall-jumped: cannot push back into the wall
  const move = locked ? 0 : inp.move;
  const target = move * t.maxSpeed;
  const carry = s.wallLock > 0 && move === 0; // a kick keeps its speed through the lock: chained wall jumps need no direction
  const rate = carry ? 0 : move !== 0 ? (c.grounded ? t.accelGround : t.accelAir) : (c.grounded ? t.decelGround : t.decelAir);
  s.vx = approach(s.vx, target, rate * dt);

  // Jumps: ground/coyote jump, or wall jump away from a wall.
  if (s.buffer > 0 && s.coyote > 0) {
    s.vy = t.jumpV; s.coyote = 0; s.buffer = 0; s.jumping = true; ev.jump = true;
  } else if (s.buffer > 0 && !c.grounded && (c.wall !== 0 || s.wallCoyote > 0)) {
    // Always away from the wall, whatever is held; holding away adds a touch of distance, toward a touch of height.
    const side = c.wall !== 0 ? c.wall : s.coyoteSide;
    const shade = inp.move * -side; // +1 away, -1 toward
    s.vx = -side * t.wallJumpX * (1 + 0.08 * shade); s.vy = t.wallJumpY * (1 - 0.04 * shade);
    s.buffer = 0; s.jumping = true; s.wallCoyote = 0;
    s.lockSide = side; s.wallLock = t.wallLockTime; ev.wallJump = true;
  }

  // Gravity: heavier when falling, lighter while rising with the button released (variable height).
  let g = t.gravity;
  if (s.vy < 0) g *= t.fallMul;
  else if (s.jumping && !inp.jumpHeld) g *= t.lowJumpMul;
  s.vy -= g * dt;

  s.wall = c.wall;
  // Slides when falling against a wall, held direction or not; pushing away lets go at once.
  s.wallSliding = !c.grounded && c.wall !== 0 && s.vy < 0 && inp.move * c.wall >= 0;
  if (s.wallSliding) { // friction takes over from gravity: eases toward the slide speed (from above or below)
    s.vy += g * dt;
    s.vy = Math.min(s.vy, 0) + (-t.wallSlideMax - Math.min(s.vy, 0)) * (1 - Math.exp(-t.wallSlideEase * dt));
  }

  if (c.grounded && s.vy <= 0) { s.vy = 0; s.jumping = false; }
  s.grounded = c.grounded;
  return ev;
}
