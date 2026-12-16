// Touch controls: a floating move stick under the left thumb, action buttons under the right, pause top-left.
// Multi-touch (move, jump and strike at once), drawn as glowing rings of the game's firelight, shown only on touch
// devices while playing, and only the powers already won. Every press feeds the same input layer as keys and pads.
import type { GameAction } from '../game/input';

type Btn = 'jump' | 'attack' | 'dash' | 'arc' | 'well' | 'time' | 'nova' | 'interact';
const LABEL: Record<Btn, string> = { jump: 'Jump', attack: 'Strike', dash: 'Dash', arc: 'Arc', well: 'Well', time: 'Time', nova: 'Nova', interact: 'Kindle' };

const CSS = `
.lt-root { position: fixed; inset: 0; pointer-events: none; z-index: 5; display: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.lt-root.on { display: block; }
.lt-btn { position: absolute; border-radius: 50%; pointer-events: auto; touch-action: none; display: flex; align-items: center; justify-content: center;
  font: italic 600 15px/1 Georgia, 'Times New Roman', serif; letter-spacing: 0.02em; color: #ffe2b0;
  text-shadow: 0 0 6px #ff9a3c, 0 0 14px #ff6a1a; border: 1.5px solid rgba(255, 196, 120, 0.55);
  background: radial-gradient(circle at 50% 45%, rgba(255, 200, 120, 0.28), rgba(255, 120, 40, 0.10) 55%, rgba(30, 12, 4, 0.18) 72%);
  box-shadow: 0 0 14px rgba(255, 130, 40, 0.35), inset 0 0 12px rgba(255, 170, 80, 0.25); opacity: 0.62; transition: opacity 0.12s, transform 0.08s; }
.lt-btn.down { opacity: 1; transform: scale(0.93); box-shadow: 0 0 26px rgba(255, 150, 60, 0.8), inset 0 0 18px rgba(255, 200, 120, 0.5); }
.lt-btn.cool { opacity: 0.28; }
.lt-btn.dry { opacity: 0.55; border-style: dashed; box-shadow: inset 0 0 0 1px rgba(255, 220, 160, 0.35); filter: saturate(0.2); }
.lt-btn.hide { display: none; }
.lt-zone { position: absolute; left: 0; bottom: 0; width: 46%; height: 62%; pointer-events: auto; touch-action: none; }
.lt-ring, .lt-knob { position: absolute; border-radius: 50%; pointer-events: none; display: none; transform: translate(-50%, -50%); }
.lt-ring { border: 1.5px solid rgba(255, 196, 120, 0.45); box-shadow: 0 0 18px rgba(255, 130, 40, 0.3), inset 0 0 14px rgba(255, 150, 60, 0.2); }
.lt-knob { background: radial-gradient(circle, rgba(255, 230, 180, 0.95), rgba(255, 150, 60, 0.6) 45%, rgba(255, 100, 30, 0) 72%); }
.lt-hintmove { position: absolute; pointer-events: none; font: italic 15px Georgia, serif; color: #ffe2b0; text-shadow: 0 0 8px #ff7a2a; opacity: 0.55; }
`;

export class TouchControls {
  /** A touch has been seen (or the pointer is coarse): the controls are offered while playing. */
  active = matchMedia('(pointer: coarse)').matches;
  /** Horizontal stick value, -1..1. */
  move = 0;
  private readonly held = new Set<Btn>();
  private readonly tapped = new Set<Btn>();
  /** The system took a held Nova's last finger: discard the charge (a release would burst it). */
  onCancel?: () => void;
  private readonly releasers: (() => void)[] = [];
  private pausePressed = false;
  /** Kindle taps, latched apart from the per-tick taps (the shrine check reads it once a frame, after the ticks). */
  private interactTap = false;
  private readonly root: HTMLDivElement;
  private readonly btn = new Map<Btn | 'pause', HTMLDivElement>();
  private readonly ring: HTMLDivElement; private readonly knob: HTMLDivElement;
  private stickId = -1; private x0 = 0; private y0 = 0; private unit = 64;
  private shown = false;
  /** Called on every touch (the device in use becomes touch). */
  onTouch?: () => void;

  constructor() {
    const st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
    this.root = document.createElement('div'); this.root.className = 'lt-root';
    const zone = document.createElement('div'); zone.className = 'lt-zone';
    this.ring = document.createElement('div'); this.ring.className = 'lt-ring';
    this.knob = document.createElement('div'); this.knob.className = 'lt-knob';
    this.root.append(zone, this.ring, this.knob);
    zone.addEventListener('pointerdown', (e) => {
      if (this.stickId >= 0) return;
      this.stickId = e.pointerId; zone.setPointerCapture(e.pointerId);
      this.x0 = e.clientX; this.y0 = e.clientY; this.stick(e.clientX);
      this.onTouch?.(); e.preventDefault();
    });
    zone.addEventListener('pointermove', (e) => { if (e.pointerId === this.stickId) this.stick(e.clientX); });
    const end = (e: PointerEvent) => { if (e.pointerId !== this.stickId) return; this.stickId = -1; this.move = 0; this.ring.style.display = this.knob.style.display = 'none'; };
    zone.addEventListener('pointerup', end); zone.addEventListener('pointercancel', end); zone.addEventListener('lostpointercapture', end);
    for (const b of Object.keys(LABEL) as Btn[]) this.addButton(b, LABEL[b]);
    this.addButton('pause', '❚❚');
    document.body.appendChild(this.root);
    // No browser gestures over the game: no scroll, zoom, text selection, callout or pull-to-refresh.
    addEventListener('touchstart', () => { this.active = true; }, { passive: true });
    addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('gesturestart', (e) => e.preventDefault());
    this.layout(innerWidth, innerHeight);
  }

  private addButton(b: Btn | 'pause', text: string): void {
    const d = document.createElement('div'); d.className = 'lt-btn'; d.textContent = text; d.setAttribute('role', 'button'); d.setAttribute('aria-label', b);
    // Held while any finger on it is down: each pointer owns its press (lifting one of two fingers keeps it held). A
    // cancelled touch (the system took it) takes back the tap it made, so it fires nothing.
    const fingers = new Set<number>();
    let tapBy = -1; // the finger whose press made the pending tap: only its own cancel takes it back
    const lift = (e: PointerEvent) => {
      if (!fingers.delete(e.pointerId)) return;
      if (e.type === 'pointercancel' && b !== 'pause') { if (e.pointerId === tapBy) this.tapped.delete(b); if (b === 'interact') this.interactTap = false; if (b === 'nova' && fingers.size === 0) this.onCancel?.(); }
      if (fingers.size) return;
      d.classList.remove('down'); if (b !== 'pause') this.held.delete(b);
    };
    d.addEventListener('pointerdown', (e) => {
      d.setPointerCapture(e.pointerId); fingers.add(e.pointerId); d.classList.add('down'); e.preventDefault(); this.onTouch?.();
      if (b === 'pause') { this.pausePressed = true; return; }
      if (b === 'interact') { this.interactTap = true; return; }
      // A fresh press only when no other finger already holds it (a second finger on a held Jump is no new jump).
      this.held.add(b); if (fingers.size === 1) { this.tapped.add(b); tapBy = e.pointerId; }
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) d.addEventListener(ev, lift);
    this.releasers.push(() => { fingers.clear(); d.classList.remove('down'); });
    this.root.appendChild(d); this.btn.set(b, d);
  }

  private stick(x: number): void {
    const r = this.unit * 0.9, dx = Math.max(-r, Math.min(r, x - this.x0));
    const v = dx / r;
    this.move = Math.abs(v) < 0.18 ? 0 : Math.sign(v) * Math.min(1, (Math.abs(v) - 0.18) / 0.6);
    for (const [el, s] of [[this.ring, r * 2.1], [this.knob, this.unit * 0.8]] as const) { el.style.display = 'block'; el.style.width = el.style.height = `${s}px`; }
    this.ring.style.left = `${this.x0}px`; this.ring.style.top = `${this.y0}px`;
    this.knob.style.left = `${this.x0 + dx}px`; this.knob.style.top = `${this.y0}px`;
  }

  /** Sizes and places everything for a w x h viewport (CSS px), inside the safe area. */
  layout(w: number, h: number): void {
    const u = this.unit = Math.max(54, Math.min(84, Math.min(w, h) * 0.15));
    const place = (b: Btn | 'pause', d: number, right: number | null, bottom: number | null, left?: number, top?: number) => {
      const el = this.btn.get(b)!; el.style.width = el.style.height = `${d}px`;
      el.style.fontSize = `${Math.max(12, d * 0.2)}px`;
      el.style.right = right === null ? '' : `calc(env(safe-area-inset-right) + ${right}px)`;
      el.style.bottom = bottom === null ? '' : `calc(env(safe-area-inset-bottom) + ${bottom}px)`;
      el.style.left = left === undefined ? '' : `calc(env(safe-area-inset-left) + ${left}px)`;
      el.style.top = top === undefined ? '' : `calc(env(safe-area-inset-top) + ${top}px)`;
    };
    const m = u * 0.3;
    place('jump', u * 1.35, m, m);
    place('attack', u * 1.05, m + u * 1.5, m + u * 0.1);
    place('dash', u * 0.95, m + u * 0.2, m + u * 1.5);
    // Powers on an arc above and left of the main buttons, in the order they are won.
    const arc: [number, number][] = [[m + u * 1.45, m + u * 1.35], [m + u * 2.75, m + u * 1.05], [m + u * 1.05, m + u * 2.6], [m + u * 2.3, m + u * 2.35]];
    (['arc', 'well', 'time', 'nova'] as Btn[]).forEach((b, i) => place(b, u * 0.9, arc[i][0], arc[i][1]));
    place('interact', u * 1.0, m + u * 2.95, m); // clear of the Well's circle and Attack's
    place('pause', u * 0.72, null, null, m * 0.8, m * 0.8);
  }

  /** Per frame: whether play is running (controls shown), which buttons exist now, and which are ready. */
  update(playing: boolean, has: Partial<Record<Btn | 'pause', boolean>>, ready: Partial<Record<Btn, boolean>>): void {
    const on = this.active && playing;
    if (on !== this.shown) {
      this.shown = on; this.root.classList.toggle('on', on);
      if (!on) { for (const r of this.releasers) r(); this.held.clear(); this.move = 0; this.stickId = -1; this.ring.style.display = this.knob.style.display = 'none'; for (const el of this.btn.values()) el.classList.remove('down'); }
    }
    if (!on) return;
    this.btn.get('pause')!.classList.toggle('hide', has.pause === false); // hidden while no menu may open (the ending)
    for (const b of ['dash', 'arc', 'well', 'time', 'nova', 'interact'] as Btn[]) {
      const el = this.btn.get(b)!;
      el.classList.toggle('hide', !has[b]);
      el.classList.toggle('cool', !!has[b] && ready[b] === false);
    }
  }

  /** A power's button marked dry: not enough light for it (the meter sets this). Distinct from cool (cooling down). */
  setDry(b: 'arc' | 'well' | 'time' | 'nova', on: boolean): void { this.btn.get(b)?.classList.toggle('dry', on); }

  /** Held now, or tapped since the last sample (a tap shorter than a tick still counts). */
  isHeld(a: GameAction): boolean { return this.held.has(a as Btn) || this.tapped.has(a as Btn); }
  /** Ends a sample: taps are consumed. */
  sampled(): void { this.tapped.clear(); }
  /** Tapped since the last sample. */
  tappedNow(a: GameAction): boolean { return this.tapped.has(a as Btn); }
  /** The pause button was pressed since the last call. */
  takePause(): boolean { const p = this.pausePressed; this.pausePressed = false; return p; }
  /** Interact (the shrine) was tapped since the last call. */
  takeInteract(): boolean { const t = this.interactTap; this.interactTap = false; return t; }
  clear(): void { this.held.clear(); this.tapped.clear(); this.move = 0; this.pausePressed = false; this.interactTap = false; }
}
