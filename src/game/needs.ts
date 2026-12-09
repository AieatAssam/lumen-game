// What each boss phase requires of the player: one table read by the fight prompt (ui/prompts.ts), the boss's cue and
// the naive playtest agent, so what the game says and what the fight needs cannot drift apart. Erasable TypeScript.
import type { GameAction } from './input';
import { geodeHeartY, GEODE, type GeodeState } from './geode.ts';

export interface Need { id: string; act: GameAction; /** A second action the prompt names ({key2}). */ also?: GameAction; /** The prompt; {key} is the action's keys. */ say: string }
type S = { mode: string; phase?: number };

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
      if (m === 'gale') return { id: 'tempest-high', act: 'arc', say: 'Its heart opens high on the hover:   {key}   Arc reaches it' };
      if (m === 'grounded' || m === 'downed' || m === 'stagger') return { id: 'tempest-low', act: 'attack', say: 'Grounded, its heart is low:   {key}   strike it' };
      return null;
    case 'core':
      if (m === 'drift') return novaHeld
        ? { id: 'heart-nova', act: 'nova', also: 'well', say: 'It burns high, out of a swing\'s reach:   hold {key}   Nova reaches it,   {key2}   a Well drags it down' }
        : { id: 'heart-well', act: 'well', say: 'It burns high, out of a swing\'s reach:   {key}   a Gravity Well drags it down' };
      if (m === 'open') return { id: 'heart-open', act: 'attack', also: 'arc', say: 'Spent, it sinks low: pour your light in,   {key}   strike   {key2}   Arc' };
      return null;
  }
  return null;
}

/** When the prompt for a need shows: its first 6 s, then again after 12 s more of the need going unmet. */
export class NeedTimer {
  private t = new Map<string, number>();
  private met = new Set<string>();
  /** Advance; `did` is true when the player did the needed thing this frame (the action, or the boss was hurt). */
  step(n: Need | null, dt: number, did: boolean): Need | null {
    if (!n) return null;
    if (did) { this.t.set(n.id, 0); this.met.add(n.id); return null; }
    const t = (this.t.get(n.id) ?? 0) + dt; this.t.set(n.id, t);
    return (t < 6 && !this.met.has(n.id)) || t > 12 ? n : null;
  }
}
