import RAPIER from '@dimforge/rapier2d-compat';
import { LEVEL, type Ground } from '../world/terrain';
import { levelBoxes } from '../world/level';
import type { Contacts } from './controller';

// Rapier 2D on the play plane. Terrain is a polyline sampled from the same height function the mesh uses.
// The character is a kinematic capsule driven by Rapier's character controller, so it slides, climbs
// small steps and reports ground and wall contacts.

export const CHAR_HALF_HEIGHT = 0.42;
export const CHAR_RADIUS = 0.2;
/** Distance from the body centre down to the soles. */
export const CHAR_FOOT = CHAR_HALF_HEIGHT + CHAR_RADIUS;

/** Collision groups, (memberships << 16) | filter. The player and enemies collide with terrain, never with each other. */
export const PLAYER_GROUPS = 0x0001_0001;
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

  constructor(ground: Ground, startX: number) {
    this.world = new RAPIER.World({ x: 0, y: 0 }); // gravity is the controller's job
    this.addTerrain(ground);
    this.body = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(startX, ground.height(startX) + CHAR_FOOT));
    this.collider = this.world.createCollider(RAPIER.ColliderDesc.capsule(CHAR_HALF_HEIGHT, CHAR_RADIUS).setCollisionGroups(PLAYER_GROUPS), this.body);
    this.kcc = this.world.createCharacterController(0.02);
    this.kcc.setMaxSlopeClimbAngle(50 * Math.PI / 180);
    this.kcc.setMinSlopeSlideAngle(60 * Math.PI / 180);
    this.kcc.enableAutostep(0.25, 0.2, false); // small bumps only, not the wall or ledge
    this.kcc.enableSnapToGround(0.15);
    this.world.step();
  }

  private addTerrain(ground: Ground): void {
    const x0 = LEVEL.x0 - 40, x1 = LEVEL.x1 + 40, n = Math.round((x1 - x0) / 0.25);
    const verts = new Float32Array((n + 1) * 2), idx = new Uint32Array(n * 2);
    for (let i = 0; i <= n; i++) {
      const x = x0 + i * 0.25;
      verts[i * 2] = x; verts[i * 2 + 1] = ground.height(x);
      if (i < n) { idx[i * 2] = i; idx[i * 2 + 1] = i + 1; }
    }
    this.world.createCollider(RAPIER.ColliderDesc.polyline(verts, idx));
    for (const b of levelBoxes(ground)) this.box(b.cx, b.cy, b.hx, b.hy);
  }

  private box(cx: number, cy: number, hx: number, hy: number): void {
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy).setTranslation(cx, cy));
  }

  /** Moves the character by the desired delta, updates contacts. Returns the actual position. */
  /** Moves the body instantly (respawn). Contacts are refreshed on the next move. */
  teleport(x: number, y: number): void { this.body.setTranslation({ x, y }, true); }

  move(x: number, y: number, dx: number, dy: number): { x: number; y: number; vx: number; vy: number } {
    this.kcc.computeColliderMovement(this.collider, { x: dx, y: dy }, undefined, PLAYER_GROUPS);
    const m = this.kcc.computedMovement();
    const nx = x + m.x, ny = y + m.y;
    this.body.setNextKinematicTranslation({ x: nx, y: ny });
    this.world.step();
    let wall: -1 | 0 | 1 = 0;
    for (let i = 0; i < this.kcc.numComputedCollisions(); i++) {
      const c = this.kcc.computedCollision(i);
      if (!c) continue;
      const n = c.normal1;
      if (Math.abs(n.x) > 0.7 && Math.abs(n.y) < 0.5) wall = n.x < 0 ? 1 : -1; // normal points away from the wall
    }
    this.contacts = { grounded: this.kcc.computedGrounded(), wall };
    return { x: nx, y: ny, vx: m.x, vy: m.y };
  }
}
