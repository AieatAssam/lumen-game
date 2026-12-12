// Keyboard and gamepad. Bindings live in one table: the controls screen reads it, so it cannot drift from the code.
// Touch (src/ui/touch.ts) feeds the same sample and press queue.
export interface RawInput { move: number; jump: boolean; attack: boolean; dash: boolean; arc?: boolean; well?: boolean; time?: boolean; nova?: boolean;
  /** Pressed afresh since the last sample (a release and re-press between two ticks is still a press). */
  again?: { jump?: boolean; attack?: boolean; dash?: boolean; arc?: boolean; well?: boolean; time?: boolean } }

export type GameAction = 'left' | 'right' | 'jump' | 'attack' | 'dash' | 'arc' | 'well' | 'time' | 'nova' | 'interact' | 'pause';
export type MenuAction = 'up' | 'down' | 'left' | 'right' | 'confirm' | 'back';
export type Device = 'keyboard' | 'gamepad' | 'touch';

/** Standard gamepad mapping: 0 A, 1 B, 2 X, 4 LB, 5 RB, 6 LT, 7 RT, 9 Start, 12-15 d-pad up/down/left/right. */
export const BINDINGS: Record<GameAction, { keys: string[]; pad: number[]; name: string }> = {
  left: { keys: ['ArrowLeft', 'KeyA'], pad: [14], name: 'Move left' },
  right: { keys: ['ArrowRight', 'KeyD'], pad: [15], name: 'Move right' },
  jump: { keys: ['Space', 'ArrowUp', 'KeyW', 'KeyZ', 'KeyK'], pad: [0], name: 'Jump (hold for higher; on a wall, jump alone kicks off it)' },
  attack: { keys: ['KeyJ', 'KeyX'], pad: [2], name: 'Attack (light pulse in the facing direction)' },
  dash: { keys: ['ShiftLeft', 'KeyC', 'ShiftRight', 'KeyL'], pad: [5, 7], name: 'Flare Dash (invulnerable streak through enemies)' },
  arc: { keys: ['KeyQ', 'KeyV', 'KeyI'], pad: [1, 4], name: 'Arc (chain lightning to the nearest enemies)' },
  well: { keys: ['KeyF', 'KeyB', 'KeyO'], pad: [6], name: 'Gravity Well (pulls enemies in, then detonates; held foes pass Arc between them)' },
  time: { keys: ['KeyT', 'KeyG', 'KeyU'], pad: [11, 12], name: 'Time Dilation (the world slows; you do not; upgraded, your afterimages strike)' },
  nova: { keys: ['KeyR', 'KeyN'], pad: [10, 13], name: 'Nova (hold to gather light, release to burst across the screen)' },
  interact: { keys: ['KeyE'], pad: [3], name: 'Interact (at a shrine)' },
  pause: { keys: ['Escape'], pad: [9], name: 'Pause' },
};

const PAD_MENU: Record<number, MenuAction> = { 12: 'up', 13: 'down', 14: 'left', 15: 'right', 0: 'confirm', 1: 'back', 9: 'back' };
const PAD_TRACK = [...new Set([...Object.keys(PAD_MENU).map(Number), ...BINDINGS.pause.pad])];
/** The left stick's dead zone: past it the hero moves and the gamepad becomes the device in use. */
const STICK_DEAD = 0.25;
const KEY_MENU: Record<string, MenuAction> = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left',
  ArrowRight: 'right', KeyD: 'right', Enter: 'confirm', Space: 'confirm', Escape: 'back',
};
const GAME_KEYS = new Set(Object.values(BINDINGS).flatMap((b) => b.keys));

/** One press, read once by whoever owns input that frame: a menu takes `menu` (B or Esc is back there), play takes `pause` (Start or Esc only). */
export interface Press { menu?: MenuAction; pause: boolean }

/** Display name for a KeyboardEvent.code. */
export function keyName(code: string): string {
  const named: Record<string, string> = {
    Space: 'Space', Escape: 'Esc', ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓', Enter: 'Enter', ShiftLeft: 'Shift', ShiftRight: 'Right Shift',
  };
  return named[code] ?? code.replace(/^Key/, '').replace(/^Digit/, '');
}

const PAD_NAMES: Record<number, string> = { 0: 'A', 1: 'B', 2: 'X', 3: 'Y', 4: 'LB', 5: 'RB', 6: 'LT', 7: 'RT', 9: 'Start', 10: 'LS (left stick click)', 11: 'RS (right stick click)', 12: 'D-pad up', 13: 'D-pad down', 14: 'D-pad left', 15: 'D-pad right' };
export function padName(i: number): string { return PAD_NAMES[i] ?? `button ${i}`; }

/** What LiveInput needs from the touch controls (kept as an interface: this module stays DOM-free for the checks). */
export interface TouchSource { move: number; isHeld(a: GameAction): boolean; tappedNow?(a: GameAction): boolean; sampled(): void; takePause(): boolean; clear(): void }

/** The first connected controller in any slot (one unplugged from slot 0 leaves the other at index 1). */
export function activePad(): Gamepad | null {
  let pads: (Gamepad | null)[] = [];
  try { pads = navigator.getGamepads?.() ?? []; } catch { /* an embed that denies the gamepad permission throws: keyboard and touch still play */ }
  for (const p of pads) if (p?.connected) return p;
  return null;
}

export class LiveInput {
  touch: TouchSource | null = null;
  private readonly down = new Set<string>();
  private readonly fresh = new Set<string>();
  private readonly padPrev = new Map<number, boolean>();
  private readonly anyPrev: boolean[] = [];
  /** The pad padPrev and anyPrev describe. */
  private padIndex = -1;
  /** Last device the player touched. Prompts show that device's keys or buttons. */
  device: Device = 'keyboard';
  private queue: Press[] = [];
  /** Keys pressed since the last sample: a tap released between two simulation ticks still counts once. */
  private readonly tapped = new Set<string>();

  constructor() {
    // Any touch anywhere (a hybrid laptop's screen, the title's items) makes touch the device in use, before its click.
    addEventListener('pointerdown', (e) => { if (e.pointerType === 'touch') this.device = 'touch'; }, { capture: true });
    addEventListener('keydown', (e) => {
      this.device = 'keyboard';
      if (GAME_KEYS.has(e.code) || KEY_MENU[e.code]) e.preventDefault(); // no page scroll on Space or arrows
      if (e.repeat) return;
      // A fresh press of an action only if none of its other keys was already down (W under a held Space is no press).
      if (!Object.values(BINDINGS).some((b) => b.keys.includes(e.code) && b.keys.some((k) => k !== e.code && this.down.has(k)))) this.fresh.add(e.code);
      this.down.add(e.code); this.tapped.add(e.code);
      this.queue.push({ menu: KEY_MENU[e.code], pause: BINDINGS.pause.keys.includes(e.code) });
    });
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => { this.onBlur?.(); this.clear(); });
    // A pad pulled out: only its own state goes. A charge held on it is cancelled (it can never be released); held
    // keys and touches stay, and its cached buttons are forgotten so a press after a reconnect is a fresh edge.
    addEventListener('gamepaddisconnected', (e) => {
      if (e.gamepad.index !== this.padIndex) return; // a spare pad: the one in use keeps its edges
      const still = BINDINGS.nova.keys.some((k) => this.down.has(k)) || !!this.touch?.isHeld('nova'); // the keyboard or touch holds it too: the charge goes on
      if (!still && BINDINGS.nova.pad.some((b) => this.anyPrev[b])) this.onBlur?.(); // it left holding Nova's button (a charge on it can never be released): cancel, whatever device moved last; any other button held there leaves a keyboard charge alone
      this.padPrev.clear(); this.anyPrev.length = 0; this.padIndex = -1;
    });
  }

  /** Every gamepad button-down edge (sound tries to start on it: some browsers allow that, others do not). */
  onPadEdge?: () => void;
  /** Called as focus or a controller is lost, before held input is forgotten (a held charge must not read that as a release). */
  onBlur?: () => void;
  /** Forget everything held or queued (focus lost, tab hidden). */
  clear(): void { this.down.clear(); this.tapped.clear(); this.fresh.clear(); this.queue = []; this.touch?.clear(); }

  /** Held game actions, read each simulation tick. */
  sample(): RawInput {
    const pad = activePad();
    const t = this.touch;
    const held = (a: GameAction) => !!t?.isHeld(a) || BINDINGS[a].keys.some((k) => this.down.has(k) || this.tapped.has(k)) || (!!pad && BINDINGS[a].pad.some((b) => !!pad.buttons[b]?.pressed));
    let move = (held('left') ? -1 : 0) + (held('right') ? 1 : 0);
    if (t && t.move !== 0) move = t.move;
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > STICK_DEAD) move = Math.abs(ax) > Math.abs(move) ? Math.sign(ax) * Math.min(1, Math.abs(ax)) : move;
    }
    const again = (a: GameAction) => BINDINGS[a].keys.some((k) => this.fresh.has(k)) || !!t?.tappedNow?.(a);
    const r = { again: { jump: again('jump'), attack: again('attack'), dash: again('dash'), arc: again('arc'), well: again('well'), time: again('time') }, move, jump: held('jump'), attack: held('attack'), dash: held('dash'), arc: held('arc'), well: held('well'), time: held('time'), nova: held('nova') };
    this.tapped.clear(); this.fresh.clear(); t?.sampled();
    return r;
  }

  /** Presses since the last call (keyboard events and gamepad edges), in order. Also records the device in use. */
  presses(): Press[] {
    const pad = activePad();
    if (pad) {
      if (pad.index !== this.padIndex) { this.padPrev.clear(); this.anyPrev.length = 0; this.padIndex = pad.index; }
      for (const b of PAD_TRACK) {
        const now = !!pad.buttons[b]?.pressed;
        if (now && !this.padPrev.get(b)) this.queue.push({ menu: PAD_MENU[b], pause: BINDINGS.pause.pad.includes(b) });
        this.padPrev.set(b, now);
      }
      // Sound tries to start on any button's down edge, game buttons included (not only the menu's).
      let edge = false;
      pad.buttons.forEach((b, i) => { const now = !!b?.pressed; if (now && !this.anyPrev[i]) edge = true; this.anyPrev[i] = now; });
      if (edge) this.onPadEdge?.();
      if (pad.buttons.some((b) => b?.pressed) || Math.abs(pad.axes[0] ?? 0) > STICK_DEAD) this.device = 'gamepad'; // the stick moving the hero selects the pad
    }
    if (this.touch?.takePause()) this.queue.push({ pause: true });
    const out = this.queue; this.queue = [];
    return out;
  }

}

/** Scripted input for `?demo=`: each step lasts until `to` seconds of simulation time. Deterministic per tick. */
export interface DemoStep { to: number; move: number; jump?: boolean; attack?: boolean; dash?: boolean }
/** Crawlers a demo places: x positions (the test level's own crawlers are left out of demos). */
export const DEMOS: Record<string, { startX: number; steps: DemoStep[]; crawlers?: number[] }> = {
  // Gait review: a walk, a start into a full run, a stop, a turn back.
  gait: { startX: -20, steps: [{ to: 1.6, move: 0.4 }, { to: 3.4, move: 1 }, { to: 4.0, move: 0 }, { to: 5.2, move: -1 }, { to: 6, move: 0 }] },
  'run-jump': {
    startX: 0,
    steps: [{ to: 0.95, move: 1 }, { to: 1.3, move: 1, jump: true }, { to: 4.5, move: 1 }, { to: 5, move: 0 }],
  },
  ledge: {
    startX: 88,
    steps: [{ to: 2.72, move: 1 }, { to: 2.87, move: 1, jump: true }, { to: 4.5, move: 1 }, { to: 5, move: 0 }],
  },
  attack: {
    startX: 0,
    steps: [{ to: 1.0, move: 1 }, { to: 1.4, move: 0 }, { to: 1.45, move: 0, attack: true }, { to: 1.8, move: 0 }, { to: 1.85, move: 0, attack: true }, { to: 2.3, move: 0 }, { to: 2.35, move: 0, attack: true }, { to: 3.0, move: 0 }],
  },
  // Combat demos stand on flat ground near x 20 with their own crawlers.
  crawl: { startX: 20, crawlers: [33], steps: [{ to: 8, move: 0 }] },
  fight: { // strike into the telegraph (stagger), take the lunge (hurt), finish it during its recovery (death)
    startX: 20, crawlers: [27.5],
    steps: [{ to: 2.65, move: 0 }, { to: 2.95, move: 1 }, { to: 3.0, move: 0, attack: true }, { to: 4.6, move: 0 },
      { to: 4.65, move: 0, attack: true }, { to: 5.1, move: 0 }, { to: 5.35, move: 1 }, { to: 5.4, move: 0, attack: true }, { to: 7.5, move: 0 }],
  },
  brawl: { startX: 20, crawlers: [16.5, 18.5, 22, 24], steps: [{ to: 2.0, move: 0 }, { to: 2.05, move: 0, attack: true }, { to: 8, move: 0 }] }, // frame-time check: four on screen
  dash: {
    startX: 36, crawlers: [39.5, 43.5],
    steps: [{ to: 0.6, move: 0 }, { to: 0.65, move: 1, dash: true }, { to: 1.6, move: 0 }, { to: 1.65, move: 1, dash: true }, { to: 3.5, move: 0 }],
  },
  boss: { startX: 1259, steps: [] },
  motes: { startX: -12, crawlers: [22, 36], steps: [] }, // relights the start brazier, gathers tutorial motes and two crawlers' drops (agent in main.ts) // the boss fight, played by the rule-based agent (bossAgent.ts)
  // Up the tutorial shaft pressing jump alone after the first leap: no direction held (direction-free wall jumps).
  'wall-free': { startX: 55, steps: [{ to: 3.45, move: 1 }, { to: 3.55, move: 1, jump: true }, { to: 3.75, move: 0 }, { to: 3.87, move: 0, jump: true }, { to: 4.17, move: 0 }, { to: 4.29, move: 0, jump: true }, { to: 4.59, move: 0 }, { to: 4.71, move: 0, jump: true }, { to: 5.01, move: 0 }, { to: 5.13, move: 0, jump: true }, { to: 5.43, move: 0 }, { to: 5.55, move: 0, jump: true }, { to: 5.85, move: 0 }, { to: 5.97, move: 0, jump: true }, { to: 6.27, move: 0 }, { to: 6.39, move: 0, jump: true }, { to: 6.69, move: 0 }, { to: 6.81, move: 0, jump: true }, { to: 7.11, move: 0 }, { to: 7.23, move: 0, jump: true }, { to: 7.53, move: 0 }, { to: 7.65, move: 0, jump: true }, { to: 7.95, move: 0 }] },
  run: { startX: 0, steps: [{ to: 60, move: 1 }] }, // hold right: with ?at=, runs across streamed chunks
  wall: {
    startX: 55,
    steps: [{ to: 3.45, move: 1 }, { to: 3.55, move: 1, jump: true }, { to: 4.05, move: 1 }, { to: 4.15, move: 1, jump: true }, { to: 6.3, move: -1 }, { to: 7.5, move: 0 }],
  },
};

export function demoInput(name: string, time: number): RawInput {
  const d = DEMOS[name];
  if (!d) return { move: 0, jump: false, attack: false, dash: false };
  const step = d.steps.find((s) => time < s.to);
  if (!step) return { move: 0, jump: false, attack: false, dash: false };
  return { move: step.move, jump: !!step.jump, attack: !!step.attack, dash: !!step.dash };
}
