import { logEvent } from '../playtest';
import { FireText, FireLabel, styleForLuminance, safeInsets, safeX } from './fireText';
import { actionKeys } from './menu';
import type { Device } from '../game/input';
import { LEVEL } from '../world/terrain';
import type { Tech } from '../world/route';

// Contextual prompts: one line at a time, shown when first relevant, faded once the player does the thing.
// To teach a new power, add a trigger here: `when` says when it is relevant, `done` latches it off, `text` is the line.

export const OPENING = 'Carry the light forward. Relight the dead world.';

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
  /** The nearest crossing ahead on the level's route (world/route.ts) whose technique the player has not yet made
   * such a crossing with: taught on approach. */
  ahead?: Tech | null;
  /** Metres to the nearest live foe ahead, if close. */
  threat?: number;
  /** A boss phase's required action, worded with its keys (game/needs.ts): outranks every other line. */
  need?: string | null;
}
export interface PromptTrigger {
  id: string;
  when: (c: PromptCtx) => boolean;
  done: string; // the seen-event that retires this prompt
  text: (d: Device, c: PromptCtx) => string;
}

const nearWall = (c: PromptCtx) => Math.abs(c.x - LEVEL.wallX) < 9;
const nearLedge = (c: PromptCtx) => c.x > LEVEL.ledgeX0 - 10 && c.x < LEVEL.ledgeX1 + 2;

/** The smallest prompt text, in CSS px: below it a line wraps instead of shrinking. */
export const MIN_PX = 13;
/** A label no wider than w: a long line shrinks a little, then wraps at its gaps (the key groups first, then words),
 * never below MIN_PX and never off the screen. */
export function fitLabel(text: string, px: number, style: ConstructorParameters<typeof FireLabel>[2], w: number): FireLabel {
  const room = w * 0.94;
  const l = new FireLabel(text, px, style);
  if (l.width <= room) return l;
  const k = room / l.width; l.dispose();
  const p = Math.max(MIN_PX, Math.floor(px * k));
  const one = new FireLabel(text, p, style); if (one.width <= room || p > MIN_PX) return one; one.dispose();
  // Wrap: greedily, measuring each candidate line.
  const words = text.split(/(?<=\S)(?=\s{3})|\s(?!\s)/).map((x) => x.trim()).filter(Boolean), out: string[] = [];
  for (const wd of words) {
    const cur = out.length ? `${out[out.length - 1]}  ${wd}` : wd, t = new FireLabel(cur, p, style), fits = t.width <= room; t.dispose();
    if (out.length && fits) out[out.length - 1] = cur; else out.push(wd);
  }
  return new FireLabel(out.join('\n'), p, style);
}

/** The line for each way of crossing (the route's techniques). */
export const CROSS: Record<Tech, (d: Device) => string> = {
  walk: () => '',
  jump: (d) => d === 'touch' ? 'Tap Jump to jump' : `${actionKeys('jump', d)}   jump`,
  hold: (d) => `Hold ${actionKeys('jump', d)} for a higher jump`,
  walljump: (d) => `Jump at the wall, then ${actionKeys('jump', d)} again on it to kick higher`,
  lift: () => 'The basalt rafts rise and sink: ride them over the molten channel',
  jumpdash: (d) => `Too far to jump:   ${actionKeys('jump', d)}   then   ${actionKeys('dash', d)}   in the air to cross`,
};

export const PROMPTS: PromptTrigger[] = [
  { id: 'need', when: (c) => !!c.need, done: 'need-never', text: (_d, c) => c.need! },
  // A power-up's line comes first: it is shown for its first 7 s only, whatever lesson is under way.
  { id: 'overcharge', when: (c) => c.boon === 'overcharge', done: 'up-overcharge', text: () => 'Overcharge: your light burns twice as far and strikes twice as hard, to the end of the land' },
  { id: 'swarm', when: (c) => c.boon === 'swarm', done: 'up-swarm', text: () => 'Swarm: motes circle you and strike whatever comes near' },
  { id: 'prism', when: (c) => c.boon === 'prism', done: 'up-prism', text: () => 'Prism: every strike and dash splits into three, high, level and low' },
  { id: 'magnet', when: (c) => c.boon === 'magnet', done: 'up-magnet', text: () => 'Magnet: motes fly to you from afar' },
  { id: 'phoenix', when: (c) => c.boon === 'phoenix', done: 'up-phoenix', text: () => 'Phoenix: fall once, and you rise again where you stand' },
  // A power won is announced first (read once, 6 s): it never waits behind a lesson, nor is lost to the exit.
  { id: 'dash', when: (c) => c.dashUnlocked, done: 'dash', text: (d) => `Flare Dash is yours:   ${actionKeys('dash', d)}   streak through anything, untouchable` },
  { id: 'arc', when: (c) => !!c.arcUnlocked, done: 'arc', text: (d) => `Arc is yours:   ${actionKeys('arc', d)}   lightning leaps from foe to foe` },
  { id: 'dilation', when: (c) => !!c.dilationUnlocked, done: 'dilation', text: (d) => `Time Dilation is yours:   ${actionKeys('time', d)}   the storm slows; you do not` },
  { id: 'well', when: (c) => !!c.wellUnlocked, done: 'well', text: (d) => `Gravity Well is yours:   ${actionKeys('well', d)}   pull them in, then Arc them all` },
  { id: 'nova', when: (c) => !!c.novaUnlocked, done: 'nova', text: (d) => `Nova is yours:   hold ${actionKeys('nova', d)}   to gather the core's light, let go to burst` },
  { id: 'move', when: () => true, done: 'move', text: (d) => d === 'touch' ? 'Drag your left thumb to move' : `${actionKeys('left', d)}  ${actionKeys('right', d)}   move` },
  { id: 'jump', when: (c) => c.seen.has('move'), done: 'jump', text: (d) => d === 'touch' ? 'Tap Jump to jump' : `${actionKeys('jump', d)}   jump` },
  // One rule for what comes next: a foe within a few metres first (Strike, before the fight), then the nearest crossing
  // ahead whose technique has not yet been used to make such a crossing (the route's own classification of it).
  { id: 'strikeNow', when: (c) => (c.threat ?? Infinity) < 7 && !c.seen.has('attack'), done: 'attack', text: (d) => d === 'touch' ? 'Tap Strike to strike outward with light' : `${actionKeys('attack', d)}   strike outward with light` },
  { id: 'cross', when: (c) => !!c.ahead && (c.ahead !== 'jumpdash' || c.dashUnlocked), done: 'cross-never', text: (d, c) => CROSS[c.ahead!](d) },
  { id: 'slide', when: (c) => nearWall(c) && !c.seen.has('wallSlide'), done: 'wallSlide', text: () => 'Fall against the wall to slide down it' },
  { id: 'walljump', when: (c) => nearWall(c) && c.seen.has('wallSlide') && !c.seen.has('wallJump'), done: 'wallJump', text: (d) => `${actionKeys('jump', d)} on the wall to kick off it, no direction needed` },
  { id: 'ledge', when: (c) => nearLedge(c) && c.seen.has('wallJump') && !c.seen.has('ledge'), done: 'ledge', text: () => 'Jump up onto the ledge' },
  { id: 'attack', when: (c) => c.seen.has('jump'), done: 'attack', text: (d) => d === 'touch' ? 'Tap Strike to strike outward with light' : `${actionKeys('attack', d)}   strike outward with light` },
  { id: 'gust', when: (c) => !!c.gustNear, done: 'gust', text: (d) => `The gale gusts off the peaks: jump in the lull, or ${actionKeys('dash', d)} straight through` },
  { id: 'light', when: (c) => c.gravNear === 'light', done: 'light', text: () => 'Where the motes rise the core pulls lightly: jump, and you will soar' },
  { id: 'heavy', when: (c) => c.gravNear === 'heavy', done: 'heavy', text: () => 'Where the cinders fall the core pulls hard: short hops only' },
  // With the boss down, the exit clue outranks the shrine lessons (they come back in the next biome).
  { id: 'mote', when: (c) => c.nearMote && !c.seen.has('mote') && !c.exitOpen, done: 'mote', text: () => 'Gather the light: walk into the motes' },
  { id: 'shrine', when: (c) => c.nearShrine && c.seen.has('mote') && !c.seen.has('shrine') && !c.exitOpen, done: 'shrine', text: (d) => d === 'touch' ? 'Tap Kindle to kindle the shrine' : `${actionKeys('interact', d)}   kindle the shrine` },
  { id: 'upgrade', when: (c) => c.affordable && c.seen.has('shrine') && !c.seen.has('upgrade') && !c.exitOpen, done: 'upgrade', text: () => 'Motes can buy light: spend them at a shrine' },
  { id: 'exit', when: (c) => !!c.exitOpen, done: 'exit', text: () => 'The way on is open: keep going east  →' },
];

const READ_ONCE = new Set(['upgrade', 'dash', 'arc', 'dilation', 'well', 'nova']);

/** First prompt whose trigger is relevant and not yet done. */
export function firstActive(c: PromptCtx): PromptTrigger | undefined {
  return PROMPTS.find((p) => !c.seen.has(p.done) && p.when(c));
}

export class PromptHUD {
  private line?: FireLabel;
  private lineText = '';
  /** Checks only: a line shown in place of the lessons. */
  forced = '';
  private lineX = 0; private lineY = 0; private layW = 0; private layH = 0; private relaid = false;
  /** Screen rectangles to keep the line clear of (the touch buttons shown). */
  avoid: () => DOMRect[] = () => [];
  /** The line's box on screen (checks). */
  get rect(): { x: number; y: number; w: number; h: number } | null { return this.line ? { x: this.lineX - this.line.width / 2, y: this.lineY - this.line.height / 2, w: this.line.width, h: this.line.height } : null; }
  /** The line on screen (checks). */
  get text(): string { return this.line ? this.lineText : ''; }
  get px(): number { return this.line?.px ?? 0; }
  private lineAlpha = 0;
  private opening?: FireLabel;
  private openingAlpha = 0;
  private openingDone = false;
  private elapsed = 0;
  private readT = 0;
  private readId = '';
  private lastShown = '';

  constructor(private ft: FireText, private readonly openingText = OPENING) {}

  update(dt: number, c: PromptCtx, lum: number, w: number, h: number, startX: number, visible: boolean): void {
    if (visible) this.elapsed += dt;
    const style = styleForLuminance(lum);
    const small = Math.min(w, h * 1.8);

    // Opening line: fades once the player has moved or after a while.
    if (!this.openingDone && visible && (this.elapsed > 9 || Math.abs(c.x - startX) > 6)) this.openingDone = true;
    if (!visible) { this.lineAlpha = Math.max(0, this.lineAlpha - dt * 4); if (this.line) this.line.alpha = this.lineAlpha; if (this.lineAlpha === 0 && this.line) { this.ft.remove(this.line); this.line = undefined; this.lineText = ''; } }
    if (!this.opening && !this.openingDone && visible) {
      this.opening = fitLabel(this.openingText, Math.min(40, Math.max(18, small * 0.04)), style, w);
      this.ft.add(this.opening, w / 2, h * 0.2);
    }
    if (this.opening) {
      const fadeIn = !this.openingDone && visible;
      this.openingAlpha = fadeIn ? Math.min(1, this.openingAlpha + dt * 0.8) : Math.max(0, this.openingAlpha - dt * 0.8);
      this.opening.alpha = this.openingAlpha;
      if (!fadeIn && this.openingAlpha === 0) { this.ft.remove(this.opening); this.opening = undefined; }
    }

    // One prompt line: fade out the old, then fade in the new.
    const want = visible ? firstActive(c) : undefined;
    // A suggestion, not a lesson: once read (5 s on screen), it is done, bought or not (it used to return every time
    // motes became affordable again).
    // Announcements (a power won, the upgrade hint) are read once shown for 6 s, used or not, so they never hold back
    // what comes after them (the exit, after the Warden's Dash).
    // Time on screen adds up per announcement across interruptions (a menu, a fight hiding it), so it is not shown afresh.
    if (want && READ_ONCE.has(want.id) && this.line && this.lineText === want.text(c.device, c)) { if ((this.readT += dt) > 6) { c.seen.add(want.done); this.readT = 0; } } else if (want && want.id !== this.readId) this.readT = 0;
    if (want) this.readId = want.id;
    const text = this.forced || (want ? want.text(c.device, c) : '');
    // A resize or a phone turned: the line is laid out again for the new screen at once (not left where it was).
    if (this.line && (w !== this.layW || h !== this.layH)) { this.ft.remove(this.line); this.line = undefined; this.lineText = ''; this.relaid = true; }
    if (this.line && text !== this.lineText) {
      this.lineAlpha = Math.max(0, this.lineAlpha - dt * 3);
      if (this.lineAlpha === 0) { this.ft.remove(this.line); this.line = undefined; this.lineText = ''; }
    } else if (text) {
      if (!this.line) {
        const si = safeInsets(), px = Math.min(30, Math.max(17, small * 0.034));
        if (c.device === 'touch') { // on a phone: the first band, from the middle up, with a wide gap between the touch buttons
          // Each band from the middle up: the label fitted (and wrapped) to the band's clear width, then tested again with
          // its real height; the first that holds it whole, else the widest.
          const rs = this.avoid(); let best: { l: FireLabel; x: number; y: number; room: number } | undefined;
          const clear = (yy: number, lh: number) => { const hit = rs.filter((r) => r.bottom > yy - lh / 2 && r.top < yy + lh / 2);
            return [Math.max(si.l, ...hit.filter((r) => r.left + r.width / 2 < w / 2).map((r) => r.right)) + 8, Math.min(w - si.r, ...hit.filter((r) => r.left + r.width / 2 >= w / 2).map((r) => r.left)) - 8]; };
          for (const y of h > w ? [0.66, 0.5, 0.4, 0.3, 0.2] : [0.5, 0.38, 0.27, 0.16]) {
            const yy = h * y; let [l0, r0] = clear(yy, 30); const lab = fitLabel(text, px, style, (r0 - l0) / 0.94);
            [l0, r0] = clear(yy, lab.height + 4); const room = r0 - l0 - lab.width;
            if (room >= 0 && yy - lab.height / 2 >= si.t && yy + lab.height / 2 <= h - si.b) { best?.l.dispose(); best = { l: lab, x: (l0 + r0) / 2, y: yy, room }; break; }
            if (!best || room > best.room) { best?.l.dispose(); best = { l: lab, x: (l0 + r0) / 2, y: yy, room }; } else lab.dispose();
          }
          this.line = best!.l; this.lineX = best!.x; this.lineY = best!.y;
        }
        if (!this.line) { this.line = fitLabel(text, px, style, w - si.l - si.r); this.lineX = safeX(w / 2, this.line.width, w); this.lineY = c.device === 'touch' ? h * (h > w ? 0.66 : 0.5) : h - Math.max(70, h * 0.13); }
        // The same lesson back after something hid it (a menu, the shrine) is marked: a return, not a second show.
        const pid = want?.id ?? 'forced'; logEvent('prompt', { id: pid, ...(pid === this.lastShown ? { back: true } : {}) }); this.lastShown = pid;
        this.lineText = text; this.layW = w; this.layH = h;
        this.lineAlpha = this.relaid ? 1 : 0; this.relaid = false;
      }
      this.lineAlpha = Math.min(1, this.lineAlpha + dt * 2.5);
      this.line.alpha = this.lineAlpha;
      this.ft.add(this.line, this.lineX, this.lineY); // placed when made: clear of the thumbs' buttons on a phone
    }
  }
}
