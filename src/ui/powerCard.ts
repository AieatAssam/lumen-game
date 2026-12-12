// The card for a power just earned: its name, what it does, and the action that uses it. Fire text, like the prompts;
// it stays for a few seconds and fades, and a menu hides it at once.
import { FireLabel, FireText, styleForLuminance } from './fireText';
import { fitLabel } from './prompts';

const SHOW = 7; // seconds visible
const FADE = 1.2; // of which the last seconds fade

export class PowerCard {
  private label?: FireLabel;
  private t = 0;

  constructor(private ft: FireText) {}

  /** Starts a card; text is the lines to show. */
  show(text: string, lum: number, w: number, h: number): void {
    this.drop();
    this.label = fitLabel(text, Math.min(24, Math.max(15, Math.min(w, h * 1.8) * 0.03)), styleForLuminance(lum), w);
    this.t = SHOW;
  }

  /** Call once per frame. visible: false hides it at once (menus, the title). */
  update(dt: number, w: number, h: number, visible: boolean): void {
    if (!visible || this.t <= 0) { this.t = 0; this.drop(); return; }
    this.t = Math.max(0, this.t - dt);
    if (this.label) { this.label.alpha = Math.min(1, this.t / FADE); this.ft.add(this.label, w / 2, h * 0.22); }
    if (this.t === 0) this.drop();
  }

  private drop(): void { if (this.label) { this.ft.remove(this.label); this.label = undefined; } }
}
