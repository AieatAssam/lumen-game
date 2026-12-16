// The light meter: the bar the powers spend, with a chip per power that shows its cost, and what happens when a press
// is short of light. It sits in the health cluster, under the pips. DOM, like the health pips. Writes only on change.
import { LIGHT } from '../game/combat.ts';

const CSS = `
.lm-wrap { flex-basis: 100%; display: flex; flex-direction: column; gap: 5px; margin-top: 4px; }
.lm-row { display: flex; align-items: center; gap: 8px; font: 600 14px Georgia, serif; color: #ffd9a0; text-shadow: 0 0 6px #ff7a2a; }
.lm-bar { position: relative; flex: 0 1 190px; min-width: 96px; height: 11px; border-radius: 6px; overflow: hidden;
  background: rgba(20, 12, 6, 0.5); border: 1px solid rgba(255, 190, 120, 0.4); }
.lm-fill { position: absolute; left: 0; top: 0; bottom: 0; background: linear-gradient(90deg, #ff8a2a, #ffe2a8); box-shadow: 0 0 10px #ff8a3a; transition: width 0.25s ease-out; }
.lm-wrap.low .lm-fill { background: linear-gradient(90deg, #6a2a12, #b5552a); box-shadow: none; }
.lm-wrap.spend .lm-bar { animation: lmSpend 0.45s ease-out; }
.lm-wrap.refill .lm-fill { animation: lmRefill 0.5s ease-out; }
.lm-wrap.short .lm-bar { animation: lmShort 0.4s ease-in-out 2; }
@keyframes lmSpend { 0% { box-shadow: 0 0 0 transparent; } 30% { box-shadow: 0 0 14px #ffb060; } 100% { box-shadow: none; } }
@keyframes lmRefill { 0% { filter: brightness(1.9); } 100% { filter: none; } }
@keyframes lmShort { 0%, 100% { transform: translateX(0); } 25% { transform: translateX(-4px); } 75% { transform: translateX(4px); } }
.lm-row span { white-space: nowrap; }
@media (max-width: 480px) { .lm-bar { flex-basis: 96px; min-width: 72px; } .lm-row { font-size: 13px; gap: 6px; } .lm-chips, .lm-note { font-size: 12px; } }
.lm-chips { display: flex; flex-wrap: wrap; gap: 6px; font: 600 13px Georgia, serif; color: #ffd9a0; }
.lm-chip { padding: 1px 8px; border-radius: 10px; border: 1px solid rgba(255, 190, 120, 0.55); }
.lm-chip.dry { border-style: dashed; color: rgba(255, 217, 160, 0.5); border-color: rgba(255, 190, 120, 0.3); }
.lm-note { font: italic 600 14px Georgia, serif; color: #ffb27a; text-shadow: 0 0 6px #ff7a2a; min-height: 17px; opacity: 0; transition: opacity 0.4s; }
.lm-note.on { opacity: 1; }
`;

/** The powers that take a button or key, in the order the chips show them: the input name, its cost key, its label. */
const POWERS: { key: 'arc' | 'well' | 'time' | 'nova'; cost: number; label: string }[] = [
  { key: 'arc', cost: LIGHT.cost.arc, label: 'Arc' },
  { key: 'well', cost: LIGHT.cost.well, label: 'Well' },
  { key: 'time', cost: LIGHT.cost.dilation, label: 'Dilation' },
  { key: 'nova', cost: LIGHT.cost.nova, label: 'Nova' },
];

/** What the game passes each frame: the meter, which powers are owned, which are cooling, and which were pressed. */
export interface LightFrame {
  light: number;
  max: number;
  has: Partial<Record<'arc' | 'well' | 'time' | 'nova', boolean>>;
  cooling: Partial<Record<'arc' | 'well' | 'time' | 'nova', boolean>>;
  pressed: Partial<Record<'arc' | 'well' | 'time' | 'nova', boolean>>;
}
/** The touch buttons: a power's button can be marked dry (not enough light). */
export interface DryTarget { setDry(b: 'arc' | 'well' | 'time' | 'nova', on: boolean): void }

export class LightMeter {
  readonly el: HTMLDivElement;
  private readonly fill: HTMLDivElement;
  private readonly text: HTMLSpanElement;
  private readonly bar: HTMLDivElement;
  private readonly chips = new Map<string, HTMLSpanElement>();
  private readonly note: HTMLDivElement;
  private shownLight = -1; private shownMax = -1; private dry = new Map<string, { owned: boolean; dry: boolean }>(); private prevPressed = new Map<string, boolean>();
  private noteT = 0;
  private prevLight = -1;

  constructor(parent: HTMLElement) {
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    this.el = document.createElement('div'); this.el.className = 'lm-wrap';
    const row = document.createElement('div'); row.className = 'lm-row';
    this.bar = document.createElement('div'); this.bar.className = 'lm-bar'; this.bar.setAttribute('role', 'meter');
    this.bar.setAttribute('aria-label', 'Light'); this.bar.setAttribute('aria-valuemin', '0');
    this.fill = document.createElement('div'); this.fill.className = 'lm-fill'; this.bar.appendChild(this.fill);
    this.text = document.createElement('span');
    row.append(this.bar, this.text);
    const chips = document.createElement('div'); chips.className = 'lm-chips';
    for (const p of POWERS) {
      const c = document.createElement('span'); c.className = 'lm-chip'; chips.appendChild(c); this.chips.set(p.key, c);
    }
    this.note = document.createElement('div'); this.note.className = 'lm-note'; this.note.setAttribute('aria-live', 'polite');
    this.el.append(row, chips, this.note);
    parent.appendChild(this.el);
  }

  /** Call once per frame. visible: false on the title and in menus. dry: the touch buttons, if shown. */
  update(dt: number, f: LightFrame, visible: boolean, dryTarget?: DryTarget): void {
    this.el.style.display = visible ? '' : 'none';
    if (!visible) return;
    const light = Math.max(0, Math.min(f.max, f.light)), whole = Math.round(light);
    if (whole !== this.shownLight || f.max !== this.shownMax) {
      const frac = f.max > 0 ? light / f.max : 0;
      this.fill.style.width = `${(frac * 100).toFixed(1)}%`;
      this.bar.setAttribute('aria-valuemax', String(f.max));
      this.bar.setAttribute('aria-valuenow', String(whole));
      this.text.textContent = `${whole} / ${f.max} light`;
      // Spent or refilled: a short response, once per change (never per frame).
      if (this.prevLight >= 0 && whole !== this.shownLight && this.shownLight >= 0) {
        const cls = whole < this.shownLight ? 'spend' : 'refill';
        this.el.classList.remove('spend', 'refill'); void this.el.offsetWidth; this.el.classList.add(cls);
      }
      this.el.classList.toggle('low', whole < LIGHT.cost.swarm);
      this.shownLight = whole; this.shownMax = f.max;
    }
    // Chips: checked every frame, written only when a power is owned or dry state changes.
    for (const p of POWERS) {
      const c = this.chips.get(p.key)!;
      const owned = !!f.has[p.key];
      const dryNow = owned && light < p.cost;
      const prev = this.dry.get(p.key);
      if (prev === undefined || prev.owned !== owned || prev.dry !== dryNow) {
        this.dry.set(p.key, { owned, dry: dryNow });
        c.style.display = owned ? '' : 'none';
        c.classList.toggle('dry', dryNow);
        c.textContent = `${p.label} ${p.cost}${dryNow ? ' · low' : ''}`;
        dryTarget?.setDry(p.key, dryNow);
      }
    }
    this.prevLight = light;
    // A press short of light: the bar shakes and a line says what it needs. Rising edges only.
    for (const p of POWERS) {
      const pressed = !!f.pressed[p.key];
      if (pressed && !this.prevPressed.get(p.key) && f.has[p.key] && !f.cooling[p.key] && light < p.cost) {
        this.note.textContent = `${p.label} needs ${p.cost} light; you have ${whole}`;
        this.noteT = 2.2; this.note.classList.add('on');
        this.el.classList.remove('short'); void this.el.offsetWidth; this.el.classList.add('short');
      }
      this.prevPressed.set(p.key, pressed);
    }
    if (this.noteT > 0 && (this.noteT -= dt) <= 0) { this.noteT = 0; this.note.classList.remove('on'); }
    if (this.el.classList.contains('short') && !this.noteT) this.el.classList.remove('short');
  }
}
