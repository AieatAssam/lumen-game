// Mote counter: a fire-text line that appears when the count changes and fades out. Nothing stays on screen.
import { FireText, FireLabel, styleForLuminance } from './fireText';

const SHOW = 2.4; // seconds visible after a change
const FADE = 0.6; // of which the last seconds fade

export class MoteCounter {
  private label?: FireLabel;
  private last = -1;
  private t = 0;

  constructor(private ft: FireText) {}

  /** Call once per frame. count: the spendable motes. visible: false hides it at once (menus, the title). */
  update(dt: number, count: number, lum: number, w: number, h: number, visible: boolean): void {
    if (this.last < 0) this.last = count;
    if (count !== this.last) {
      this.last = count;
      this.t = SHOW;
      this.drop();
      this.label = new FireLabel(`${count} motes`, Math.min(24, Math.max(16, Math.min(w, h * 1.8) * 0.028)), styleForLuminance(lum));
      this.ft.add(this.label, w / 2, h * 0.1);
    }
    if (!visible || this.t <= 0) { this.t = 0; this.drop(); return; }
    this.t = Math.max(0, this.t - dt);
    if (this.label) { this.label.alpha = Math.min(1, this.t / FADE); this.ft.add(this.label, w / 2, h * 0.1); } // follows a resize (a rotated phone)
    if (this.t === 0) this.drop();
  }

  private drop(): void { if (this.label) { this.ft.remove(this.label); this.label = undefined; } }
}
