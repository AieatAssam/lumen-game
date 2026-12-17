// The prompt rules: the context the game reports each frame, the triggers in priority order, the first one on
// screen. Pure (no DOM): the HUD (prompts.ts) draws what firstActive picks, and check-teach.ts runs the same pick.
import { actionKeys } from './keys.ts';
import type { Device } from '../game/input.ts';
import { LIGHT } from '../game/combat.ts';
import { LEVEL } from '../world/levelgen.ts';
import type { Tech } from '../world/route.ts';
import { LevelData } from '../world/levelgen.ts';

export interface PromptCtx {
  x: number; vx: number; grounded: boolean; y: number; device: Device;
  /** Events seen so far in this run, latched by the game loop: 'move' 'jump' 'shortHop' 'wallSlide' 'wallJump' 'ledge' 'mote' 'shrine' 'upgrade'. */
  seen: Set<string>;
  /** The biome's boss is down and its exit is open (not in the core, whose ending follows). */
  exitOpen?: boolean;
  ledgeTop: number;
  /** A level mote is within reach of the prompt range. */
  nearMote: boolean;
  /** A shrine is close enough to be worth a prompt. */
  nearShrine: boolean;
  /** Some upgrade can be bought with the motes held. */
  affordable: boolean;
  /** Arc is unlocked (the Undertow is dead). */
  arcUnlocked?: boolean;
  /** Gravity Well is unlocked (the Geode is dead). */
  wellUnlocked?: boolean;
  dilationUnlocked?: boolean;
  /** A power-up just picked up (first time: its prompt). */
  boon?: string | null;
  /** Nova is unlocked (the core's midpoint). */
  novaUnlocked?: boolean;
  /** Flare Dash is unlocked (the ash forest's boss is dead). */
  dashUnlocked: boolean;
  /** A storm-peak gust zone is near and its gust is coming or blowing. */
  gustNear?: boolean;
  /** The core: a gravity zone ahead, light or heavy (motes rise in a light one, cinders fall in a heavy one). */
  gravNear?: 'light' | 'heavy' | null;
  /** The area's own mechanic just ahead (mechNear). */
  mech?: Mech | null;
  /** The nearest crossing ahead on the level's route (world/route.ts) whose technique the player has not yet made
   * such a crossing with: taught on approach. */
  ahead?: Tech | null;
  /** The same, when that crossing starts within NEAR_CROSS m: its lesson outranks a power-up's line. */
  aheadNear?: Tech | null;
  /** Metres to the nearest live foe ahead, if close. */
  threat?: number;
  /** A boss phase's required action, worded with its keys (game/needs.ts): outranks every other line. */
  need?: string | null;
  /** A boss opening is up: a line giving way goes at once (the Strike/Arc line is never covered by a fade). */
  snap?: boolean;
}
export type Mech = 'bough' | 'raft' | 'lume' | 'draught';
/** The signature mechanic within 9 m ahead: its first meeting is taught. */
export function mechNear(level: LevelData, x: number): Mech | null {
  const c = level.chunk(LevelData.indexAt(x + 4)), near = (a: number, b: number) => b > x && a - x < 9;
  if (level.biome === 'peaks') return c.gravity.some(([a, b]) => near(a, b)) ? 'draught' : null;
  if (c.keys.some((k) => near(k.x, k.x + 4))) return 'lume';
  const l = c.lifts.find((m) => (m.kind === 'bough' || m.kind === 'raft') && near(m.cx - m.hx, m.cx + m.hx));
  return (l?.kind as Mech | undefined) ?? null;
}
const MECH: Record<Mech, (d: Device) => string> = {
  bough: () => 'Charred boughs crumble underfoot: keep moving, they grow back',
  raft: () => 'The tide lifts the rafts, and bares the sunken causeway when it falls',
  lume: (d) => d === 'touch' ? 'Strike the crystal: its light holds the platforms for a few breaths' : `${actionKeys('attack', d)}   strike the crystal: its light holds the platforms for a few breaths`,
  draught: () => 'Where the snow rises, the wind carries a jump: hold it, and soar',
};

export interface PromptTrigger {
  id: string;
  when: (c: PromptCtx) => boolean;
  done: string; // the seen-event that retires this prompt
  text: (d: Device, c: PromptCtx) => string;
}

const nearWall = (c: PromptCtx) => Math.abs(c.x - LEVEL.wallX) < 9;
const nearLedge = (c: PromptCtx) => c.x > LEVEL.ledgeX0 - 10 && c.x < LEVEL.ledgeX1 + 2;

/** Metres before a crossing inside which its lesson outranks a power-up's announcement. */
export const NEAR_CROSS = 8;

export const CROSS: Record<Tech, (d: Device) => string> = {
  walk: () => '',
  jump: (d) => d === 'touch' ? 'Press Jump to jump' : `${actionKeys('jump', d)}   jump`,
  hold: (d) => `Hold ${actionKeys('jump', d)} for a higher jump`,
  walljump: (d) => `Jump at the wall, then ${actionKeys('jump', d)} again on it to kick higher`,
  lift: () => 'The basalt rafts rise and sink: ride them over the molten channel',
  jumpdash: (d) => `Too far to jump:   ${actionKeys('jump', d)}   then   ${actionKeys('dash', d)}   in the air to cross`,
};

/** A held jump into an updraught is taught by the updraught's own line. */
const drawn = (c: PromptCtx, t: Tech) => t === 'hold' && c.mech === 'draught' && !c.seen.has('mech-draught');

export const PROMPTS: PromptTrigger[] = [
  { id: 'need', when: (c) => !!c.need, done: 'need-never', text: (_d, c) => c.need! },
  // A foe within 7 m before Strike was ever used: Strike, over every lesson and announcement (review 13).
  { id: 'strikeNow', when: (c) => (c.threat ?? Infinity) < 7 && !c.seen.has('attack'), done: 'attack', text: (d) => d === 'touch' ? 'Tap Strike to strike outward with light' : `${actionKeys('attack', d)}   strike outward with light` },
  // A crossing within reach whose technique is not yet learned: its lesson first (a power-up's line waits for it).
  { id: 'crossNow', when: (c) => !!c.aheadNear && !drawn(c, c.aheadNear) && (c.aheadNear !== 'jumpdash' || c.dashUnlocked), done: 'cross-never', text: (d, c) => CROSS[c.aheadNear!](d) },
  // A power-up's line comes first: it is shown for its first 7 s only, whatever lesson is under way.
  { id: 'overcharge', when: (c) => c.boon === 'overcharge', done: 'up-overcharge', text: () => 'Overcharge: your light burns twice as far and strikes twice as hard, to the end of the land' },
  { id: 'swarm', when: (c) => c.boon === 'swarm', done: 'up-swarm', text: () => 'Swarm: motes circle you and strike whatever comes near' },
  { id: 'prism', when: (c) => c.boon === 'prism', done: 'up-prism', text: () => 'Prism: every strike and dash splits into three, high, level and low' },
  { id: 'magnet', when: (c) => c.boon === 'magnet', done: 'up-magnet', text: () => 'Magnet: motes fly to you from afar' },
  { id: 'phoenix', when: (c) => c.boon === 'phoenix', done: 'up-phoenix', text: () => 'Phoenix: fall once, and you rise again where you stand' },
  // A power won is announced first (read once, 6 s): it never waits behind a lesson, nor is lost to the exit.
  { id: 'dash', when: (c) => c.dashUnlocked, done: 'dash', text: (d) => `Flare Dash is yours:   ${actionKeys('dash', d)}   streak through anything, untouchable` },
  { id: 'arc', when: (c) => !!c.arcUnlocked, done: 'arc', text: (d) => `Arc is yours:   ${actionKeys('arc', d)}   lightning leaps from foe to foe, ${LIGHT.cost.arc} light` },
  { id: 'dilation', when: (c) => !!c.dilationUnlocked, done: 'dilation', text: (d) => `Time Dilation is yours:   ${actionKeys('time', d)}   the storm slows; you do not; ${LIGHT.cost.dilation} light` },
  { id: 'well', when: (c) => !!c.wellUnlocked, done: 'well', text: (d) => `Gravity Well is yours:   ${actionKeys('well', d)}   pull them in, then Arc them all; ${LIGHT.cost.well} light` },
  { id: 'nova', when: (c) => !!c.novaUnlocked, done: 'nova', text: (d) => `Nova is yours:   hold ${actionKeys('nova', d)}   to gather the core's light, let go to burst; ${LIGHT.cost.nova} light` },
  { id: 'move', when: () => true, done: 'move', text: (d) => d === 'touch' ? 'Drag your left thumb to move' : d === 'gamepad' ? 'Left stick or D-pad   move' : `${actionKeys('left', d)}  ${actionKeys('right', d)}   move` },
  { id: 'jump', when: (c) => c.seen.has('move'), done: 'jump', text: (d) => d === 'touch' ? 'Press Jump to jump' : `${actionKeys('jump', d)}   jump` },
  // One rule for what comes next: a foe within a few metres first (Strike, before the fight), then the nearest crossing
  // ahead whose technique has not yet been used to make such a crossing (the route's own classification of it).
  { id: 'cross', when: (c) => !!c.ahead && !drawn(c, c.ahead) && (c.ahead !== 'jumpdash' || c.dashUnlocked), done: 'cross-never', text: (d, c) => CROSS[c.ahead!](d) },
  // The area's own mechanic, for as long as it is first in reach (main.ts retires it once passed).
  ...(Object.keys(MECH) as Mech[]).map((m): PromptTrigger => ({ id: `mech-${m}`, when: (c) => c.mech === m, done: `mech-${m}`, text: (d) => MECH[m](d) })),
  { id: 'slide', when: (c) => nearWall(c) && !c.seen.has('wallSlide'), done: 'wallSlide', text: () => 'Fall against the wall to slide down it' },
  { id: 'walljump', when: (c) => nearWall(c) && c.seen.has('wallSlide') && !c.seen.has('wallJump'), done: 'wallJump', text: (d) => `${actionKeys('jump', d)} on the wall to kick off it, no direction needed` },
  { id: 'ledge', when: (c) => nearLedge(c) && c.seen.has('wallJump') && !c.seen.has('ledge'), done: 'ledge', text: () => 'Jump up onto the ledge' },
  { id: 'attack', when: (c) => c.seen.has('jump'), done: 'attack', text: (d) => d === 'touch' ? 'Tap Strike to strike outward with light' : `${actionKeys('attack', d)}   strike outward with light` },
  { id: 'gust', when: (c) => !!c.gustNear, done: 'gust', text: (d) => `The gale gusts off the peaks: jump in the lull, or ${actionKeys('dash', d)} straight through` },
  { id: 'light', when: (c) => c.gravNear === 'light', done: 'light', text: () => 'Where the motes rise the core pulls lightly: jump, and you will soar' },
  { id: 'heavy', when: (c) => c.gravNear === 'heavy', done: 'heavy', text: () => 'Where the cinders fall the core pulls hard: short hops only' },
  // With the boss down, the exit clue outranks the shrine lessons (they come back in the next biome).
  { id: 'mote', when: (c) => c.nearMote && !c.seen.has('mote') && !c.exitOpen, done: 'mote', text: () => 'Gather the light: walk into the motes' },
  { id: 'shrine', when: (c) => c.nearShrine && c.seen.has('mote') && !c.seen.has('shrine') && !c.exitOpen, done: 'shrine', text: (d) => d === 'touch' ? 'Walk up to the shrine, then tap Kindle' /* the button shows only within reach */ : `${actionKeys('interact', d)}   kindle the shrine` },
  { id: 'upgrade', when: (c) => c.affordable && c.seen.has('shrine') && !c.seen.has('upgrade') && !c.exitOpen, done: 'upgrade', text: () => 'Motes can buy light: spend them at a shrine' },
  { id: 'exit', when: (c) => !!c.exitOpen, done: 'exit', text: () => 'The way on is open: keep going east  →' },
];


/** First prompt whose trigger is relevant and not yet done. */
export function firstActive(c: PromptCtx): PromptTrigger | undefined {
  return PROMPTS.find((p) => !c.seen.has(p.done) && p.when(c));
}
