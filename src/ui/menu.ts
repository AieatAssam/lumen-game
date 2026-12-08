import { FireText, FireLabel, styleForLuminance, type FireStyle } from './fireText';
import { autoTier, runtime, setTierSetting, tierSetting } from '../render/quality';
import { BINDINGS, keyName, padName, type GameAction, type MenuAction, type Device } from '../game/input';
import type { Music } from '../audio/music';
import type { ShrineRow } from '../game/upgrades';

// Menus over the live scene. Layout is fire text in WebGL; transparent <button>s sit on the same rectangles,
// so mouse and touch work and screen readers see real controls. Keyboard and gamepad go through handle().

export type Screen = 'main' | 'pause' | 'controls' | 'settings' | 'shrine';
interface Item { text: () => string; act: () => void; enabled?: () => boolean; adjust?: (d: number) => void }
/** Shrine hooks: the upgrade rows, the mote count, and a purchase (the menu rebuilds after it). */
export interface ShrineHooks { rows(): ShrineRow[]; motes(): number; buy(id: string): void }
export interface MenuHooks { newGame(): void; newGamePlus?(): void; canNewGamePlus?(): boolean; continueGame(): void; canContinue(): boolean; resume(): void; quit(): void; shrine?: ShrineHooks }


/** Text for a game action on the given device, e.g. "Space" or "A". */
export function actionKeys(a: GameAction, device: Device): string {
  const b = BINDINGS[a];
  return device === 'keyboard' ? b.keys.slice(0, 2).map(keyName).join(' / ') : b.pad.slice(0, 1).map(padName).join(' / ');
}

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
    addEventListener('keydown', (e) => this.onKey(e));
  }

  get open(): boolean { return this.screen !== null; }

  show(s: Screen): void { this.stack = []; this.screen = s; this.sel = 0; this.build(); }
  close(): void { this.screen = null; this.clear(); }

  private go(s: Screen): void { this.stack.push(this.screen!); this.screen = s; this.sel = 0; this.build(); }
  private back(): void { const prev = this.stack.pop(); if (prev) { this.screen = prev; this.sel = 0; this.build(); } }

  setLuminance(l: number): void { this.lum = l; if (this.open) this.build(); }
  resize(w: number, h: number): void { this.w = w; this.h = h; if (this.open) this.build(); }

  private onKey(e: KeyboardEvent): void {
    if (!this.open) return;
    const map: Record<string, MenuAction> = {
      ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
      ArrowRight: 'right', KeyD: 'right', Enter: 'confirm', Space: 'confirm', Escape: 'back',
    };
    const a = map[e.code];
    if (!a) return;
    e.preventDefault();
    this.handle(a);
  }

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
        else if (this.screen === 'pause' || this.screen === 'shrine') this.hooks.resume();
        return;
    }
  }

  private itemsFor(screen: Screen): Item[] {
    const s = this.music.getSettings();
    const back: Item = { text: () => 'Back', act: () => this.back() };
    switch (screen) {
      case 'main': return [
        { text: () => 'New Game', act: () => this.hooks.newGame() },
        { text: () => 'Continue', enabled: () => this.hooks.canContinue(), act: () => this.hooks.continueGame() },
        ...(this.hooks.canNewGamePlus?.() ? [{ text: () => 'New Game Plus', act: () => this.hooks.newGamePlus?.() }] : []),
        { text: () => 'Controls', act: () => this.go('controls') },
        { text: () => 'Settings', act: () => this.go('settings') },
      ];
      case 'pause': return [
        { text: () => 'Resume', act: () => this.hooks.resume() },
        { text: () => 'Controls', act: () => this.go('controls') },
        { text: () => 'Settings', act: () => this.go('settings') },
        { text: () => 'Quit to menu', act: () => this.hooks.quit() },
      ];
      case 'controls': return [back];
      case 'shrine': {
        const sh = this.hooks.shrine!;
        return [
          ...sh.rows().map((r): Item => ({ text: () => r.text, enabled: () => r.buyable, act: () => { sh.buy(r.id); this.build(); } })),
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
    const cols = [0.06, 0.4, 0.7].map((f) => w * f);
    const rows: string[][] = [['Action', 'Keyboard', 'Gamepad']];
    for (const a of Object.keys(BINDINGS) as GameAction[]) {
      rows.push([names[a], actionKeys(a, 'keyboard'), actionKeys(a, 'gamepad')]);
    }
    rows.push(['Menus', 'Arrows, Enter', 'D-pad, A, B']);
    const step = Math.min(px * 2.1, (h * 0.5) / rows.length); // rows, then the notes, all above Back
    const top = h * 0.2;
    rows.forEach((r, i) => {
      r.forEach((cell, c) => this.addLeft(cell, px, cols[c], top + i * step, i === 0 ? 'radiance' : 'flame', i === 0 ? 1 : 0.95));
    });
    const notes = [
      'Hold jump for a higher jump.',
      'Jump on a wall to kick off it; no direction needed. Press again on the next wall to climb.',
      'Mouse and touch work on every menu.',
      'Touch controls come later.',
    ];
    notes.forEach((n, i) => this.addLeft(n, px * 0.8, cols[0], top + (rows.length + 0.6) * step + i * step * 0.78, 'flame', 0.9));
  }

  /** Like addLabel, but anchored at its left edge (for table columns). */
  private addLeft(text: string, px: number, x: number, y: number, style: FireStyle, alpha: number): FireLabel {
    const l = new FireLabel(text, px, style);
    l.alpha = alpha;
    this.ft.add(l, x + l.width / 2, y);
    this.labels.push(l);
    return l;
  }

  private build(): void {
    this.clear();
    const w = this.w, h = this.h, s = styleForLuminance(this.lum);
    const small = Math.min(w, h * 1.8);
    // The figure stands mid-screen. On wide screens the shrine and pause lists move to a column on the left; on a
    // phone the shrine list stays in the upper half. The scene behind is dimmed under the text (FireText.setDim).
    const side = w > h * 1.2 && (this.screen === 'shrine' || this.screen === 'pause');
    const phoneShrine = !side && (this.screen === 'shrine' || this.screen === 'pause') && h > w; // upper half, clear of the figure
    const cx = side ? Math.max(w * 0.27, 240) : w / 2;
    if (this.screen === 'main') {
      const px = Math.min(168, Math.max(46, w * 0.16));
      this.addLabel('LUMEN', px, w / 2, h * 0.3, s, 1);
    } else {
      const title = { pause: 'PAUSED', controls: 'CONTROLS', settings: 'SETTINGS', shrine: 'SHRINE' }[this.screen!] ?? '';
      this.addLabel(title, Math.min(72, Math.max(28, small * 0.07)), cx, phoneShrine ? h * 0.08 : h * 0.14, s, 1);
    }
    this.ft.setDim(this.screen === 'main' && w > h ? 0.5 : 0.72, cx / w, 0.45);
    if (this.screen === 'controls') this.controlsTable(w, h, Math.min(24, Math.max(14, w * 0.03)));
    this.items = this.itemsFor(this.screen!);
    this.sel = Math.max(0, Math.min(this.sel, this.items.length - 1));
    const itemPx = Math.min(36, Math.max(20, small * 0.045));
    const top = this.screen === 'controls' ? h * 0.9 : this.screen === 'main' ? (h > w ? h * 0.64 : h * 0.5) : phoneShrine ? h * 0.2 : this.screen === 'shrine' ? h * 0.34 : h * 0.4;
    // The shrine's list tightens to fit: on a phone, into the upper half, clear of the figure.
    const spacing = this.screen === 'shrine' ? Math.min(60, Math.max(34, ((phoneShrine ? h * 0.52 : h * 0.93) - top) / this.items.length)) : this.screen === 'main' && h > w ? Math.min(56, h * 0.066) : Math.min(74, Math.max(46, h * 0.085));
    if (this.screen === 'shrine') this.addLabel(`${this.hooks.shrine!.motes()} motes`, Math.min(30, Math.max(18, small * 0.04)), cx, phoneShrine ? h * 0.135 : h * 0.23, 'radiance', 1);
    this.items.forEach((item, i) => {
      const enabled = !item.enabled || item.enabled();
      const y = top + i * spacing;
      const label = this.addLabel(this.sel === i ? `› ${item.text()} ‹` : item.text(), phoneShrine ? Math.min(itemPx, w / 17) : itemPx, cx, y, s, enabled ? 1 : 0.62);
      this.itemLabels[i] = label;
      this.rects[i] = { x: cx, y, w: Math.max(260, label.width + 40), h: 52 };
      const b = document.createElement('button');
      b.tabIndex = -1;
      b.setAttribute('aria-label', item.text());
      b.disabled = !enabled;
      b.style.cssText = `position:absolute;left:${cx - this.rects[i].w / 2}px;top:${y - 26}px;width:${this.rects[i].w}px;height:52px;background:none;border:0;padding:0;cursor:pointer;pointer-events:auto;outline:none;`;
      b.addEventListener('mouseenter', () => { if (this.sel !== i && enabled) { this.sel = i; this.music.tick(); this.build(); } });
      b.addEventListener('click', () => { this.sel = i; this.handle('confirm'); });
      this.root.appendChild(b);
      this.buttons.push(b);
    });
    this.markFocus();
    this.addHint();
  }

  private addHint(): void {
    const hint = this.device() === 'gamepad' ? 'D-pad to move, A to select, B to go back' : 'Arrows or W S to move, Enter to select, Esc to go back';
    this.addLabel(hint, Math.max(13, Math.min(18, this.w * 0.03)), this.w / 2, this.h - 36, 'flame', 0.9);
  }

  private addLabel(text: string, px: number, x: number, y: number, style: FireStyle, alpha: number): FireLabel {
    const l = new FireLabel(text, px, style);
    l.alpha = alpha;
    this.ft.add(l, x, y);
    this.labels.push(l);
    return l;
  }

  /** Focus lives on the item label: the selected item burns brighter. */
  private markFocus(): void {
    this.itemLabels.forEach((l, i) => { l.focus = i === this.sel ? 1 : 0; });
    this.buttons.forEach((b, i) => { if (i === this.sel) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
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
