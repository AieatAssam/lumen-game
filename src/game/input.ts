// Keyboard and gamepad, sampled once per simulation tick. Touch arrives in Milestone 6.
export interface RawInput { move: number; jump: boolean }

export class LiveInput {
  private readonly down = new Set<string>();
  constructor() {
    addEventListener('keydown', (e) => this.down.add(e.code));
    addEventListener('keyup', (e) => this.down.delete(e.code));
    addEventListener('blur', () => this.down.clear());
  }

  sample(): RawInput {
    let move = 0;
    if (this.down.has('ArrowLeft') || this.down.has('KeyA')) move -= 1;
    if (this.down.has('ArrowRight') || this.down.has('KeyD')) move += 1;
    let jump = ['Space', 'ArrowUp', 'KeyW', 'KeyZ', 'KeyK'].some((k) => this.down.has(k));
    const pad = navigator.getGamepads?.()[0];
    if (pad) {
      const ax = pad.axes[0] ?? 0;
      if (Math.abs(ax) > 0.25) move = Math.abs(ax) > Math.abs(move) ? Math.sign(ax) * Math.min(1, Math.abs(ax)) : move;
      if (pad.buttons[14]?.pressed) move = -1;
      if (pad.buttons[15]?.pressed) move = 1;
      jump = jump || !!pad.buttons[0]?.pressed;
    }
    return { move, jump };
  }
}

/** Scripted input for `?demo=`: each step lasts until `to` seconds of simulation time. Deterministic per tick. */
export interface DemoStep { to: number; move: number; jump?: boolean }
export const DEMOS: Record<string, { startX: number; steps: DemoStep[] }> = {
  'run-jump': {
    startX: 0,
    steps: [{ to: 0.95, move: 1 }, { to: 1.3, move: 1, jump: true }, { to: 4.5, move: 1 }, { to: 5, move: 0 }],
  },
  ledge: {
    startX: 88,
    steps: [{ to: 2.72, move: 1 }, { to: 2.87, move: 1, jump: true }, { to: 4.5, move: 1 }, { to: 5, move: 0 }],
  },
  wall: {
    startX: 55,
    steps: [{ to: 3.45, move: 1 }, { to: 3.55, move: 1, jump: true }, { to: 4.05, move: 1 }, { to: 4.15, move: 1, jump: true }, { to: 6.3, move: -1 }, { to: 7.5, move: 0 }],
  },
};

export function demoInput(name: string, time: number): RawInput {
  const d = DEMOS[name];
  if (!d) return { move: 0, jump: false };
  const step = d.steps.find((s) => time < s.to);
  if (!step) return { move: 0, jump: false };
  return { move: step.move, jump: !!step.jump };
}
