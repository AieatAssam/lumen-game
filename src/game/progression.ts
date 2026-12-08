// Progression state: motes (spendable and total), Luminance, upgrades, powers, relit objects. Plain data, JSON round-trip.
// Erasable TypeScript only, so scripts/check-progression.ts runs under Node's type stripping.

/** Total motes that bring Luminance to 1. */
export const LUM_MOTES = 240;

/** Luminance 0..1 from total motes collected. Slow at first, then steady: a power curve with exponent 1.6. */
export function luminanceFor(totalMotes: number): number {
  const x = Math.min(1, Math.max(0, totalMotes / LUM_MOTES));
  return Math.pow(x, 1.6);
}

export interface UpgradeDef {
  id: string;
  name: string;
  /** Mote cost of each level, in order; the length is the maximum level. */
  costs: number[];
  /** Power that must be unlocked before this can be bought. */
  power?: string;
  /** Upgrade id that must be at level 1 first. */
  requires?: string;
}

/** The shrine's upgrade tree. Effects are applied in upgrades.ts. */
export const UPGRADES: UpgradeDef[] = [
  { id: 'damage', name: 'Ember strike', costs: [3, 6, 10] },
  { id: 'radius', name: 'Light radius', costs: [2, 4, 8] },
  { id: 'energy', name: 'Energy', costs: [3, 6, 10] },
  { id: 'cooldown', name: 'Quick recovery', costs: [3, 6, 10] },
  { id: 'dashLong', name: 'Flare Dash: longer', costs: [6], power: 'dash' },
  { id: 'dashChain', name: 'Flare Dash: chain of 3', costs: [12], power: 'dash', requires: 'dashLong' },
  { id: 'arcChain', name: 'Arc: chain of 8', costs: [10], power: 'arc' },
  { id: 'arcFork', name: 'Arc: forks', costs: [16], power: 'arc', requires: 'arcChain' },
  { id: 'wellRadius', name: 'Gravity Well: wider pull', costs: [12], power: 'well' },
  { id: 'wellShield', name: 'Gravity Well: debris shield', costs: [18], power: 'well', requires: 'wellRadius' },
  { id: 'dilateLong', name: 'Time Dilation: longer', costs: [14], power: 'dilation' },
  { id: 'dilateEcho', name: 'Time Dilation: striking afterimages', costs: [20], power: 'dilation', requires: 'dilateLong' },
  { id: 'novaFast', name: 'Nova: faster charge', costs: [16], power: 'nova' },
  { id: 'novaBurn', name: 'Nova: burning field', costs: [24], power: 'nova', requires: 'novaFast' },
];

export interface ProgressionJSON {
  v: 1;
  /** Biome being played (absent in saves from before the city: the forest). */
  biome?: 'forest' | 'city' | 'caverns' | 'peaks' | 'core';
  /** Last checkpoint x in that biome (absent: its start). */
  checkpoint?: number;
  motes: number;
  total: number;
  upgrades: Record<string, number>;
  powers: string[];
  relit: string[];
  taken: string[];
  /** The core's heart has been out-shone at least once (New Game Plus is offered). */
  done?: boolean;
  /** New Game Plus round (0: a first run): upgrades carried over, enemies denser. */
  ng?: number;
}

export class Progression {
  /** Motes to spend at a shrine. */
  motes = 0;
  /** Every mote ever collected: this sets Luminance and never drops. */
  total = 0;
  upgrades: Record<string, number> = {};
  powers = new Set<string>(); // 'dash' is added when the ash forest's boss dies, 'arc' when the city's does, 'well' when the caverns' does, 'dilation' when the peaks' does
  /** The biome the player is in: finishing the forest moves it to the city. */
  biome: 'forest' | 'city' | 'caverns' | 'peaks' | 'core' = 'forest';
  checkpoint: number | undefined;
  relit = new Set<string>();
  /** Level motes already collected (ids), so they never come back. */
  taken = new Set<string>();

  /** The ending has been reached (New Game Plus is offered), and which New Game Plus round this run is. */
  done = false;
  ng = 0;
  /** Enemy density multiplier: each New Game Plus round adds one more of every enemy. */
  get density(): number { return 1 + this.ng; }

  get luminance(): number { return luminanceFor(this.total); }

  /** Gathers motes: both the spendable count and the total rise. */
  collect(n = 1): void { this.motes += n; this.total += n; }

  level(id: string): number { return this.upgrades[id] ?? 0; }

  /** Buyable now: the next level exists, its power and prerequisite are met, and the motes cover it. */
  canBuy(id: string): boolean {
    const def = UPGRADES.find((u) => u.id === id);
    if (!def || this.level(id) >= def.costs.length) return false;
    if (def.power && !this.powers.has(def.power)) return false;
    if (def.requires && this.level(def.requires) < 1) return false;
    return this.motes >= def.costs[this.level(id)];
  }

  /** Buys the next level if possible. Returns true when it bought. */
  buy(id: string): boolean {
    if (!this.canBuy(id)) return false;
    const def = UPGRADES.find((u) => u.id === id)!;
    this.motes -= def.costs[this.level(id)];
    this.upgrades[id] = this.level(id) + 1;
    return true;
  }

  toJSON(): ProgressionJSON {
    return { v: 1, biome: this.biome, checkpoint: this.checkpoint, motes: this.motes, total: this.total, upgrades: { ...this.upgrades }, powers: [...this.powers], relit: [...this.relit], taken: [...this.taken], done: this.done, ng: this.ng };
  }

  static fromJSON(j: ProgressionJSON): Progression {
    if (j.v !== 1) throw new Error(`progression save version ${j.v}`);
    const p = new Progression();
    p.motes = j.motes; p.total = j.total; p.biome = j.biome ?? 'forest'; p.checkpoint = j.checkpoint;
    p.upgrades = { ...j.upgrades };
    p.powers = new Set(j.powers); p.relit = new Set(j.relit); p.taken = new Set(j.taken); p.done = !!j.done; p.ng = j.ng ?? 0;
    return p;
  }

  /** Enters the next biome: the forest's boss is dead, so its power is held. */
  enterCity(): void { this.biome = 'city'; this.checkpoint = undefined; this.powers.add('dash'); }
  /** Enters the crystal caverns: the Undertow is dead, so Flare Dash and Arc are held. */
  enterCaverns(): void { this.biome = 'caverns'; this.checkpoint = undefined; this.powers.add('dash'); this.powers.add('arc'); }
  /** Enters the storm peaks: the Geode is dead, so Flare Dash, Arc and Gravity Well are held. */
  enterPeaks(): void { this.enterCaverns(); this.biome = 'peaks'; this.powers.add('well'); }
  /** New Game Plus from a finished run: back to the ash forest with every upgrade bought (and the motes banked), the
   * powers to be won again, the enemies denser. */
  newGamePlus(): Progression {
    const p = new Progression();
    p.upgrades = { ...this.upgrades }; p.motes = this.motes; p.total = this.total; p.ng = this.ng + 1;
    return p;
  }
  /** Enters the core: the Tempest is dead, so all four earlier powers are held. */
  enterCore(): void { this.enterPeaks(); this.biome = 'core'; this.powers.add('dilation'); }
}

/** localStorage key of the saved run (Progression JSON). */
export const SAVE_KEY = 'lumen.progress';
