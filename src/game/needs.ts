// What each boss phase requires of the player: one table read by the fight prompt (ui/prompts.ts), the boss's cue and
// the naive playtest agent, so what the game says and what the fight needs cannot drift apart. Erasable TypeScript.
import type { GameAction } from './input';
import { geodeHeartY, GEODE, type GeodeState } from './geode.ts';
import { hitTempest, type TempestState } from './tempest.ts';
import { COMBAT } from './combat.ts';
import { CHAR_FOOT } from './controller.ts';
import type { HeartState } from './heart.ts';
/** Would a swing from the ground, under it, land (the game's own hit test, on a copy, a negligible amount)? */
/** A grounded swing's height above the floor, as game.ts swings it (the body's centre, CHAR_FOOT over the feet, + 0.2). */
export const SWING_Y = CHAR_FOOT + 0.2;
const groundSwing = (s: TempestState): boolean => hitTempest({ ...s, lastStrike: -2, recent: [], open: undefined }, s.x - COMBAT.attackRange, s.x + COMBAT.attackRange, SWING_Y, 1e-9, -1) > 0;

export interface Need { id: string; act: GameAction; /** A second action the prompt names ({key2}). */ also?: GameAction; /** The prompt; {key} is the action's keys. */ say: string }
type S = { mode: string; phase?: number };

/** Whether the boss is in a phase only a Gravity Well ends (the Well's auto-aim): read from its state, never from
 * which prompt line happens to show. */
export function wellWanted(biome: string, s: S): boolean {
  return (biome === 'peaks' && (s.mode === 'soarTele' || s.mode === 'soar' || s.mode === 'soarBolt')) || (biome === 'core' && s.mode === 'drift');
}

export function bossNeed(biome: string, s: S, novaHeld = false): Need | null {
  const m = s.mode;
  switch (biome) {
    case 'forest':
      if (m === 'recover' || m === 'stagger') return { id: 'warden-core', act: 'attack', say: 'Its core glows open:   {key}   strike it now' };
      return null;
    case 'city':
      if (m === 'fenceTele' || m === 'fence') return { id: 'undertow-fence', act: 'dash', say: 'The arms close in, too tall to jump:   {key}   Flare Dash through one' };
      if (m === 'stuck' || m === 'surface' || m === 'stagger') return { id: 'undertow-core', act: 'attack', say: 'Its glowing core is open:   {key}   strike it' };
      return null;
    case 'caverns':
      if (m === 'chargeTele' || m === 'charge') return { id: 'geode-charge', act: 'dash', say: 'It charges, too tall to jump:   {key}   Flare Dash through it' };
      if ((m === 'stunned' || m === 'sing' || m === 'stagger') && geodeHeartY(s as GeodeState) >= GEODE.heartHigh) return { id: 'geode-high', act: 'arc', say: 'Its heart opens high on its back, out of a swing\'s reach:   {key}   Arc reaches it' };
      if (m === 'stunned' || m === 'stagger') return { id: 'geode-low', act: 'attack', say: 'Stunned, its heart hangs low:   {key}   strike it' };
      return null;
    case 'peaks':
      if (m === 'diveTele' || m === 'dive') return { id: 'tempest-dive', act: 'dash', say: 'It dives too low to jump:   {key}   Flare Dash through it' };
      if (m === 'soarTele' || m === 'soar' || m === 'soarBolt') return { id: 'tempest-soar', act: 'well', say: 'It soars out of reach:   {key}   cast a Gravity Well under it to drag it down' };
      if (m === 'gale' || ((m === 'downed' || m === 'stagger') && !groundSwing(s as TempestState))) return { id: 'tempest-high', act: 'arc', say: 'Its heart opens high on the hover:   {key}   Arc reaches it' };
      if ((m === 'grounded' || m === 'downed' || m === 'stagger') && groundSwing(s as TempestState)) return { id: 'tempest-low', act: 'attack', say: 'Grounded, its heart is low:   {key}   strike it' };
      return null;
    case 'core':
      // Mending (only ever after light was poured in) outranks the rest: it explains the mechanic, Nova owned or not. The
      // need timer repeats it while it keeps mending.
      // A statement, once per fight (heart.mendNote): never during an opening, never an instruction.
      if ((s as HeartState).mendNote === 'say' && m !== 'open') return { id: 'heart-mend', act: 'attack', say: 'Left alone, it mends a little: more light in each opening outpaces it' };
      if (m === 'drift') return novaHeld
        ? { id: 'heart-nova', act: 'nova', also: 'well', say: 'Out of reach:   hold {key}   Nova,   or   {key2}   a Well drags it down' }
        : { id: 'heart-well', act: 'well', say: 'Out of reach:   {key}   a Gravity Well drags it down' };
      if (m === 'open') return { id: 'heart-open', act: 'attack', also: 'arc', say: 'Spent, it sinks low: pour your light in,   {key}   strike   {key2}   Arc' };
      return null;
  }
  return null;
}

/** When the prompt for a need shows: its first 6 s, then again after 12 s more unmet. Only a success satisfies it;
 * a miss (the action used, nothing gained) brings the reminder back within 2 s, worded for the miss. */
export class NeedTimer {
  private t = new Map<string, number>();
  private met = new Set<string>();
  /** Needs missed, with the action that missed (the line after names that one). */
  missed = new Map<string, GameAction>();
  /** The counter worked: the reminder waits its full time again. */
  succeed(id: string): void { this.t.set(id, 0); this.met.add(id); this.missed.delete(id); }
  /** The action was used and did nothing: remind soon, saying how to do it right. */
  miss(id: string, act: GameAction): void { this.t.set(id, Math.max(this.t.get(id) ?? 0, 10)); this.missed.set(id, act); }
  step(n: Need | null, dt: number): Need | null {
    if (!n) return null;
    const t = (this.t.get(n.id) ?? 0) + dt; this.t.set(n.id, t);
    return (t < 6 && !this.met.has(n.id)) || t > 12 ? n : null;
  }
}

/** The line after a miss: how to land it. */
export const MISS: Partial<Record<GameAction, string>> = {
  well: 'Closer: walk under it, then   {key}   the Well lands on it',
  arc: 'Get within reach of its heart, then   {key}   Arc',
  dash: 'Dash into it, not away:   {key}   as it reaches you',
  attack: 'Right up to its glowing core, then   {key}',
  nova: 'Hold   {key}   until it is full, then let go',
};
