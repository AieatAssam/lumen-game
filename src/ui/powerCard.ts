import { cardShowing, promptHolds } from './cardState.ts';

// The card for a power just won: a centred panel, light text on a dark backing (as the pause page is), with the power's
// name, what it does, its light cost, and the key that uses it. It waits in a queue while the opening line or a prompt
// is up, then shows for a few seconds and fades. DOM, so it reads at any size and is selectable by screen readers.

const CSS = `
.pc-card { position: fixed; left: 50%; top: 33%; transform: translateX(-50%); z-index: 6; width: max-content; max-width: 92vw;
  box-sizing: border-box; padding: 14px 22px 15px; border-radius: 10px; background: rgba(14, 8, 4, 0.84);
  border: 1px solid rgba(255, 190, 120, 0.35); color: #ffe6bf; text-align: center; pointer-events: none;
  font-family: Georgia, serif; opacity: 0; transition: opacity 0.6s ease; }
.pc-card.on { opacity: 1; }
@media (orientation: portrait) { .pc-card { top: 24%; } } /* the upper band, below the HUD and clear of the hero */
.pc-title { font-size: 26px; font-weight: 600; color: #fff4dc; margin-bottom: 6px; }
.pc-desc { font-size: 17px; line-height: 1.35; max-width: 45ch; margin: 0 auto 8px; }
.pc-cost { font-size: 15px; font-style: italic; color: #ffd9a0; max-width: 45ch; margin: 0 auto 6px; }
.pc-keys { font-size: 16px; font-weight: 600; color: #fff4dc; }
`;

export interface CardLines { title: string; desc: string; cost: string; keys: string }
const SHOW = 7; // seconds visible
const FADE = 0.6; // of which the last seconds fade

export class PowerCard {
  private readonly el: HTMLDivElement;
  private readonly title: HTMLDivElement; private readonly desc: HTMLDivElement;
  private readonly cost: HTMLDivElement; private readonly keys: HTMLDivElement;
  private queue: CardLines[] = [];
  private t = 0;

  constructor(root: HTMLElement) {
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    this.el = document.createElement('div'); this.el.className = 'pc-card'; this.el.setAttribute('role', 'status'); this.el.setAttribute('aria-live', 'polite');
    this.title = document.createElement('div'); this.title.className = 'pc-title';
    this.desc = document.createElement('div'); this.desc.className = 'pc-desc';
    this.cost = document.createElement('div'); this.cost.className = 'pc-cost';
    this.keys = document.createElement('div'); this.keys.className = 'pc-keys';
    this.el.append(this.title, this.desc, this.cost, this.keys);
    this.el.style.display = 'none';
    root.appendChild(this.el);
  }

  /** A card for a power just won: shown when the screen is clear, queued until then. */
  show(c: CardLines): void { this.queue.push(c); }

  /** Call once per frame. visible: false hides it (menus, the title). Waits while the opening line or a prompt that is not a movement hint is up (promptHolds); the third argument is no longer used. */
  update(dt: number, visible: boolean, _unused?: boolean): void {
    if (!visible) { this.t = 0; this.el.style.display = 'none'; this.el.classList.remove('on'); cardShowing.on = false; return; }
    if (this.t > 0) {
      const was = this.t;
      this.t = Math.max(0, this.t - dt);
      if (was > FADE && this.t <= FADE) this.el.classList.remove('on'); // the fade begins
      if (this.t === 0) { this.el.style.display = 'none'; cardShowing.on = false; }
      return;
    }
    if (this.queue.length && !promptHolds.on) {
      const c = this.queue.shift()!;
      this.title.textContent = c.title; this.desc.textContent = c.desc; this.cost.textContent = c.cost; this.keys.textContent = c.keys;
      this.el.style.display = ''; this.el.classList.remove('on'); void this.el.offsetWidth; this.el.classList.add('on');
      this.t = SHOW; cardShowing.on = true;
    }
  }
}
