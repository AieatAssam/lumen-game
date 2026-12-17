// Health pips top left, with the mote count beside them: one cluster for what the player holds. DOM, as the touch
// buttons are. A lost pip flashes and fades; a regained one flares. Hidden on the title and in the menus. The light
// meter (lightMeter.ts) sits under it in the same cluster.
const CSS = `
.hp-cluster { position: fixed; display: flex; flex-wrap: wrap; align-items: center; gap: 8px; pointer-events: none; z-index: 4;
  font: 600 18px Georgia, serif; color: #ffd9a0; text-shadow: 0 0 8px #ff7a2a; }
.hp-pip { width: 16px; height: 16px; border-radius: 50%; box-sizing: border-box; border: 1.5px solid rgba(255, 170, 100, 0.4); }
.hp-pip.on { background: radial-gradient(circle at 40% 35%, #fff3d0, #ffb050 45%, #ff6a1f 85%); border-color: transparent;
  box-shadow: 0 0 10px #ff8a3a, 0 0 22px rgba(255, 120, 40, 0.5); }
.hp-pip.lost { animation: hpLost 0.9s ease-out forwards; }
.hp-pip.gain { animation: hpGain 0.6s ease-out; }
@keyframes hpLost { 0% { background: #fff3d0; box-shadow: 0 0 18px #fff, 0 0 30px #ff8a3a; transform: scale(1.7); }
  30% { transform: scale(1.1); } 100% { background: transparent; box-shadow: none; transform: scale(1); } }
@keyframes hpGain { 0% { transform: scale(0.3); opacity: 0.4; } 60% { transform: scale(1.5); box-shadow: 0 0 18px #fff; } 100% { transform: scale(1); } }
.hp-motes { margin-left: 8px; white-space: nowrap; }
`;

import { LightMeter, type DryTarget, type LightFrame } from './lightMeter';

export class HealthHUD {
  readonly el: HTMLDivElement;
  private readonly light: LightMeter;
  private readonly motesEl: HTMLSpanElement;
  private pips: HTMLSpanElement[] = [];
  private want: boolean[] = [];
  private hp = -1; private max = -1; private motes = -1; private wasTouch: boolean | null = null; private wasTop = -1;

  constructor(root: HTMLElement) {
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    this.el = document.createElement('div'); this.el.className = 'hp-cluster'; this.el.setAttribute('role', 'status'); this.el.setAttribute('aria-label', 'Health and motes');
    this.motesEl = document.createElement('span'); this.motesEl.className = 'hp-motes';
    this.el.appendChild(this.motesEl);
    this.light = new LightMeter(this.el);
    root.appendChild(this.el);
  }

  /** The light meter, once per frame: frame is what the game holds this frame; touch marks the dry buttons. */
  updateLight(dt: number, frame: LightFrame, visible: boolean, touch?: DryTarget): void { this.light.update(dt, frame, visible, touch); }

  /** Call once per frame. hp and max: combat health; motes: the spendable count; visible: false on title and menus. */
  update(hp: number, max: number, motes: number, visible: boolean, touch: boolean): void {
    this.el.style.display = visible ? 'flex' : 'none';
    // Beside the pause button on a phone, which sits top left. A phone is still a phone after a key press (the input
    // device follows the last press), so a coarse pointer keeps the cluster clear of the button.
    const phone = touch || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
    if (phone !== this.wasTouch) {
      this.wasTouch = phone;
      this.el.style.left = phone ? 'calc(env(safe-area-inset-left) + 96px)' : 'calc(env(safe-area-inset-left) + 24px)';
      this.el.style.top = phone ? 'calc(env(safe-area-inset-top) + 26px)' : 'calc(env(safe-area-inset-top) + 24px)';
    }
    if (max !== this.max) {
      this.max = max; this.pips.forEach((p) => p.remove());
      this.pips = []; this.want = [];
      for (let i = 0; i < max; i++) {
        const p = document.createElement('span'); p.className = 'hp-pip';
        // A flash ends in the dim state the pip wants: this listener sets it, so a pip never sticks mid-animation.
        p.addEventListener('animationend', () => { p.className = this.want[i] ? 'hp-pip on' : 'hp-pip'; });
        this.pips.push(p); this.want.push(false); this.el.insertBefore(p, this.motesEl);
      }
      this.hp = -1; // repaint all
    }
    if (hp !== this.hp) {
      const prev = this.hp < 0 ? hp : this.hp;
      this.hp = hp;
      for (let i = 0; i < this.pips.length; i++) {
        const on = i < hp, was = i < prev;
        this.want[i] = on;
        const p = this.pips[i];
        if (was && !on) p.className = 'hp-pip lost'; // flashes, then the animationend sets it dim
        else if (!was && on && prev >= 0 && hp > prev) p.className = 'hp-pip gain';
        else if (!(p.className === 'hp-pip lost')) p.className = on ? 'hp-pip on' : 'hp-pip';
      }
    }
    if (motes !== this.motes) { this.motes = motes; this.motesEl.textContent = `${motes} motes`; }
  }
}
