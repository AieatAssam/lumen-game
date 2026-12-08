import * as THREE from 'three';
import { Player } from '../render/player';
import { LEVEL, type Ground } from '../world/terrain';
import { newMoveState, stepController, TUNING, type Events, type Input, type MoveState } from './controller';
import { CHAR_FOOT, Physics } from './physics';
import type { RawInput } from './input';
import { COMBAT, newCombatState, resetCombat, takeDamage, tickCombat, tryAttack, type CombatState } from './combat';

export const DT = 1 / 60;
const MAX_FRAME = 0.25;

/** Fixed-step simulation: controller, Rapier body, rig, and a spring camera. Render interpolates between ticks. */
export class Game {
  readonly phys: Physics;
  readonly move: MoveState = newMoveState();
  /** Body centre, world space. */
  x: number; y: number;
  prevX: number; prevY: number;
  /** Camera position (world). */
  camX: number; camY: number; camVX = 0; camVY = 0;
  prevCamX: number; prevCamY: number;
  tick = 0;
  /** Last height the camera framed while the player was on a surface, so jumps do not bob the camera. */
  private camFeetY: number;
  private acc = 0;
  private prevJump = false;
  private prevAttack = false;
  readonly combat: CombatState = newCombatState();
  /** Sideways knock from a hit, decays each tick and adds to the body's motion. */
  private knock = 0;
  /** Seconds of hurt dimming left. */
  private hurtT = 0;
  /** Called on a hit that lands (sound). */
  onHurt?: () => void;
  /** Controller events since the last drainEvents(), for prompts. shortHop: jump released while still rising. attack: a swing started. */
  private pending = { jump: false, wallJump: false, wallSlide: false, shortHop: false, attack: false };
  drainEvents(): { jump: boolean; wallJump: boolean; wallSlide: boolean; shortHop: boolean; attack: boolean } {
    const out = { ...this.pending };
    this.pending = { jump: false, wallJump: false, wallSlide: false, shortHop: false, attack: false };
    return out;
  }
  /** Facing for attacks and dashes: the last direction of travel. */
  get facing(): number { return this.player.facing; }

  private readonly startX: number;
  constructor(private readonly ground: Ground, private readonly player: Player, private readonly camera: THREE.PerspectiveCamera, startX: number) {
    this.startX = startX;
    this.phys = new Physics(ground, startX);
    player.reset(startX);
    this.x = this.prevX = startX;
    this.y = this.prevY = ground.height(startX) + CHAR_FOOT;
    this.camX = this.prevCamX = startX;
    this.camY = this.prevCamY = ground.height(startX) + 1.7;
    this.camFeetY = ground.height(startX);
  }

  get simTime(): number { return this.tick * DT; }
  get grounded(): boolean { return this.move.grounded; }

  /** Advances simulation by real frame time. Returns the interpolation factor for rendering. */
  advance(frameDt: number, sample: (time: number) => RawInput): number {
    this.acc += Math.min(frameDt, MAX_FRAME);
    while (this.acc >= DT) {
      this.acc -= DT;
      const raw = sample(this.simTime); // per tick, so scripted demos are independent of frame timing
      this.step({ move: raw.move, jumpPressed: raw.jump && !this.prevJump, jumpHeld: raw.jump, attack: raw.attack && !this.prevAttack });
      this.prevJump = raw.jump; this.prevAttack = raw.attack;
    }
    return this.acc / DT;
  }

  /** One fixed tick. Public so checks and demos can drive the simulation deterministically. */
  step(input: Input): void {
    this.prevX = this.x; this.prevY = this.y; this.prevCamX = this.camX; this.prevCamY = this.camY;
    const rising = this.move.jumping && !input.jumpHeld && this.move.vy > 0;
    const ev: Events = stepController(this.move, input, this.phys.contacts, DT, TUNING);
    this.pending.jump ||= ev.jump;
    this.pending.wallJump ||= ev.wallJump;
    this.pending.wallSlide ||= this.move.wallSliding;
    this.pending.shortHop ||= rising;
    tickCombat(this.combat, DT);
    const kx = this.knock; this.knock *= Math.exp(-9 * DT); if (Math.abs(this.knock) < 0.05) this.knock = 0;
    this.hurtT = Math.max(0, this.hurtT - DT);
    this.player.dimK = (0.35 + 0.65 * this.combat.hp / COMBAT.maxHealth) * (1 - 0.6 * (this.hurtT / 0.35));
    if (input.attack && tryAttack(this.combat)) { this.pending.attack = true; this.player.punch(); }
    const r = this.phys.move(this.x, this.y, (this.move.vx + kx) * DT, this.move.vy * DT);
    // Motion blocked by a wall or a floor/ceiling kills velocity in that axis, so the controller does not build
    // up against them. Climbing a slope also shortens the horizontal step; that must not count as blocked, or
    // the run stalls at a crawl on every hill.
    const reqX = this.move.vx * DT, reqY = this.move.vy * DT;
    if (this.phys.contacts.wall !== 0 && Math.abs(r.vx) < Math.abs(reqX) - 1e-5) this.move.vx = r.vx / DT;
    if (reqY !== 0 && r.vy * Math.sign(reqY) < Math.abs(reqY) - 1e-5) this.move.vy = Math.sign(reqY) > 0 ? Math.max(0, r.vy / DT) : Math.min(0, r.vy / DT);
    this.x = r.x; this.y = r.y;
    this.player.tick(DT, {
      x: this.x, y: this.y, vx: this.move.vx, vy: this.move.vy, grounded: this.move.grounded,
      wall: this.move.wall, wallSliding: this.move.wallSliding, jumped: ev.jump || ev.wallJump, landed: ev.land,
      maxSpeed: TUNING.maxSpeed,
    });
    this.stepCamera();
    this.tick++;
  }

  /** A hit on the player: knock away from the source, brief invulnerability, dim the light; respawn at zero health. */
  damagePlayer(amount: number, fromX: number): void {
    if (takeDamage(this.combat, amount) === 0) return;
    this.knock = (this.x >= fromX ? 1 : -1) * COMBAT.hurtKnock;
    this.move.vy = 4;
    this.hurtT = 0.35;
    this.onHurt?.();
    if (this.combat.hp <= 0) this.respawn();
  }

  /** Back to the start with full health and a short invulnerability window. */
  respawn(): void {
    const x = this.startX, y = this.ground.height(x) + CHAR_FOOT;
    this.phys.teleport(x, y);
    this.x = this.prevX = x; this.y = this.prevY = y;
    this.camX = this.prevCamX = x; this.camY = this.prevCamY = this.ground.height(x) + 1.7;
    this.move.vx = 0; this.move.vy = 0; this.knock = 0;
    resetCombat(this.combat);
    this.combat.invuln = COMBAT.invulnTime;
  }

  // Spring follow with look-ahead: the target leads the player along its velocity; the spring overshoots slightly.
  private stepCamera(): void {
    const k = 22, c = 2 * Math.sqrt(k) * 0.85;
    const tx = this.x + THREE.MathUtils.clamp(this.move.vx * 0.35, -4, 4);
    // Frame the higher of the terrain ahead and the feet, but only update the feet while on a surface.
    if (this.move.grounded || this.move.wallSliding) this.camFeetY = this.y - CHAR_FOOT;
    const ty = Math.max(this.ground.height(tx), this.camFeetY) + 1.7;
    this.camVX += (k * (tx - this.camX) - c * this.camVX) * DT;
    this.camVY += (k * (ty - this.camY) - c * this.camVY) * DT;
    this.camX += this.camVX * DT;
    this.camY += this.camVY * DT;
  }

  /** Writes the interpolated player and camera state. Call once per display frame. */
  render(alpha: number): void {
    const x = this.prevX + (this.x - this.prevX) * alpha;
    const y = this.prevY + (this.y - this.prevY) * alpha;
    const cx = this.prevCamX + (this.camX - this.prevCamX) * alpha;
    const cy = this.prevCamY + (this.camY - this.prevCamY) * alpha;
    this.player.render(alpha);
    this.camera.position.set(cx, cy, this.camera.position.z);
    this.camera.lookAt(cx, cy + 0.2, 0);
  }

  get info(): string {
    const m = this.move;
    const state = m.wallSliding ? 'wall slide' : m.grounded ? 'ground' : 'air';
    return `state ${state}  vx ${m.vx.toFixed(2)}  vy ${m.vy.toFixed(2)}  x ${this.x.toFixed(2)}  y ${this.y.toFixed(2)}  t ${this.simTime.toFixed(2)}`;
  }
}
