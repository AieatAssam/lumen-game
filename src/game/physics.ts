import RAPIER from '@dimforge/rapier2d-compat';
import { CHAR_FOOT, CHAR_HALF_HEIGHT, CHAR_RADIUS, type Contacts, type MoveState } from './controller.ts';

// Rapier 2D on the play plane. Terrain arrives per chunk as a polyline sampled from the level's height function
// (the same samples the mesh uses) plus cuboids for blocks; chunks add and remove their colliders as they stream.
// The character is a kinematic capsule driven by Rapier's character controller, so it slides, climbs
// small steps and reports ground and wall contacts. No three imports: scripts run this under Node.

export { CHAR_FOOT, CHAR_HALF_HEIGHT, CHAR_RADIUS };

/** Collision groups, (memberships << 16) | filter. The player and enemies collide with terrain, never with each other. */
export const PLAYER_GROUPS = 0x0001_0001;
/** How far either side the body feels for a wall (m). */
const WALL_PROBE = 0.04;
export const ENEMY_GROUPS = 0x0002_0001;

export async function initRapier(): Promise<void> {
  await RAPIER.init();
}

export class Physics {
  readonly world: RAPIER.World;
  private readonly body: RAPIER.RigidBody;
  private readonly collider: RAPIER.Collider;
  private readonly kcc: RAPIER.KinematicCharacterController;
  /** Contacts from the last move, for the controller's next step. */
  contacts: Contacts = { grounded: false, wall: 0 };

  /** Frees the Rapier world (WASM memory): a biome change in place builds a new one. */
  free(): void { this.world.removeCharacterController(this.kcc); this.world.free(); }

  constructor(startX: number, startFeetY: number) {
    this.world = new RAPIER.World({ x: 0, y: 0 }); // gravity is the controller's job
    this.body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(startX, startFeetY + CHAR_FOOT));
    this.collider = this.world.createCollider(RAPIER.ColliderDesc.capsule(CHAR_HALF_HEIGHT, CHAR_RADIUS).setCollisionGroups(PLAYER_GROUPS), this.body);
    this.kcc = this.world.createCharacterController(0.02);
    this.kcc.setMaxSlopeClimbAngle(50 * Math.PI / 180);
    this.kcc.setMinSlopeSlideAngle(60 * Math.PI / 180);
    this.kcc.enableAutostep(0.25, 0.2, false); // small bumps only, not the wall or ledge
    this.kcc.enableSnapToGround(0.15);
    this.world.step();
  }

  /** Terrain polyline through (x0 + k * step, heights[k]). */
  addTerrain(x0: number, step: number, heights: ArrayLike<number>): RAPIER.Collider {
    const n = heights.length - 1, verts = new Float32Array((n + 1) * 2), idx = new Uint32Array(n * 2);
    for (let i = 0; i <= n; i++) {
      verts[i * 2] = x0 + i * step; verts[i * 2 + 1] = heights[i];
      if (i < n) { idx[i * 2] = i; idx[i * 2 + 1] = i + 1; }
    }
    return this.world.createCollider(RAPIER.ColliderDesc.polyline(verts, idx));
  }

  addBox(cx: number, cy: number, hx: number, hy: number): RAPIER.Collider {
    return this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy).setTranslation(cx, cy));
  }

  /** A kinematic slab (the core's lifts): move it with setNextKinematicTranslation every tick. */
  addLift(cx: number, cy: number, hx: number, hy: number): RAPIER.RigidBody {
    const b = this.world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(cx, cy));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy), b);
    return b;
  }

  remove(c: RAPIER.Collider): void { this.world.removeCollider(c, false); }

  /** Moves the character by the desired delta, updates contacts. Returns the actual position. */
  /** Moves the body instantly (respawn). Contacts are refreshed on the next move. */
  teleport(x: number, y: number): void { this.body.setTranslation({ x, y }, true); }

  move(x: number, y: number, dx: number, dy: number): { x: number; y: number; vx: number; vy: number } {
    this.kcc.computeColliderMovement(this.collider, { x: dx, y: dy }, undefined, PLAYER_GROUPS);
    const m = this.kcc.computedMovement();
    const nx = x + m.x, ny = y + m.y;
    this.body.setNextKinematicTranslation({ x: nx, y: ny });
    this.world.step();
    const grounded = this.kcc.computedGrounded();
    // Wall contact is probed on both sides every tick, not read from this tick's own collisions: those only exist
    // while moving into the wall, so letting go of the direction used to drop the wall (no slide, no wall jump).
    let wall: -1 | 0 | 1 = 0;
    for (const side of [1, -1] as const) {
      this.kcc.computeColliderMovement(this.collider, { x: side * WALL_PROBE, y: 0 }, undefined, PLAYER_GROUPS);
      if (Math.abs(this.kcc.computedMovement().x) > WALL_PROBE * 0.5) continue;
      for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
        const n = this.kcc.computedCollision(i)?.normal1;
        if (n && Math.abs(n.x) > 0.7 && Math.abs(n.y) < 0.5) { wall = side; break; }
      }
      if (wall) break;
    }
    this.contacts = { grounded, wall };
    return { x: nx, y: ny, vx: m.x, vy: m.y };
  }
}

/**
 * One tick of body motion at the controller's velocity (plus a sideways push): moves through Rapier, then kills the
 * velocity a wall, floor or ceiling blocked, so the controller does not build up against them. Climbing a slope also
 * shortens the horizontal step; that must not count as blocked, or the run stalls at a crawl on every hill.
 */
export function moveBody(phys: Physics, x: number, y: number, m: MoveState, pushX: number, dt: number): { x: number; y: number } {
  const r = phys.move(x, y, (m.vx + pushX) * dt, m.vy * dt);
  const reqX = m.vx * dt, reqY = m.vy * dt;
  if (phys.contacts.wall !== 0 && Math.abs(r.vx) < Math.abs(reqX) - 1e-5) m.vx = r.vx / dt;
  if (reqY !== 0 && r.vy * Math.sign(reqY) < Math.abs(reqY) - 1e-5) m.vy = Math.sign(reqY) > 0 ? Math.max(0, r.vy / dt) : Math.min(0, r.vy / dt);
  return r;
}
