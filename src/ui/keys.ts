// Key, button and touch names for a game action, by device. Pure (no DOM).
import { BINDINGS, keyName, padName, type GameAction, type Device } from '../game/input.ts';

const TOUCH_NAMES: Record<GameAction, string> = { left: 'Left thumb, drag left', right: 'drag right', jump: 'Jump', attack: 'Strike', dash: 'Dash', arc: 'Arc', well: 'Well', time: 'Time', nova: 'Nova', interact: 'Kindle', pause: 'the ❚❚ button' };
/** Text for a game action on the given device, e.g. "Space" or "A". */
export function actionKeys(a: GameAction, device: Device): string {
  const b = BINDINGS[a];
  if (device === 'touch') return TOUCH_NAMES[a];
  if (device === 'gamepad' && (a === 'left' || a === 'right')) return `Left stick / ${padName(b.pad[0])}`; // movement reads the stick as well as the D-pad
  return device === 'keyboard' ? b.keys.slice(0, 2).map(keyName).join(' / ') : b.pad.slice(0, 1).map(padName).join(' / ');
}
