import { logEvent } from '../playtest';
import * as THREE from 'three';
import { Player } from '../render/player';
import { LEVEL, type Ground } from '../world/terrain';
import { GUST, gustAt, newMoveState, stepController, TUNING, tuningFor, type Events, type Input, type MoveState } from './controller';
import { LEVEL_CHUNKS, LIFT_THICK, resumeInLevel, RESUME_MIN, RESUME_MAX, tideAt } from '../world/levelgen';
import { newMover, stepMover, strikeKeys, type Key, type Mover, type MoverEvent } from './movers';
import { CHAR_FOOT, CHAR_HALF_HEIGHT, CHAR_RADIUS, moveBody, Physics } from './physics';
import type { RawInput } from './input';
import { PRESSURE, LIGHT, COMBAT, canDash, dashMotion, newCombatState, resetCombat, takeDamage, tickCombat, tryAttack, tryDash, type CombatState } from './combat';
import type { Crawlers, CrawlerHit } from './crawler';
import type { Flyers } from './flyer';
export interface ArcTarget { x: number; y: number; hit: (dmg: number, dir: number, id: number) => void }
import type { BossActor } from './bossActor';
import type { UndertowActor } from './undertowActor';
import type { GeodeActor } from './geodeActor';
import type { TempestActor } from './tempestActor';
import type { HeartActor } from './heartActor';
import { BOON, phoenixSaves, prismBeams, type PowerUp, NOVA, novaReach, wellAt, tickNova, ARC, arcChain, arcThroughWell, DILATION, echoesStrike, newDilation, tickDilation, shieldTurns, WELL, wellPull, wellRadius } from './combat';

/** An impact for the frame loop to dress (sparks, ripple, sound). kind: 'hit' on an enemy, 'kill', 'hurt' on the player. */
export interface Impact { x: number; y: number; strength: number; kind: 'hit' | 'kill' | 'hurt' }
const NO_EVENTS: Events = { jump: false, wallJump: false, land: false };

export const DT = 1 / 60;

/** The body's centre y for a spawn at x: on the ground, or on top of a block whose solid reaches into the space a
 * figure standing on the ground there would fill (a raised ledge: on it, never inside its rock). */
/** Place the rig's pose at the resolved spawn (x, y), not at the terrain under x (a bridge deck or a ledge top sits
 * above it). ponytail: Player.reset reads ground.height itself and lives in the hero's file; this lends it the spawn
 * height for that one call. Give reset a y and drop the shim when that file is free. */
function poseAt(player: Player, ground: Ground, x: number, y: number): void {
  const h = ground.height;
  ground.height = (q: number) => (q === x ? y - CHAR_FOOT : h(q));
  try { player.reset(x); } finally { ground.height = h; }
}
export function spawnY(level: Ground['level'], x: number): number {
  let feet = level.height(x);
  const p = level.pitAt(x), lethal = !!p && !p.shallow;
  const i = Math.floor((x - level.chunk(0).x0) / (level.chunk(1).x0 - level.chunk(0).x0));
  for (let pass = 0; pass < 3; pass++) for (const j of [i - 1, i, i + 1]) {
    if (j < 0 || j >= LEVEL_CHUNKS) continue;
    for (const b of level.chunk(j).boxes) {
      if (Math.abs(x - b.cx) >= b.hx + CHAR_RADIUS) continue;
      const top = b.cy + b.hy, bottom = b.cy - b.hy;
      // Over a lethal pit any deck is the floor (a bridge high over the bed); elsewhere a block counts when the body
      // standing below would overlap it.
      if (top > feet && (lethal || bottom < feet + 2 * (CHAR_HALF_HEIGHT + CHAR_RADIUS))) feet = top;
    }
  }
  return feet + CHAR_FOOT;
}

/** Where a figure may stand and resume (review 25: the one rule for the quit and the loader). y is the body's centre.
 * Ground outside lethal pits (a wading pool is ground), or a static box over a pit: a bridge deck, a platform. A lift
 * is never kept: it moves on. The level's resume range bounds x. */
export function standable(level: Ground['level'], x: number, y: number): boolean {
  if (!resumeInLevel(x) || !Number.isFinite(y)) return false;
  const feet = y - CHAR_FOOT, p = level.pitAt(x);
  // Never inside a block: a body there is pushed out (or falls) on the first tick.
  const i = Math.floor((x - level.chunk(0).x0) / (level.chunk(1).x0 - level.chunk(0).x0));
  for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS && level.chunk(j).boxes.some((b) => Math.abs(x - b.cx) < b.hx + CHAR_RADIUS - 0.05 && b.cy + b.hy > feet + 0.05 && b.cy - b.hy < feet + 2 * (CHAR_HALF_HEIGHT + CHAR_RADIUS))) return false;
  if (level.boxUnder(x, feet)) return true; // a deck within 0.3 m of the feet
  // Off lethal pits: the ground, or anything on it (a rock, a stump), up to 4 m; resuming there over safe ground can
  // at worst drop the figure onto that ground.
  const h = level.height(x);
  return (!p || !!p.shallow) && feet > h - 0.6 && feet < h + 4;
}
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
  /** Half the height the camera sees at the play plane (set by the frame loop from the camera's field of view). */
  viewHalfH = 6;
  /** How far the camera has drawn back (1: its own distance) to hold an airborne boss and the floor together. */
  zoomK = 1;
  /** The camera's own distance from the play plane. */
  readonly baseZ: number;
  prevCamX: number; prevCamY: number;
  tick = 0;
  /** Last height the camera framed while the player was on a surface, so jumps do not bob the camera. */
  private camFeetY: number;
  private acc = 0;
  private prevJump = false;
  private prevAttack = false; private prevDash = false;
  readonly combat: CombatState = newCombatState();
  /** Sideways knock from a hit, decays each tick and adds to the body's motion. */
  private knock = 0;
  /** Seconds of hurt dimming left. */
  private hurtT = 0;
  /** Called on a hit that lands (sound). */
  onHurt?: () => void;
  /** Enemies of the level, stepped with the player. */
  enemies?: Crawlers;
  flyers?: Flyers;
  /** The level's boss, in its arena. */
  boss?: BossActor | UndertowActor | GeodeActor | TempestActor | HeartActor;
  /** Arc level (0: locked); see arcChain. */
  arcLevel = 0;
  arcCd = 0;
  /** Gravity Well level (0: locked), cooldown, the live well, and the debris shield. */
  wellLevel = 0; wellCd = 0;
  /** x the Well auto-aims at (a boss phase that needs it), or null. */
  wellTarget: number | null = null;
  well: { x: number; y: number; t: number; r: number } | null = null;
  shield = 0; shieldT = 0;
  /** Time Dilation (combat.ts tickDilation): level, cooldown, live time, afterimages. Per-entity time: the figure
   * always runs at 1; everything else (enemies, bosses, their projectiles, the Well's hold, gusts, weather,
   * particles) at worldScale. worldTime is the world's own clock. */
  readonly dilation = newDilation();
  worldTime = 0;
  get worldScale(): number { return this.dilation.scale; }
  get dilateLevel(): number { return this.dilation.level; }
  set dilateLevel(v: number) { this.dilation.level = v; }
  get echoes(): { x: number; y: number; t: number; id: number }[] { return this.dilation.echoes; }
  /** Nova: level (0 locked), cooldown, charge held so far (-1: not charging), the burning field it leaves (level 3). */
  /** Power-ups held for the rest of the level; the Swarm's strike timer; Phoenix's revive (frame loop dresses it). */
  readonly ups = new Set<PowerUp>();
  private swarmT = 0;
  /** Seconds the figure has stood still on the ground (PRESSURE). */
  stillT = 0;
  /** The light meter the powers spend (LIGHT in combat.ts). Refilled by motes and landed strikes, capped at lightMax. */
  light = LIGHT.start;
  readonly lightMax = LIGHT.max;
  addLight(n: number): void { this.light = Math.min(LIGHT.max, this.light + n); }
  /** Spends n of the light if there is that much: true when it was spent. */
  spendLight(n: number): boolean { if (this.light < n) return false; this.light -= n; return true; }
  onPhoenix?: (x: number, y: number) => void;
  readonly nova = { level: 0, cd: 0, t: -1 };
  /** Drop a Nova being gathered without bursting (focus lost: the release was not the player's). */
  cancelNova(): void { if (this.nova.t >= 0) { this.nova.t = -1; this.onNova?.('cancel', this.x, this.y); } }
  get novaLevel(): number { return this.nova.level; }
  set novaLevel(v: number) { this.nova.level = v; }
  get novaT(): number { return this.nova.t; }
  burn: { x: number; y: number; t: number; next: number } | null = null;
  onNova?: (kind: 'charge' | 'burst' | 'cancel', x: number, y: number) => void;
  /** Time Dilation events for the frame loop to dress. */
  onDilate?: (kind: 'start' | 'end') => void;
  /** Gravity Well events for the frame loop to dress: opened, detonated (x, y). */
  onWell?: (kind: 'cast' | 'boom', x: number, y: number) => void;
  /** Bolts of the last Arc cast (x0, y0, x1, y1), taken by the renderer. */
  arcBolts: [number, number, number, number][] | null = null;
  /** Hit-stop seconds left: the world holds still. Camera trauma 0..1 (shake is trauma squared). */
  hitStop = 0; trauma = 0;
  /** Impacts since the last drainImpacts(), pooled. */
  private readonly impacts: Impact[] = Array.from({ length: 8 }, () => ({ x: 0, y: 0, strength: 0, kind: 'hit' as const }));
  private nImpacts = 0;
  /** Kills since the last drainKills(): every one pays, however many fall in a tick (the impact pool above is FX only). */
  private readonly kills: { x: number; y: number }[] = []; private nKills = 0;
  drainKills(fn: (x: number, y: number) => void): void { for (let i = 0; i < this.nKills; i++) fn(this.kills[i].x, this.kills[i].y); this.nKills = 0; }
  /** Overcharge: every strike (swing, dash, Arc, Well, Nova, its burn, Swarm, Phoenix) hits twice as hard. */
  get dmgK(): number { return this.ups.has('overcharge') ? BOON.overcharge : 1; }
  /** Swing and dash strikes are numbered so a crawler is hit once per strike. */
  private strikeId = 0; private swingId = -1; private dashId = -1; private struck = true;
  /** Swing damage checks run so far (the boss need's range line counts a swing only if its check ran in the phase). */
  strikeChecks = 0;
  dashDir = 1;
  /** Flare Dash is unlocked (set from progression: the first boss's death). */
  dashUnlocked = false;
  /** Whether a Dash press would start one now, by the contact the dash itself reads (the touch ring). */
  get dashReady(): boolean { return canDash(this.combat, this.dashUnlocked, this.phys.contacts.grounded); }
  private shakeX = 0; private shakeY = 0; private shakeR = 0;
  /** Controller events since the last drainEvents(), for prompts. shortHop: jump released while still rising. attack: a swing started. */
  private pending = { jump: false, wallJump: false, wallSlide: false, shortHop: false, attack: false, dash: false, arc: false };
  drainEvents(): { jump: boolean; wallJump: boolean; wallSlide: boolean; shortHop: boolean; attack: boolean; dash: boolean; arc: boolean } {
    const out = { ...this.pending };
    this.pending = { jump: false, wallJump: false, wallSlide: false, shortHop: false, attack: false, dash: false, arc: false };
    return out;
  }
  /** Calls fn for each impact since the last call. */
  drainImpacts(fn: (i: Impact) => void): void { for (let i = 0; i < this.nImpacts; i++) fn(this.impacts[i]); this.nImpacts = 0; }
  /** True while the body is in the air from a jump input (not from walking or dashing off a lip). */
  jumpAir = false;
  get dashing(): boolean { return this.combat.dashT > 0; }

  /** Hit feedback shared by every hit: hit-stop (40-80 ms), camera trauma, the flash light; the frame loop adds the rest. */
  impact(x: number, y: number, strength: number, kind: Impact['kind']): void {
    this.hitStop = Math.max(this.hitStop, Math.min(0.08, Math.max(0.04, 0.035 + 0.03 * strength)));
    this.trauma = Math.min(1, this.trauma + 0.28 + 0.22 * strength);
    this.player.flashAt(x, y + 0.4, 45 * strength);
    if (this.nImpacts < this.impacts.length) Object.assign(this.impacts[this.nImpacts++], { x, y, strength, kind });
  }
  /** Melee and dash hits refill the light; powers' hits (Arc, Nova, Swarm, echoes, the burn) do not, so they cannot pay for themselves. */
  private readonly onMeleeHit = (h: CrawlerHit) => { this.addLight(LIGHT.strike); this.onEnemyHit(h); };
  private readonly onEnemyHit = (h: CrawlerHit) => {
    if (h.killed) { (this.kills[this.nKills] ??= { x: 0, y: 0 }).x = h.x; this.kills[this.nKills++].y = h.y; }
    this.impact(h.x, h.y, h.killed ? 1.5 : 1, h.killed ? 'kill' : 'hit');
  };
  /** Facing for attacks and dashes: the last direction of travel. */
  get facing(): number { return this.player.facing; }

  /** Where a death or a fall respawns: the last rest spot reached (or the start). */
  checkpoint: number;
  private readonly rests: number[];
  /** Called when a rest spot becomes the checkpoint, and before a respawn moves the body (the stream loads it first). */
  onCheckpoint?: (x: number) => void;
  /** Safe ground for a respawn at x (the level's safeStart). */
  safeAt?: (x: number) => number;
  /** The last rest spot crossed (its checkpoint may sit a little before it, on safe ground). */
  private restPassed = -Infinity;
  onTeleport?: (x: number) => void;
  constructor(private readonly ground: Ground, private readonly player: Player, private readonly camera: THREE.PerspectiveCamera, startX: number, startY?: number) {
    this.baseZ = camera.position.z;
    // One spawn position (review 26): the body, the game's position and its previous one, the camera and the pose all
    // start from it. (Only Rapier had the saved height; the rest started at the terrain, so the first tick fell into
    // the pit under a bridge, or the capsule sat inside a ledge's rock.)
    const y0 = startY ?? spawnY(ground.level, startX);
    this.phys = new Physics(startX, y0 - CHAR_FOOT);
    this.checkpoint = this.safeX = startX; this.safeY = y0; this.checkpointY = startY;
    // Rest spots, and the boss arena's own checkpoint just inside its entrance.
    this.rests = [...ground.level.restSpots(), ground.level.arena.x0 + 2].sort((a, b) => a - b);
    ground.lifts = this.lifts;
    for (let i = 0; i < LEVEL_CHUNKS; i++) {
      for (const l of ground.level.chunk(i).lifts) { const m = newMover(l), body = this.phys.addLift(l.cx, (m.on ? m.top : l.y1) - LIFT_THICK / 2, l.hx, LIFT_THICK / 2); body.setEnabled(m.on); this.lifts.push({ ...m, body }); }
      for (const k of ground.level.chunk(i).keys) this.keys.push({ k, lit: 0 });
    }
    poseAt(player, ground, startX, y0);
    this.x = this.prevX = startX;
    this.y = this.prevY = y0;
    this.camX = this.prevCamX = startX;
    this.camY = this.prevCamY = y0 - CHAR_FOOT + 1.7;
    this.camFeetY = y0 - CHAR_FOOT;
  }

  /** The level's moving solids (movers.ts): their tops now and last tick (rendering interpolates), and their bodies. */
  readonly lifts: (Mover & { body: ReturnType<Physics['addLift']> })[] = [];
  /** The caverns' crystals and the seconds each stays lit. */
  readonly keys: Key[] = [];
  onMover?: (ev: Exclude<MoverEvent, null> | 'key', x: number, y: number) => void;
  private lightKeys(xa: number, xb: number, y: number): void { for (const q of strikeKeys(this.keys, xa, xb, y)) this.onMover?.('key', q.k.x, q.k.y); }
  /** Gravity factor over the body now (the core's zones; 1 elsewhere). */
  gravityK = 1;
  /** The gust over the body now (storm peaks): strength 0..1, its warning, and the zone's start (NaN: none). */
  readonly gust = { k: 0, warn: false, zone: NaN };
  get simTime(): number { return this.tick * DT; }
  /** Playtest fast-forward: the frame-time cap scales with it (every tick still runs). */
  speed = 1;
  get grounded(): boolean { return this.move.grounded; }

  /** Advances simulation by real frame time. Returns the interpolation factor for rendering. */
  advance(frameDt: number, sample: (time: number) => RawInput): number {
    this.acc += Math.min(frameDt, MAX_FRAME * this.speed);
    while (this.acc >= DT) {
      this.acc -= DT;
      const raw = sample(this.simTime); // per tick, so scripted demos are independent of frame timing
      const ag = raw.again ?? {}; // a fresh key-down counts even if the level never dropped between samples
      this.step({ move: raw.move, jumpPressed: raw.jump && (!this.prevJump || !!ag.jump), jumpHeld: raw.jump, attack: raw.attack && (!this.prevAttack || !!ag.attack), dash: raw.dash && (!this.prevDash || !!ag.dash), arc: !!raw.arc && (!this.prevArc || !!ag.arc), well: !!raw.well && (!this.prevWell || !!ag.well), time: !!raw.time && (!this.prevTime || !!ag.time), nova: !!raw.nova });
      if (raw.again) raw.again = {}; // once per frame's sample, not per sub-step
      this.prevJump = raw.jump; this.prevAttack = raw.attack; this.prevDash = raw.dash; this.prevArc = !!raw.arc; this.prevWell = !!raw.well; this.prevTime = !!raw.time;
    }
    return this.acc / DT;
  }

  /** One fixed tick. Public so checks and demos can drive the simulation deterministically. */
  private prevArc = false; private prevWell = false; private prevTime = false;
  /** Presses made during hit-stop, applied on the first tick after it. */
  private readonly held = { jumpPressed: false, attack: false, dash: false, arc: false, well: false, time: false };
  step(input: Input & { dash?: boolean; arc?: boolean; well?: boolean; time?: boolean; nova?: boolean }): void {
    this.prevX = this.x; this.prevY = this.y; this.prevCamX = this.camX; this.prevCamY = this.camY;
    this.trauma = Math.max(0, this.trauma - 1.5 * DT);
    const h = this.held;
    if (this.hitStop > 0) { // hit-stop: everything holds this pose; the clock still runs so demos stay in sync
      h.jumpPressed ||= input.jumpPressed; h.attack ||= !!input.attack; h.dash ||= !!input.dash; h.arc ||= !!input.arc; h.well ||= !!input.well; h.time ||= !!input.time;
      this.hitStop = Math.max(0, this.hitStop - DT);
      this.player.freeze(); this.enemies?.freeze(); this.flyers?.freeze(); this.boss?.freeze();
      this.tick++;
      return;
    }
    if (h.jumpPressed || h.attack || h.dash || h.arc || h.well || h.time) {
      input = { ...input, jumpPressed: input.jumpPressed || h.jumpPressed, attack: input.attack || h.attack, dash: input.dash || h.dash, arc: input.arc || h.arc, well: input.well || h.well, time: input.time || h.time };
      h.jumpPressed = h.attack = h.dash = h.arc = h.well = h.time = false;
    }
    const rising = this.move.jumping && !input.jumpHeld && this.move.vy > 0;
    // Flare Dash: held direction, else facing. While it runs the controller is bypassed: a short gather, then a flat
    // streak at dash speed; on exit the body keeps running speed (follow-through).
    if (input.dash && tryDash(this.combat, this.dashUnlocked, this.phys.contacts.grounded)) {
      this.dashDir = input.move !== 0 ? Math.sign(input.move) : this.facing;
      this.dashId = ++this.strikeId; this.pending.dash = true;
      this.player.dash(this.dashDir, this.combat.dashLen);
    }
    const dashing = this.combat.dashT > 0;
    let ev: Events;
    if (dashing) {
      const c = this.combat; this.gravityK = this.ground.level.gravityAt(this.x); // the zone it is in now, not where the dash began
      dashMotion(this.move, this.dashDir, c.dashLen - c.dashT, DT, TUNING.maxSpeed, c.dashFall ? tuningFor(this.gravityK).gravity * tuningFor(this.gravityK).fallMul : 0, c.dashLen);
      this.move.grounded = this.phys.contacts.grounded; // a real ground test every tick, a dash's too (a ground dash leaves the ground over a pit)
      this.move.coyote = this.move.grounded ? TUNING.coyoteTime : Math.max(0, this.move.coyote - DT); // coyote runs out off a lip mid-dash too
      this.move.wallCoyote = Math.max(0, this.move.wallCoyote - DT); this.move.buffer = Math.max(0, this.move.buffer - DT); // a buffered jump expires too // and so does the wall's grace: no wall kick metres from the wall
      ev = NO_EVENTS;
    } else ev = stepController(this.move, this.novaT >= 0 ? { ...input, move: input.move * NOVA.slow } : input, this.phys.contacts, DT, tuningFor(this.gravityK = this.ground.level.gravityAt(this.x)));
    this.pending.jump ||= ev.jump;
    if (this.phys.contacts.grounded && this.combat.dashT <= 0) { this.combat.airDash = false; this.combat.airDashes = 0; } // standing again: the next airtime may dash once
    if (ev.jump || ev.wallJump) this.jumpAir = true; else if (this.move.grounded) this.jumpAir = false; // this airborne phase began with a jump
    this.pending.wallJump ||= ev.wallJump;
    this.pending.wallSlide ||= this.move.wallSliding;
    this.pending.shortHop ||= rising;
    tickCombat(this.combat, DT);
    const kx = this.knock; this.knock *= Math.exp(-9 * DT); if (Math.abs(this.knock) < 0.05) this.knock = 0;
    this.hurtT = Math.max(0, this.hurtT - DT);
    this.player.dimK = (0.35 + 0.65 * this.combat.hp / COMBAT.maxHealth) * (1 - 0.6 * (this.hurtT / 0.35));
    if (input.attack && !dashing && tryAttack(this.combat)) { this.pending.attack = true; this.player.punch(); this.swingId = ++this.strikeId; this.struck = false; }
    // The swing lands at the end of the coil, not on the press.
    if (!this.struck && COMBAT.attackTime - this.combat.attackT >= COMBAT.attackStrike) {
      this.struck = true; this.strikeChecks++;
      const f = this.facing, sx = this.x + f * 0.2, ex = this.x + f * COMBAT.attackRange;
      this.lightKeys(sx, ex, this.y);
      for (const dy of prismBeams(this.ups.has('prism'))) { // Prism: two more beams, above and below (one strike id: each foe once)
        const y = this.y + 0.2 + dy; // needs.ts SWING_Y: the same height above the feet
        const n = (this.enemies?.strike(sx, ex, y, COMBAT.attackDamage, f, this.swingId, this.onMeleeHit) ?? 0)
          + (this.flyers?.strike(sx, ex, y, COMBAT.attackDamage, f, this.swingId, this.onMeleeHit) ?? 0)
          + (this.boss?.strike(sx, ex, y, COMBAT.attackDamage, f, this.swingId, this.onMeleeHit) ?? 0);
        if (!n || dy) this.player.flashAt(this.x + f * 1.0, this.y + 0.5 + dy, 25); // a miss still lights the arc
      }
    }
    // Storm-peak gusts: in a zone, while it blows, the air carries an airborne body back (feet grip on the ground).
    const gz = this.ground.level.gustZone(this.x);
    if (gz === gz) { const g = gustAt(this.worldTime, gz); this.gust.k = g.k; this.gust.warn = g.warn; } else { this.gust.k = 0; this.gust.warn = false; }
    this.gust.zone = gz;
    const drift = this.move.grounded || dashing ? 0 : -GUST.drift * this.gust.k;
    // The moving solids step on the world clock; a body standing on one rides it.
    const lvl = this.ground.level, mdt = DT * this.worldScale;
    if (lvl.biome === 'city') lvl.tide = tideAt(this.worldTime);
    for (const q of this.keys) q.lit = Math.max(0, q.lit - mdt);
    for (const L of this.lifts) {
      const feet = this.y - CHAR_FOOT, over = Math.abs(this.x - L.l.cx), was = L.on;
      const on = L.on && this.move.grounded && over < L.l.hx + 0.15 && Math.abs(feet - L.top) < 0.12;
      const blocked = over < L.l.hx + CHAR_RADIUS + 0.05 && feet < L.l.y1 && feet + 2 * CHAR_FOOT > L.l.y1 - LIFT_THICK;
      const ev = stepMover(L, this.worldTime, mdt, on, blocked, L.l.kind === 'lume' ? this.keys.find((q) => q.k.group === L.l.group)?.lit ?? 0 : 0);
      if (L.on !== was) L.body.setEnabled(L.on);
      if (ev) this.onMover?.(ev, L.l.cx, L.l.y1);
      if (!L.on) continue;
      // Carried up, and held a hair clear of the slab: Rapier pins a body pressed against a kinematic one, so walking on
      // a platform that stood still or sank stopped dead. Going down, the snap to ground follows it.
      if (on) { this.y += Math.max(0, L.top - L.prevTop) + 0.002; this.phys.teleport(this.x, this.y); }
      else { // The same from below: a head pressed to its underside or its corner hung there for as long as the jump pushed.
        const low = L.prevTop - LIFT_THICK, hy = this.y + CHAR_FOOT - CHAR_RADIUS, nx = this.x - Math.max(L.l.cx - L.l.hx, Math.min(L.l.cx + L.l.hx, this.x)), ny = hy - low, d = Math.hypot(nx, ny);
        if (ny < 0 && d > 0.01 && d < CHAR_RADIUS + 0.03) { const k = 0.004 / d; this.x += nx * k; this.y += ny * k - Math.max(0, L.prevTop - L.top); this.phys.teleport(this.x, this.y); }
      }
      L.body.setNextKinematicTranslation({ x: L.l.cx, y: L.top - LIFT_THICK / 2 });
    }
    const r = moveBody(this.phys, this.x, this.y, this.move, kx + drift, DT);
    this.x = r.x; this.y = r.y;
    // Falling into a pit kills; reaching a rest spot on foot makes it the checkpoint.
    if (this.y - CHAR_FOOT < this.ground.killY(this.x)) { this.die(); this.tick++; return; }
    // The last footing, as a full position on the surface actually stood on (a bridge, a platform: not the pit bed
    // below it). A lift's deck is not kept: it moves on, over the lava.
    if (this.move.grounded && this.phys.contacts.grounded && this.footingSafe(this.x, this.y) && !this.lifts.some((L) => Math.abs(L.l.cx - this.x) < L.l.hx + 0.3 && Math.abs(this.y - CHAR_FOOT - L.top) < 0.3)) { this.safeX = this.x; this.safeY = this.y; }
    // Crossed, on the ground or not (a jump-dash spends a whole checkpoint window in the air): the checkpoint holds,
    // and where it puts the figure back is resolved to safe ground.
    for (const rx of this.rests) if (rx > this.restPassed && rx > this.checkpoint && this.x >= rx - 1.5) { this.restPassed = rx; this.checkpoint = this.safeAt?.(rx) ?? rx; this.checkpointY = undefined; this.onCheckpoint?.(this.checkpoint); }
    if (dashing && this.combat.dashLen - this.combat.dashT >= COMBAT.dashWindup) this.lightKeys(this.prevX, this.x, this.y);
    if (dashing && this.combat.dashLen - this.combat.dashT >= COMBAT.dashWindup)
      for (const dy of prismBeams(this.ups.has('prism'))) { // Prism splits the dash's streak too (one id: each foe once)
        const y = this.y + 0.2 + dy;
        this.enemies?.strike(this.prevX, this.x, y, COMBAT.dashDamage, this.dashDir, this.dashId, this.onMeleeHit, true);
        this.flyers?.strike(this.prevX, this.x, y, COMBAT.dashDamage, this.dashDir, this.dashId, this.onMeleeHit);
        this.boss?.strike(this.prevX, this.x, y, COMBAT.dashDamage, this.dashDir, this.dashId, this.onMeleeHit);
      }
    this.arcCd = Math.max(0, this.arcCd - DT);
    if (input.arc && this.arcLevel > 0 && this.arcCd === 0 && this.combat.hp > 0 && this.spendLight(LIGHT.cost.arc)) this.castArc();
    this.wellCd = Math.max(0, this.wellCd - DT); this.shieldT = Math.max(0, this.shieldT - DT);
    if (input.well && this.wellLevel > 0 && this.wellCd === 0 && !this.well && this.combat.hp > 0 && this.spendLight(LIGHT.cost.well)) {
      // A boss whose phase only the Well ends (wellTarget, set by the frame loop from game/needs.ts) and within the
      // cast's reach either way: the Well lands under it, whichever way the figure faces.
      this.well = { x: wellAt(this.x, this.facing, this.wellLevel, this.wellTarget), y: this.y + 0.4, t: 0, r: wellRadius(this.wellLevel) };
      this.wellCd = WELL.cooldown;
      this.onWell?.('cast', this.well.x, this.well.y);
    }
    this.stepDilation(input.time === true && this.light >= LIGHT.cost.dilation);
    this.stepNova(input.nova === true);
    if (this.light < LIGHT.floor && this.boss && this.combat.hp > 0 && this.boss.s.mode !== 'dormant' && this.boss.s.mode !== 'dead') this.light = Math.min(LIGHT.floor, this.light + LIGHT.trickle * DT); // a boss fight never leaves its gate unpayable
    if (this.ups.has('swarm') && (this.swarmT -= DT) <= 0 && this.light >= LIGHT.cost.swarm) this.swarmStrike();
    const wdt = DT * this.worldScale;
    if (this.burn) this.stepBurn(wdt);
    if (this.well) this.stepWell(wdt);
    // A lethal hit respawns at once: the tick ends there, so no later actor acts on (and onTick never runs at) the
    // respawn point with this tick's stale state.
    const lives = this.respawns;
    this.stillT = Math.abs(this.x - this.prevX) < 0.002 && this.move.grounded ? this.stillT + DT : 0;
    this.enemies?.step(wdt, this.x, this.y, this.combat.hp > 0, this.hurtFn, this.move.grounded, this.stillT > PRESSURE.still);
    if (this.respawns === lives) this.flyers?.step(wdt, this.x, this.y, this.combat.hp > 0, this.hurtFn);
    if (this.respawns === lives) this.boss?.step(wdt, this.x, this.y - CHAR_FOOT, this.combat.hp > 0, this.hurtFn);
    this.updateSeal();
    this.worldTime += wdt;
    if (this.respawns !== lives) { this.tick++; return; }
    if (this.tick % 6 === 0) { // the figure's head follows the nearest enemy within 6 m
      const T: ArcTarget[] = []; let best: ArcTarget | null = null, bd = 36;
      this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit); this.boss?.arcTargets(T, this.onEnemyHit);
      for (const t of T) { const d = (t.x - this.x) ** 2 + (t.y - this.y) ** 2; if (d < bd) { bd = d; best = t; } }
      this.player.look(best ? best.x : null, best?.y);
    }
    this.player.tick(DT, {
      x: this.x, y: this.y, vx: this.move.vx, vy: this.move.vy, grounded: this.move.grounded,
      wall: this.move.wall, wallSliding: this.move.wallSliding, jumped: ev.jump || ev.wallJump, landed: ev.land,
      maxSpeed: TUNING.maxSpeed,
    });
    this.stepCamera();
    this.tick++;
    this.onTick?.();
  }
  /** After every full simulation tick (pickups, relighting). */
  onTick?: () => void;

  /** Time Dilation: afterimages (third level) strike what they touch, each once (one strike id per afterimage). */
  private stepDilation(press: boolean): void {
    const ev = tickDilation(this.dilation, DT, press, this.combat.hp > 0, this.x, this.y, () => ++this.strikeId);
    if (ev === 'start') this.spendLight(LIGHT.cost.dilation);
    if (ev) this.onDilate?.(ev);
    if (!echoesStrike(this.dilation.level)) return;
    const r = DILATION.echoReach, f = this.facing;
    for (const e of this.dilation.echoes) {
      this.enemies?.strike(e.x - r, e.x + r, e.y + 0.2, DILATION.echoDamage * this.dmgK, f, e.id, this.onEnemyHit, true);
      this.flyers?.strike(e.x - r, e.x + r, e.y + 0.2, DILATION.echoDamage * this.dmgK, f, e.id, this.onEnemyHit);
      this.boss?.strike(e.x - r, e.x + r, e.y + 0.2, DILATION.echoDamage * this.dmgK, f, this.dilation.bossId ?? e.id, this.onEnemyHit); // as a swing would, once per bossEvery for all of them
    }
  }

  /** Nova: held, it gathers (movement slowed); let go at full charge, it bursts on everything in reach. */
  private stepNova(held: boolean): void {
    // The charge is paid for when it starts, so a release (whatever else spends light meanwhile) always bursts.
    const canStart = this.light >= LIGHT.cost.nova;
    const ev = tickNova(this.nova, held && (this.nova.t >= 0 || canStart), DT, this.combat.hp > 0);
    if (ev === 'charge') this.spendLight(LIGHT.cost.nova);
    if (ev === 'cancel') this.addLight(LIGHT.cost.nova); // let go early: the reserve comes back
    if (ev && ev !== 'burst') this.onNova?.(ev, this.x, this.y);
    if (ev !== 'burst') return;
    const T: ArcTarget[] = [];
    this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit); this.boss?.arcTargets(T, this.onEnemyHit);
    const id = ++this.strikeId;
    for (const i of novaReach(T, this.x, this.y)) T[i].hit(NOVA.damage * this.dmgK, Math.sign(T[i].x - this.x) || this.facing, id);
    if (this.boss && 'nova' in this.boss) this.boss.nova(this.x, this.y, NOVA.radius, NOVA.damage * this.dmgK, id, this.onEnemyHit); // the core's heart, wherever it hangs
    if (this.novaLevel >= 3) this.burn = { x: this.x, y: this.y, t: 0, next: 0 };
    this.hitStop = Math.max(this.hitStop, 0.08); this.trauma = 1;
    this.onNova?.('burst', this.x, this.y);
  }

  /** Swarm: the orbiting motes strike the nearest foe in reach (shown as a bolt). */
  /** Swarm's last strike (x0, y0, x1, y1), taken by the renderer. */
  swarmBolt: [number, number, number, number] | null = null;
  private swarmStrike(): void {
    const T: ArcTarget[] = [];
    this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit); this.boss?.arcTargets(T, this.onEnemyHit);
    let best = -1, bd = BOON.swarmReach;
    T.forEach((t, i) => { const d = Math.hypot(t.x - this.x, t.y - this.y); if (d < bd) { bd = d; best = i; } });
    if (best < 0) return;
    this.swarmT = BOON.swarmEvery;
    this.spendLight(LIGHT.cost.swarm);
    const t = T[best];
    t.hit(BOON.swarmDamage * this.dmgK, Math.sign(t.x - this.x) || this.facing, ++this.strikeId);
    this.swarmBolt = [this.x, this.y + 0.9, t.x, t.y]; this.player.flashAt(t.x, t.y, 20);
  }

  /** The burning field: ticks on whatever stands in it until it gutters out. */
  private stepBurn(wdt: number): void {
    const b = this.burn!;
    b.t += wdt;
    if (b.t >= NOVA.burnTime) { this.burn = null; return; }
    if (b.t < b.next) return;
    b.next += NOVA.burnTick;
    const id = ++this.strikeId, r = NOVA.burnR;
    this.enemies?.strike(b.x - r, b.x + r, b.y, NOVA.burnDamage * this.dmgK, this.facing, id, this.onEnemyHit, true);
    this.flyers?.strike(b.x - r, b.x + r, b.y, NOVA.burnDamage * this.dmgK, this.facing, id, this.onEnemyHit);
    this.bossArea(b.x, b.y, r, NOVA.burnDamage * this.dmgK, id);
  }

  /** An area strike (the burning field, the Well's detonation) reaches the boss too, by the boss's own hit rule: the
   * Heart by its distance from the centre, the others as a swing across the area would. */
  private bossArea(x: number, y: number, r: number, dmg: number, id: number, far = true): void {
    const b = this.boss; if (!b) return;
    if ('nova' in b) b.nova(x, y, r, dmg, id, this.onEnemyHit, far);
    else b.strike(x - r, x + r, y, dmg, this.facing, id, this.onEnemyHit);
  }

  /** Arc: chain lightning from the figure through the nearest live targets (crawlers, flyers, an open boss core). */
  private castArc(): void {
    const T: ArcTarget[] = [];
    this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit); this.boss?.arcTargets(T, this.onEnemyHit);
    const ox = this.x + this.facing * 0.3, oy = this.y + 0.35;
    let chain = arcChain(ox, oy, T, this.arcLevel);
    const w = this.well;
    if (w) { const held = new Set<number>(); T.forEach((t, i) => { if (Math.hypot(t.x - w.x, t.y - w.y) <= w.r) held.add(i); }); chain = arcThroughWell(chain, held); }
    this.arcCd = ARC.cooldown; this.pending.arc = true;
    if (!chain.length) { this.arcBolts = [[ox, oy, ox + this.facing * 2.2, oy - 0.6]]; return; } // a fizzle into the ground
    const id = ++this.strikeId;
    this.arcBolts = chain.map(([a, b]) => [a < 0 ? ox : T[a].x, a < 0 ? oy : T[a].y, T[b].x, T[b].y]);
    for (const [a, b] of chain) T[b].hit(ARC.damage * this.dmgK, Math.sign(T[b].x - (a < 0 ? ox : T[a].x)) || this.facing, id);
    this.hitStop = Math.max(this.hitStop, 0.05);
  }

  /** The live well drags enemies in and holds them; at the end of its hold it detonates on everything inside. */
  private readonly pullV = { vx: 0, vy: 0 };
  private stepWell(wdt: number): void {
    const w = this.well!;
    w.t += wdt; // the hold runs on world time: held foes (slowed) still reach their orbit before it detonates
    // Inside the radius: drawn onto a slow orbit round the core (held apart, so Arc visibly leaps between them).
    const grab = (x: number, y: number, hold: (vx: number, vy: number) => void) => {
      if (!wellPull(x, y, w.x, w.y, w.r, this.pullV)) return;
      const a = Math.atan2(y - w.y, x - w.x) + 0.5, tx = w.x + Math.cos(a) * 1.4, ty = w.y + Math.sin(a) * 0.9;
      const vx = (tx - x) * 5, vy = (ty - y) * 5, k = Math.min(1, WELL.pull / (Math.hypot(vx, vy) + 1e-6));
      hold(vx * k, vy * k);
    };
    if (w.t < WELL.hold) { this.enemies?.held(grab); this.flyers?.held(grab); if (this.boss && 'well' in this.boss) this.boss.well(w.x, w.r); return; }
    const id = ++this.strikeId;
    // The blast takes the pull's own circle: everything the Well holds (aloft or not) is in it.
    const T: ArcTarget[] = [], dmg = WELL.damage * this.dmgK;
    this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit);
    if (this.boss && !('nova' in this.boss)) this.boss.arcTargets(T, this.onEnemyHit);
    for (const t of T) if (Math.hypot(t.x - w.x, t.y - w.y) <= w.r) t.hit(dmg, Math.sign(t.x - w.x) || this.facing, id);
    // The Heart by its own rule; any other boss only when its heart is inside the circle (a swing across x±r reached past it).
    if (this.boss && ('nova' in this.boss || Math.abs(this.boss.s.x - w.x) <= w.r)) this.bossArea(w.x, w.y, w.r, dmg, id, false);
    if (this.wellLevel >= 3) { this.shield = WELL.shield; this.shieldT = WELL.shieldTime; }
    this.hitStop = Math.max(this.hitStop, 0.07); this.trauma = Math.min(1, this.trauma + 0.6);
    this.onWell?.('boom', w.x, w.y);
    this.well = null;
  }

  /** A hit on the player: knock away from the source, brief invulnerability, dim the light; respawn at zero health. */
  private readonly hurtFn = (amount: number, fromX: number) => this.damagePlayer(amount, fromX);
  damagePlayer(amount: number, fromX: number): void {
    if (this.combat.invuln <= 0 && this.combat.hp > 0 && shieldTurns(this)) { this.combat.invuln = 0.5; this.impact(this.x, this.y + 0.3, 0.5, 'hit'); return; } // a shard of the shield takes it
    if (takeDamage(this.combat, amount) === 0) return;
    this.impact(this.x, this.y + 0.3, 0.8, 'hurt');
    this.knock = (this.x >= fromX ? 1 : -1) * COMBAT.hurtKnock;
    this.move.vy = 4;
    this.hurtT = 0.35; this.player.hurt(fromX);
    this.onHurt?.();
    if (this.combat.hp <= 0) {
      logEvent('death', { x: +this.x.toFixed(1), y: +this.y.toFixed(1), hp: 0, boss: this.boss?.s.mode, by: 'hit' }); // a lethal hit is a death too
      if (!this.phoenixRevive()) this.respawn();
    }
  }

  /** Every Phoenix revive (a lethal hit, a fall, a hazard) goes through here. On the spot when there is safe ground under
   * the body; else on the last verified safe footing; never over a hazard. Neither safe: false, and Phoenix is kept. */
  private phoenixRevive(): boolean {
    const here = this.groundUnder(this.x, this.y), back = !here && this.footingSafe(this.safeX, this.safeY);
    if ((!here && !back) || !phoenixSaves(this.ups)) return false;
    if (back) this.respawn(this.safeX, this.safeY);
    this.move.vx = 0; this.move.vy = 0; this.knock = 0; this.hurtT = 0; // the lethal hit's shove is spent: it ends where it rose, straight down at most
    this.combat.hp = COMBAT.maxHealth; this.combat.invuln = COMBAT.invulnTime; // burning, at full light
    const T: ArcTarget[] = [], id = ++this.strikeId;
    this.enemies?.arcTargets(T, this.onEnemyHit); this.flyers?.arcTargets(T, this.onEnemyHit); this.boss?.arcTargets(T, this.onEnemyHit);
    for (const i of novaReach(T, this.x, this.y, BOON.phoenixR)) T[i].hit(BOON.phoenixDamage * this.dmgK, Math.sign(T[i].x - this.x) || 1, id);
    this.hitStop = 0.08; this.trauma = 1;
    this.onPhoenix?.(this.x, this.y);
    return true;
  }

  /** Safe ground somewhere under the body: no lethal pit here, or a box or a lift deck below the feet over it. */
  groundUnder(x: number, y: number): boolean {
    const p = this.ground.level.pitAt(x), feet = y - CHAR_FOOT;
    if (!p || p.shallow) return feet > this.ground.level.killY(x);
    return this.ground.level.boxBelow(x, feet) || this.lifts.some((L) => L.on && ((L.l.kind ?? 'lift') === 'lift' || L.l.kind === 'raft') && Math.abs(L.l.cx - x) < L.l.hx && L.top <= feet + 0.3); // never on what gives way
  }

  /** A fall into a pit: same as dying in a fight, except that Phoenix sets the figure back on the last ground it stood on. */
  die(): void {
    logEvent('death', { x: +this.x.toFixed(1), y: +this.y.toFixed(1), hp: this.combat.hp, boss: this.boss?.s.mode });
    this.impact(this.x, this.y, 0.6, 'hurt'); this.onHurt?.();
    if (!this.phoenixRevive()) this.respawn();
  }
  /** Last x the figure stood on solid ground (Phoenix's revive point after a pit). */
  safeX = 0; safeY = 0;
  /** Footing a revive may use: not over a lethal pit's span unless a box (a bridge, a ledge) is underfoot there. */
  footingSafe(x: number, y: number): boolean {
    const p = this.ground.level.pitAt(x);
    return !p || !!p.shallow || this.ground.level.boxUnder(x, y - CHAR_FOOT); // a wading pool is ground; over a lethal pit only a box is
  }

  /** Back to the checkpoint (or x) with full health and a short invulnerability window. Everything transient (a coiled
   * swing, a Nova charge, wall contact, buffered presses, hit-stop) ends here: nothing crosses the death. */
  /** Respawns so far (a tick that caused one ends early). */
  respawns = 0;
  /** Standing at a shrine makes it the checkpoint (its rest spot, a little past it, counts as crossed). */
  reachShrine(x: number): void {
    if (x <= this.checkpoint) return;
    for (const rx of this.rests) if (rx > this.restPassed && Math.abs(rx - x) < 4) this.restPassed = rx;
    this.checkpoint = this.safeAt?.(x) ?? x; this.checkpointY = undefined; this.onCheckpoint?.(this.checkpoint);
  }

  /** On quit: the nearest safe ground already passed, if it is past the checkpoint (never an earlier section). */
  /** The surface the checkpoint stands on, when not the ground at its x (a quit on a bridge). */
  checkpointY?: number;
  /** Where a quit resumes: the footing the figure last stood on, as a full position on that surface (a bridge deck, a
   * platform, a pool floor; for a lift, the bank it was boarded from), which the game already tracks every grounded
   * tick. Not re-derived from the terrain height at x (that is the pit bed under a bridge). Else the checkpoint. */
  quitPoint(): { x: number; y?: number } {
    const lv = this.ground.level;
    if (standable(lv, this.safeX, this.safeY)) return { x: this.safeX, y: Math.abs(this.safeY - CHAR_FOOT - lv.height(this.safeX)) < 0.05 ? undefined : this.safeY };
    // Outside the resume range (the end wall), or a footing no longer standable: the nearest spawn (the ground or the
    // block on it) that is.
    const x = Math.min(RESUME_MAX, Math.max(RESUME_MIN, this.safeX));
    for (let d = 0; d <= 12; d += 0.25) for (const t of [x - d, x + d]) { const y = spawnY(lv, t); if (standable(lv, t, y)) return Math.abs(y - CHAR_FOOT - lv.height(t)) < 0.05 ? { x: t } : { x: t, y }; }
    return { x: this.checkpoint, y: this.checkpointY };
  }


  respawn(at = this.checkpoint, onY: number | undefined = at === this.checkpoint ? this.checkpointY : undefined): void {
    this.respawns++;
    this.light = LIGHT.start;
    const x = at, y = onY ?? spawnY(this.ground.level, x);
    this.onTeleport?.(x);
    poseAt(this.player, this.ground, x, y);
    this.phys.teleport(x, y);
    this.x = this.prevX = x; this.y = this.prevY = y; this.safeX = x; this.safeY = y; this.jumpAir = false;
    this.camX = this.prevCamX = x; this.camY = this.prevCamY = y - CHAR_FOOT + 1.7;
    this.move.vx = 0; this.move.vy = 0; this.knock = 0;
    resetCombat(this.combat);
    this.combat.invuln = COMBAT.invulnTime;
    Object.assign(this.move, newMoveState());
    this.struck = true; this.hitStop = 0; this.hurtT = 0;
    const h = this.held; h.jumpPressed = h.attack = h.dash = h.arc = h.well = h.time = false;
    if (this.nova.t >= 0) { this.nova.t = -1; this.onNova?.('cancel', x, y); }
    // Nothing of the death's moment follows to the checkpoint: no live Well, burning field, shield, Dilation or its
    // afterimages, and no wall or ground contact from where the body fell (a jump there took the wall-kick branch).
    this.well = null; this.burn = null; this.shield = 0; this.shieldT = 0; this.arcBolts = null;
    if (this.dilation.t >= 0) { const { level, cd } = this.dilation; Object.assign(this.dilation, newDilation(), { level, cd }); this.onDilate?.('end'); }
    this.dilation.echoes.length = 0;
    this.phys.contacts = { grounded: true, wall: 0 };
    this.onRespawn?.();
  }
  /** A menu opened (pause, shrine, a hidden tab): a gathering Nova is let go without bursting and presses buffered
   * during hit-stop are dropped, so nothing fires on Resume that was not pressed after it. */
  interrupt(): void {
    const h = this.held; h.jumpPressed = h.attack = h.dash = h.arc = h.well = h.time = false;
    this.move.buffer = 0; // the controller's own jump buffer too
    if (this.nova.t >= 0) { this.nova.t = -1; this.onNova?.('cancel', this.x, this.y); }
  }
  /** After a respawn (the boss goes back to sleep). */
  onRespawn?: () => void;
  /** Review 23: the arena entrance (main.ts sets it). Once the boss wakes, a wall stands here until it dies or the
   *  player falls, so the fight cannot be fought, or fled, from outside. onSeal shows and hides its light. */
  sealX?: number;
  sealX1?: number; // the far wall, which burns too while sealed
  onSeal?: (on: boolean) => void;
  private seal?: ReturnType<Physics['addBox']>;
  get sealed(): boolean { return !!this.seal; }
  private updateSeal(): void {
    const mode = (this.boss?.s as { mode?: string } | undefined)?.mode;
    const want = this.sealX !== undefined && !!mode && mode !== 'dormant' && mode !== 'dead' && this.combat.hp > 0;
    if (want !== !!this.seal) this.toggleSeal(want);
    // The walls burn (after the toggle, so the boss's death tick never burns): hugging either is no refuge from attacks
    // that do not reach it. The band starts where the body's edge (0.2 m) meets the light column's (0.8 m from its centre).
    if (this.seal && this.combat.invuln <= 0 && this.combat.hp > 0) {
      if (this.x < this.sealX! + 1.0) this.damagePlayer(1, this.sealX!);
      else if (this.sealX1 !== undefined && this.x > this.sealX1 - 1.0) this.damagePlayer(1, this.sealX1);
    }
  }
  private toggleSeal(want: boolean): void {
    // Down into the ground and well above any jump; thick enough that no dash crosses it in one tick. (A bottom edge
    // raised just above the ground caught the figure under its corner when knocked into it and pressed it through.)
    if (want) this.seal = this.phys.addBox(this.sealX!, this.ground.height(this.sealX!) + 9, 0.5, 11);
    else { this.phys.remove(this.seal!); this.seal = undefined; }
    this.onSeal?.(want);
  }

  // Spring follow with look-ahead: the target leads the player along its velocity; the spring overshoots slightly.
  private stepCamera(): void {
    const k = 22, c = 2 * Math.sqrt(k) * 0.85;
    const tx = this.x + THREE.MathUtils.clamp(this.move.vx * 0.35, -4, 4);
    // Frame the higher of the terrain ahead and the feet, but only update the feet while on a surface.
    if (this.move.grounded || this.move.wallSliding) this.camFeetY = this.y - CHAR_FOOT;
    let ty = Math.max(this.ground.height(tx), this.camFeetY) + 1.7;
    // A boss in the air (the Tempest soaring) lifts the frame so its body stays in shot over the figure.
    const top = this.boss && 'frameTop' in this.boss ? this.boss.frameTop : NaN;
    // Never so far that the feet (and the floor's warnings and cues there) leave the bottom of the screen: the lift
    // stops a metre inside the frame's lower edge, whatever the screen's shape (a landscape phone sees little height).
    // When the screen is too short to hold both (a landscape phone), the camera draws back until it does (up to 1.8x).
    const m0 = Math.min(0.9, this.viewHalfH * 0.3), low = Math.min(this.camFeetY, this.boss?.floor ?? Infinity);
    const wantK = top === top ? THREE.MathUtils.clamp((top + 0.5 - low) / (2 * (this.viewHalfH - m0)), 1, 1.8) : 1;
    this.zoomK += (wantK - this.zoomK) * Math.min(1, 4 * DT);
    const halfH = this.viewHalfH * this.zoomK;
    if (top === top) ty = Math.max(ty, Math.min(ty + 3.4 * this.zoomK, this.camFeetY + (top - this.camFeetY) * 0.5, this.camFeetY + halfH - 1.0));
    this.camVX += (k * (tx - this.camX) - c * this.camVX) * DT;
    this.camVY += (k * (ty - this.camY) - c * this.camVY) * DT;
    this.camX += this.camVX * DT;
    this.camY += this.camVY * DT;
    // A hard limit, every frame (slides, jumps, a turned phone): the feet, and in a boss fight the arena floor where
    // its warnings and cues are drawn, stay inside the frame's lower edge, whatever the spring or the framing wants.
    const m = m0, inArena = !!this.boss && this.x > this.ground.level.arena.x0 - 4, floor = inArena ? Math.min(this.boss!.floor, this.y - CHAR_FOOT) : this.y - CHAR_FOOT;
    const lim = floor + halfH - m;
    if (this.camY > lim) { this.camY = lim; this.camVY = Math.min(0, this.camVY); }
  }

  /** Writes the interpolated player and camera state. Call once per display frame. */
  render(alpha: number): void {
    const x = this.prevX + (this.x - this.prevX) * alpha;
    const y = this.prevY + (this.y - this.prevY) * alpha;
    const cx = this.prevCamX + (this.camX - this.prevCamX) * alpha;
    const cy = this.prevCamY + (this.camY - this.prevCamY) * alpha;
    this.player.render(alpha);
    // Shake: trauma squared drives smooth, deterministic noise (sums of sines of sim time) in position and roll.
    const tt = this.simTime, sh = this.trauma * this.trauma;
    this.shakeX = sh * 0.22 * (Math.sin(tt * 47.3) * 0.6 + Math.sin(tt * 83.1 + 1.7) * 0.4);
    this.shakeY = sh * 0.18 * (Math.sin(tt * 53.9 + 0.6) * 0.6 + Math.sin(tt * 91.7 + 2.9) * 0.4);
    this.shakeR = sh * 0.012 * Math.sin(tt * 39.1 + 4.1);
    this.camera.position.set(cx + this.shakeX, cy + this.shakeY, this.baseZ * this.zoomK);
    this.camera.lookAt(cx + this.shakeX * 0.6, cy + 0.2 + this.shakeY * 0.6, 0);
    this.camera.rotateZ(this.shakeR);
    this.enemies?.render(alpha);
    this.flyers?.render(alpha);
    this.boss?.render(alpha);
  }

  get info(): string {
    const m = this.move;
    const state = m.wallSliding ? 'wall slide' : m.grounded ? 'ground' : 'air';
    return `state ${state}  vx ${m.vx.toFixed(2)}  vy ${m.vy.toFixed(2)}  x ${this.x.toFixed(2)}  y ${this.y.toFixed(2)}  t ${this.simTime.toFixed(2)}`;
  }
}
