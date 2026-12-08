import { FireText, FireLabel, styleForLuminance, type FireStyle } from './fireText';
import { BINDINGS, keyName, padName, type GameAction, type MenuAction, type Device } from '../game/input';
import type { Music } from '../audio/music';

// Menus over the live scene. Layout is fire text in WebGL; transparent <button>s sit on the same rectangles,
// so mouse and touch work and screen readers see real controls. Keyboard and gamepad go through handle().

export type Screen = 'main' | 'pause' | 'controls' | 'settings';
interface Item { text: () => string; act: () => void; enabled?: () => boolean; adjust?: (d: number) => void }
export interface MenuHooks { newGame(): void; resume(): void; quit(): void }

export const SAVE_FLAG = 'lumen.save';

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
        else if (this.screen === 'pause') this.hooks.resume();
        return;
    }
  }

  private itemsFor(screen: Screen): Item[] {
    const s = this.music.getSettings();
    const back: Item = { text: () => 'Back', act: () => this.back() };
    switch (screen) {
      case 'main': return [
        { text: () => 'New Game', act: () => this.hooks.newGame() },
        { text: () => 'Continue', enabled: () => localStorage.getItem(SAVE_FLAG) === '1', act: () => this.hooks.newGame() },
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
        back,
      ];
    }
  }

  private adjustVolume(which: 'music' | 'effects', d: number): void {
    const s = this.music.getSettings();
    const v = Math.round(Math.min(1, Math.max(0, s[which] + d)) * 100) / 100;
    this.music.setSettings({ ...s, [which]: v });
    this.music.tick();
    this.build();
  }

  /** Lines of the controls screen, read from BINDINGS so it cannot drift from input.ts. */
  private controlLines(): string[] {
    const rows = (Object.keys(BINDINGS) as GameAction[]).map((a) =>
      `${BINDINGS[a].name}:   keyboard ${actionKeys(a, 'keyboard')}   gamepad ${actionKeys(a, 'gamepad')}`);
    return [
      ...rows,
      'Menus: arrows or WASD, Enter or Space, mouse or touch. Gamepad: d-pad, A selects, B goes back.',
      'Hold jump for a higher jump. Jump while sliding down a wall to wall-jump.',
      'Touch controls come later.',
    ];
  }

  private build(): void {
    this.clear();
    const w = this.w, h = this.h, s = styleForLuminance(this.lum);
    const small = Math.min(w, h * 1.8);
    if (this.screen === 'main') {
      const px = Math.min(168, Math.max(46, w * 0.16));
      this.addLabel('LUMEN', px, w / 2, h * 0.3, s, 1);
    } else {
      const title = { pause: 'PAUSED', controls: 'CONTROLS', settings: 'SETTINGS' }[this.screen!] ?? '';
      this.addLabel(title, Math.min(72, Math.max(28, small * 0.07)), w / 2, h * 0.14, s, 1);
    }
    if (this.screen === 'controls') {
      const px = Math.min(24, Math.max(15, w * 0.04));
      this.controlLines().forEach((line, i) => this.addLabel(line, px, w / 2, h * 0.26 + i * px * 2.1, 'flame', 0.95));
    }
    this.items = this.itemsFor(this.screen!);
    this.sel = Math.max(0, Math.min(this.sel, this.items.length - 1));
    const spacing = Math.min(74, Math.max(46, h * 0.085));
    const itemPx = Math.min(36, Math.max(20, small * 0.045));
    const top = this.screen === 'controls' ? h * 0.8 : this.screen === 'main' ? h * 0.5 : h * 0.4;
    this.items.forEach((item, i) => {
      const enabled = !item.enabled || item.enabled();
      const y = top + i * spacing;
      const label = this.addLabel(this.sel === i ? `› ${item.text()} ‹` : item.text(), itemPx, w / 2, y, s, enabled ? 1 : 0.35);
      this.itemLabels[i] = label;
      this.rects[i] = { x: w / 2, y, w: Math.max(260, label.width + 40), h: 52 };
      const b = document.createElement('button');
      b.tabIndex = -1;
      b.setAttribute('aria-label', item.text());
      b.disabled = !enabled;
      b.style.cssText = `position:absolute;left:${w / 2 - this.rects[i].w / 2}px;top:${y - 26}px;width:${this.rects[i].w}px;height:52px;background:none;border:0;padding:0;cursor:pointer;pointer-events:auto;outline:none;`;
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
    this.addLabel(hint, Math.max(13, Math.min(18, this.w * 0.03)), this.w / 2, this.h - 36, 'ember', 0.7);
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
    for (const l of this.labels) this.ft.remove(l);
    this.labels = [];
    this.itemLabels = [];
    this.buttons.forEach((b) => b.remove());
    this.buttons = [];
    this.rects = [];
  }
}
