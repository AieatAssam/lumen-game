import { logEvent } from '../playtest';
import { FireText, FireLabel, styleForLuminance, safeInsets, safeX } from './fireText';
import type { Device } from '../game/input';

// Contextual prompts: one line at a time, shown when first relevant, faded once the player does the thing.
// To teach a new power, add a trigger here: `when` says when it is relevant, `done` latches it off, `text` is the line.

export const OPENING = 'Carry the light forward. Relight the dead world.';

export * from './promptRules';
import { firstActive, type PromptCtx, type PromptTrigger } from './promptRules';
import { cardShowing, promptHolds } from './cardState.ts';

/** Movement lines: they never hold the power card back, and they are hidden while it shows. */
const HINTS = new Set(['move', 'jump', 'attack']);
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
const READ_ONCE = new Set(['upgrade', 'dash', 'arc', 'dilation', 'well', 'nova']);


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
  private lineId = '';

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
      this.ft.add(this.opening, w / 2, h * 0.2); // follows a resize (a rotated phone)
      if (!fadeIn && this.openingAlpha === 0) { this.ft.remove(this.opening); this.opening = undefined; }
    }

    // One prompt line: fade out the old, then fade in the new.
    const want = visible && !cardShowing.on ? firstActive(c) : undefined;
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
      this.lineAlpha = c.snap ? 0 : Math.max(0, this.lineAlpha - dt * 3);
      if (this.lineAlpha === 0) { this.ft.remove(this.line); this.line = undefined; this.lineText = ''; }
    } else if (text) {
      if (!this.line) {
        const si = safeInsets(), px = Math.min(30, Math.max(17, small * 0.034));
        if (c.device === 'touch' || this.avoid().length) { // on a phone, or wherever touch buttons show: the first band, from the middle up, with a wide gap between the touch buttons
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
        this.lineText = text; this.lineId = want?.id ?? 'forced'; this.layW = w; this.layH = h;
        this.lineAlpha = this.relaid ? 1 : 0; this.relaid = false;
      }
      this.lineAlpha = Math.min(1, this.lineAlpha + dt * 2.5);
      this.line.alpha = this.lineAlpha;
      this.ft.add(this.line, this.lineX, this.lineY); // placed when made: clear of the thumbs' buttons on a phone
    }
    promptHolds.on = visible && (this.openingAlpha > 0 || (!!this.line && !!this.lineText && !HINTS.has(this.lineId)));
  }
}
