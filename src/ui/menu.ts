import { logEvent } from '../playtest';
import { FireText, FireLabel, styleForLuminance, safeInsets, safeX, type FireStyle } from './fireText';
import { autoTier, runtime, setTierSetting, tierSetting } from '../render/quality';
import { BINDINGS, keyName, padName, type GameAction, type MenuAction, type Device } from '../game/input';
import type { Music } from '../audio/music';
import type { ShrineRow } from '../game/upgrades';

// Menus over the live scene. Layout is fire text in WebGL; transparent <button>s sit on the same rectangles,
// so mouse and touch work and screen readers see real controls. Keyboard and gamepad go through handle().

export type Screen = 'main' | 'pause' | 'controls' | 'settings' | 'shrine' | 'abilities' | 'confirm';
interface Item { text: () => string; sub?: () => string; act: () => void; enabled?: () => boolean; adjust?: (d: number) => void }
/** Shrine hooks: the upgrade rows, the mote count, and a purchase (the menu rebuilds after it). */
export interface ShrineHooks { rows(): ShrineRow[]; motes(): number; buy(id: string): void }
export interface MenuHooks { /** True while no menu may open (the Core ending): the one guard. */ blocked?(): boolean; newGame(): void; newGamePlus?(): void; canNewGamePlus?(): boolean; continueGame(): void; canContinue(): boolean; resume(): void; quit(): void; shrine?: ShrineHooks; abilityRows?(): { title: string; sub: string }[] }


import { actionKeys } from './keys';
export { actionKeys };

export class Menu {
  /** Open screen, or null while playing. */
  screen: Screen | null = 'main';
  private stack: Screen[] = [];
  private items: Item[] = [];
  private sel = 0;
  private labels: FireLabel[] = [];
  private itemLabels: FireLabel[] = [];
  private buttons: HTMLButtonElement[] = [];
  private rects: { x: number; y: number; w: number; h: number }[] = [];
  private w = 1; private h = 1;
  private lum = 0.5;

  constructor(private ft: FireText, private root: HTMLElement, private music: Music, private hooks: MenuHooks, private device: () => Device) {
  }

  get open(): boolean { return this.screen !== null; }

  show(s: Screen): void { if (this.hooks.blocked?.()) { logEvent('menuBlocked', { screen: s }); return; } this.stack = []; this.screen = s; this.sel = 0; this.build(); logEvent('menu', { screen: s }); }
  close(): void { if (this.screen) logEvent('menuClose', { screen: this.screen }); this.screen = null; this.clear(); }

  private go(s: Screen): void { this.stack.push(this.screen!); this.screen = s; this.sel = 0; this.build(); }
  private back(): void { const prev = this.stack.pop(); if (prev) { this.screen = prev; this.sel = 0; this.build(); } }

  setLuminance(l: number): void { this.lum = l; if (this.open) this.build(); }
  resize(w: number, h: number): void { this.w = w; this.h = h; if (this.open) this.build(); }

  /** Keyboard and gamepad navigation. */
  handle(a: MenuAction): void {
    if (!this.open) return;
    const item = this.items[this.sel];
    switch (a) {
      case 'up':
      case 'down': {
        const dir = a === 'down' ? 1 : -1;
        for (let i = 1; i <= this.items.length; i++) {
          const n = (this.sel + dir * i + this.items.length) % this.items.length;
          if (!this.items[n].enabled || this.items[n].enabled!()) { this.sel = n; break; }
        }
        this.music.tick(); this.build(); return;
      }
      case 'left': case 'right': item?.adjust?.(a === 'right' ? 1 : -1); return;
      case 'confirm': if (item && (!item.enabled || item.enabled())) { this.music.tick(); item.act(); } return;
      case 'back':
        if (this.stack.length) this.back();
        else if (this.screen === 'pause' || this.isList()) this.hooks.resume();
        return;
    }
  }

  private itemsFor(screen: Screen): Item[] {
    const s = this.music.getSettings();
    const back: Item = { text: () => 'Back', act: () => this.back() };
    switch (screen) {
      case 'main': return [
        // With a run saved, Continue comes first (the default), and New Game asks before it replaces that run.
        // A finished campaign has nothing to continue (it would replay the ending): New Game Plus is offered instead.
        // Any New Game over an existing save asks first (its confirm screen's default is Back), finished run or not. A
        // finished campaign has no Continue (it would replay the ending): New Game Plus is offered instead.
        ...(this.hooks.canContinue() && !this.hooks.canNewGamePlus?.() ? [
          { text: () => 'Continue', act: () => this.hooks.continueGame() },
          { text: () => 'New Game', act: () => this.go('confirm') },
        ] : this.hooks.canContinue() ? [
          { text: () => 'New Game', act: () => this.go('confirm') },
        ] : [
          { text: () => 'New Game', act: () => this.hooks.newGame() },
          { text: () => 'Continue', enabled: () => false, act: () => {} },
        ]),
        ...(this.hooks.canNewGamePlus?.() ? [{ text: () => 'New Game Plus', act: () => this.hooks.newGamePlus?.() }] : []),
        { text: () => 'Controls', act: () => this.go('controls') },
        { text: () => 'Settings', act: () => this.go('settings') },
      ];
      case 'pause': return [
        { text: () => 'Resume', act: () => this.hooks.resume() },
        { text: () => 'Controls', act: () => this.go('controls') },
        { text: () => 'Abilities', act: () => this.go('abilities') },
        { text: () => 'Settings', act: () => this.go('settings') },
        { text: () => 'Quit to menu', act: () => this.hooks.quit() },
      ];
      case 'controls': return [back];
      case 'abilities': return [
        ...this.abilityItems().map((r): Item => ({ text: () => r.title, sub: () => r.sub, act: () => {} })),
        back,
      ];
      case 'confirm': return [back, { text: () => 'Begin anew, the saved run is lost', act: () => this.hooks.newGame() }];
      case 'shrine': {
        const sh = this.hooks.shrine!;
        return [
          ...sh.rows().map((r): Item => ({ text: () => r.text, sub: () => r.sub, enabled: () => r.buyable, act: () => { sh.buy(r.id); this.build(); } })),
          { text: () => 'Leave the shrine', act: () => this.hooks.resume() },
        ];
      }
      case 'settings': return [
        {
          text: () => `Music   ${Math.round(s.music * 100)}%`,
          act: () => this.adjustVolume('music', 0.1),
          adjust: (d) => this.adjustVolume('music', 0.05 * d),
        },
        {
          text: () => `Effects   ${Math.round(s.effects * 100)}%`,
          act: () => this.adjustVolume('effects', 0.1),
          adjust: (d) => this.adjustVolume('effects', 0.05 * d),
        },
        {
          // Takes effect on the next start (particle buffers and shaders are built for one tier at load).
          text: () => { const v = tierSetting(), next = v === 'auto' ? autoTier() ?? runtime.tier : v; return `Quality   ${v === 'auto' ? `Auto (${next})` : v}${next !== runtime.tier ? '   next start' : ''}`; },
          act: () => this.cycleTier(1),
          adjust: (d) => this.cycleTier(d),
        },
        back,
      ];
    }
  }

  private cycleTier(d: number): void {
    const all = ['auto', 'high', 'medium', 'low'] as const;
    setTierSetting(all[(all.indexOf(tierSetting()) + d + all.length) % all.length]);
    this.music.tick(); this.build();
  }

  private adjustVolume(which: 'music' | 'effects', d: number): void {
    const s = this.music.getSettings();
    const v = Math.round(Math.min(1, Math.max(0, s[which] + d)) * 100) / 100;
    this.music.setSettings({ ...s, [which]: v });
    this.music.tick();
    this.build();
  }

  /** Controls as a table. Actions and keys come from BINDINGS, so the screen cannot drift from input.ts. */
  private controlsTable(w: number, h: number, px: number): void {
    const names: Record<GameAction, string> = { left: 'Move left', right: 'Move right', jump: 'Jump', attack: 'Attack', dash: 'Flare Dash', arc: 'Arc', well: 'Gravity Well', time: 'Time Dilation', nova: 'Nova', interact: 'Interact', pause: 'Pause' };
    const touchUI = this.device() === 'touch';
    const cols = (touchUI ? [0.06, 0.45] : [0.06, 0.4, 0.7]).map((f) => w * f);
    const rows: string[][] = [touchUI ? ['Action', 'Touch'] : ['Action', 'Keyboard', 'Gamepad']];
    for (const a of Object.keys(BINDINGS) as GameAction[]) {
      if (touchUI && a === 'right') continue;
      if (touchUI) rows.push([a === 'left' ? 'Move' : names[a], a === 'left' ? 'drag the left thumb' : a === 'pause' ? '❚❚ top left' : a === 'interact' ? 'Kindle, at a shrine' : `${actionKeys(a, 'touch')} button${a === 'jump' ? ' (hold: higher)' : a === 'nova' ? ' (hold, release)' : ''}`]);
      else rows.push([names[a], actionKeys(a, 'keyboard'), actionKeys(a, 'gamepad')]);
    }
    rows.push(touchUI ? ['Menus', 'tap an item'] : ['Menus', 'Arrows, Enter', 'D-pad, A, B']);
    const short = h < 520; // a phone on its side: no notes, rows sized to the height
    const step = Math.min(px * 2.1, (h * (short ? 0.62 : 0.5)) / rows.length); // rows, then the notes, all above Back
    px = Math.min(px, step * 0.78);
    const top = h * (short ? 0.22 : 0.2);
    rows.forEach((r, i) => {
      r.forEach((cell, c) => this.addLeft(cell, px, cols[c], top + i * step, i === 0 ? 'radiance' : 'flame', i === 0 ? 1 : 0.95));
    });
    const notes = [
      'Hold jump for a higher jump.',
      'Jump on a wall to kick off it; no direction needed. Press again on the next wall to climb.',
      ...(touchUI ? ['Powers appear on the right as you win them.'] : ['Mouse and touch work on every menu.']),
    ];
    if (!short) notes.forEach((n, i) => this.addLeft(n, px * 0.8, cols[0], top + (rows.length + 0.6) * step + i * step * 0.78, 'flame', 0.9));
  }

  /** Like addLabel, but anchored at its left edge (for table columns). */
  private addLeft(text: string, px: number, x: number, y: number, style: FireStyle, alpha: number): FireLabel {
    let l = new FireLabel(text, px, style);
    const si = safeInsets(); x = Math.max(x, si.l + 6); const right = this.w - si.r - this.w * 0.03;
    if (x + l.width > right) { const k = (right - x) / l.width; l.dispose(); l = new FireLabel(text, Math.max(9, Math.floor(px * k)), style); }
    l.alpha = alpha;
    this.ft.add(l, x + l.width / 2, y);
    this.labels.push(l);
    return l;
  }

  private abilityItems(): { title: string; sub: string }[] {
    const rows = this.hooks.abilityRows?.() ?? [];
    return rows.length ? rows : [{ title: 'Nothing won or bought yet', sub: 'Powers are won from bosses; motes buy upgrades at a shrine.' }];
  }

  /** The lists that scroll in a window: the shrine and the Abilities page. */
  private isList(): boolean { return this.screen === 'shrine' || this.screen === 'abilities'; }

  private build(): void {
    this.clear();
    const w = this.w, h = this.h, s = styleForLuminance(this.lum);
    const small = Math.min(w, h * 1.8);
    // The figure stands mid-screen. On wide screens the shrine and pause lists move to a column on the left; on a
    // phone the shrine list stays in the upper half. The scene behind is dimmed under the text (FireText.setDim).
    const side = w > h * 1.2 && (this.isList() || this.screen === 'pause');
    const phoneShrine = !side && (this.isList() || this.screen === 'pause') && h > w; // upper half, clear of the figure
    const cx = side ? Math.max(w * 0.27, 240) : w / 2;
    if (this.screen === 'main') {
      const px = Math.min(168, Math.max(46, w * 0.16), h * 0.2);
      this.addLabel('LUMEN', px, w / 2, h * 0.3, 'radiance', 1); // the name is light itself, whatever the run's text style
    } else {
      const title = { pause: 'PAUSED', controls: 'CONTROLS', settings: 'SETTINGS', shrine: 'SHRINE', confirm: 'START OVER?', abilities: 'ABILITIES' }[this.screen!] ?? '';
      this.addLabel(title, Math.min(72, Math.max(24, small * 0.07), h * 0.09), cx, phoneShrine ? h * 0.08 : h * 0.14, s, 1);
    }
    this.ft.setDim(this.screen === 'main' && w > h ? 0.5 : 0.72, cx / w, 0.45);
    if (this.screen === 'controls') this.controlsTable(w, h, Math.min(24, Math.max(14, w * 0.03)));
    this.items = this.itemsFor(this.screen!);
    this.sel = Math.max(0, Math.min(this.sel, this.items.length - 1));
    const itemPx = Math.min(36, Math.max(16, small * 0.045), h * 0.055);
    const top = this.screen === 'controls' ? (h < 520 ? h * 0.86 : h * 0.9) : this.screen === 'main' ? (h > w ? h * 0.64 : h * 0.5) : phoneShrine ? h * 0.2 : this.isList() ? h * 0.34 : h * 0.4;
    // The shrine's list tightens to fit: on a phone, into the upper half, clear of the figure.
    let spacing = this.isList() ? Math.min(60, Math.max(34, ((phoneShrine ? h * 0.52 : h * 0.93) - top) / this.items.length)) : this.screen === 'main' && h > w ? Math.min(56, h * 0.066) : Math.min(74, Math.max(46, h * 0.085));
    // A list taller than the room it has (the shrine on a phone) shows a window around the selection, with arrows.
    const bottom = this.isList() ? (phoneShrine ? h * 0.52 : h * 0.93) : h * 0.93;
    if (this.screen !== 'shrine') spacing = Math.max(30, Math.min(spacing, (h * 0.9 - top) / this.items.length)); // short screens: tighten
    if (this.isList()) spacing = Math.max(spacing, itemPx * 2.6); // a title and the sentence beneath it
    const fit = this.isList() ? Math.max(3, Math.floor((bottom - top) / spacing)) : this.items.length;
    const first = this.items.length > fit ? Math.max(0, Math.min(this.items.length - fit, this.sel - Math.floor(fit / 2))) : 0;
    const last = this.items.length > fit ? first + fit : this.items.length;
    if (this.items.length > fit) spacing = (bottom - top) / (fit + 0.6);
    const hitH = Math.min(52, spacing - 4);
    if (this.screen === 'shrine') this.addLabel(`${this.hooks.shrine!.motes()} motes`, Math.min(30, Math.max(18, small * 0.04)), cx, phoneShrine ? h * 0.135 : h * 0.23, 'radiance', 1);
    const arrow = (up: boolean, y: number) => {
      this.addLabel(up ? '▲' : '▼', Math.max(14, itemPx * 0.7), cx, y, s, 0.8);
      const b = document.createElement('button'); b.tabIndex = -1; b.setAttribute('aria-label', up ? 'more above' : 'more below');
      b.style.cssText = `position:absolute;left:${cx - 60}px;top:${y - 18}px;width:120px;height:36px;background:none;border:0;padding:0;cursor:pointer;pointer-events:auto;outline:none;touch-action:manipulation;`;
      b.addEventListener('click', () => this.handle(up ? 'up' : 'down'));
      this.root.appendChild(b); this.buttons.push(b);
    };
    if (first > 0) arrow(true, top - spacing * 0.55);
    if (last < this.items.length) arrow(false, top + (last - first) * spacing - spacing * 0.35);
    this.items.forEach((item, i) => {
      if (i < first || i >= last) return;
      const enabled = !item.enabled || item.enabled();
      const y = top + (i - first) * spacing;
      const ty = item.sub ? y - spacing * 0.2 : y; // the title sits above its sentence
      const label = this.addLabel(this.sel === i ? `› ${item.text()} ‹` : item.text(), phoneShrine ? Math.min(itemPx, w / 17) : itemPx, cx, ty, s, enabled ? 1 : 0.62);
      if (item.sub) this.addLabel(item.sub(), Math.max(11, Math.min(itemPx * 0.62, w / 24)), cx, y + spacing * 0.2, 'flame', enabled ? 0.92 : 0.6);
      this.itemLabels[i] = label;
      this.rects[i] = { x: cx, y, w: Math.max(260, label.width + 40), h: hitH };
      const b = document.createElement('button');
      b.tabIndex = 0; b.dataset.i = String(i); // Tab reaches every item (arrows still move the selection)
      b.setAttribute('aria-label', item.text());
      b.disabled = !enabled;
      b.style.cssText = `position:absolute;left:${cx - this.rects[i].w / 2}px;top:${y - hitH / 2}px;width:${this.rects[i].w}px;height:${hitH}px;touch-action:manipulation;background:none;border:0;padding:0;cursor:pointer;pointer-events:auto;outline:none;`;
      // A real mouse only: a tap's synthesized enter would rebuild the list and drop the button before its click.
      b.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse' && this.sel !== i && enabled) { this.sel = i; this.music.tick(); this.build(); } });
      // Keyboard focus only (a tap's focus must not rebuild before its click). Tab onto an item selects it; the list is rebuilt, so focus moves to the new button for the same item.
      b.addEventListener('focus', () => { if (this.sel !== i && enabled && b.matches(':focus-visible')) { this.sel = i; this.music.tick(); this.build(); } });
      b.addEventListener('click', () => { this.sel = i; this.handle('confirm'); }); // Enter and Space never click it: input.ts takes them as menu keys
      this.root.appendChild(b);
      this.buttons.push(b);
      // A volume: − and + beside it, 48 px targets, so a pointer or a touch can turn it down as well as up.
      if (item.adjust && enabled) for (const d of [-1, 1] as const) {
        const pm = document.createElement('button'); pm.tabIndex = -1; pm.textContent = d < 0 ? '−' : '+';
        pm.setAttribute('aria-label', `${d < 0 ? 'Lower' : 'Raise'} ${item.text()}`); pm.dataset.adjust = String(d); pm.dataset.i = String(i);
        const px = Math.min(this.w - 52, Math.max(4, d < 0 ? cx - this.rects[i].w / 2 - 52 : cx + this.rects[i].w / 2 + 4));
        pm.style.cssText = `position:absolute;left:${px}px;top:${y - 24}px;width:48px;height:48px;font:600 28px Georgia,serif;color:#ffd9a0;background:rgba(20,12,6,0.35);border:1px solid rgba(255,190,120,0.45);border-radius:24px;padding:0;cursor:pointer;pointer-events:auto;touch-action:manipulation;`;
        pm.addEventListener('click', () => { this.sel = i; item.adjust!(d); });
        this.root.appendChild(pm); this.buttons.push(pm);
      }
    });
    this.markFocus();
    // DOM focus is the selection (arrows, D-pad, Tab alike); a touch menu takes no focus.
    if (this.device() !== 'touch') this.buttons.find((x) => x.dataset.i === String(this.sel))?.focus({ preventScroll: true });
    this.addHint();
  }

  private addHint(): void {
    const d = this.device();
    const hint = d === 'touch' ? 'Tap to choose' : d === 'gamepad' ? 'D-pad to move, A to select, B to go back' : 'Arrows or W S to move, Enter to select, Esc to go back';
    this.addLabel(hint, Math.max(12, Math.min(18, this.w * 0.03)), this.w / 2, this.h - (this.h < 520 ? 14 : 36), 'flame', 0.9);
  }

  private addLabel(text: string, px: number, x: number, y: number, style: FireStyle, alpha: number): FireLabel {
    let l = new FireLabel(text, px, style);
    const si = safeInsets(), avail = (this.w - si.l - si.r) * 0.94; // inside the notch and the rounded corners
    if (l.width > avail) { const k = avail / l.width; l.dispose?.(); l = new FireLabel(text, Math.max(10, Math.floor(px * k)), style); } // fit a phone's width
    l.alpha = alpha;
    this.ft.add(l, safeX(x, l.width, this.w), y);
    this.labels.push(l);
    return l;
  }

  /** Focus lives on the item label: the selected item burns brighter. */
  private markFocus(): void {
    this.itemLabels.forEach((l, i) => { l.focus = i === this.sel ? 1 : 0; });
    this.buttons.forEach((b) => { if (b.dataset.i === String(this.sel)) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
  }

  private clear(): void {
    this.ft.setDim(0);
    for (const l of this.labels) this.ft.remove(l);
    this.labels = [];
    this.itemLabels = [];
    this.buttons.forEach((b) => b.remove());
    this.buttons = [];
    this.rects = [];
  }
}
