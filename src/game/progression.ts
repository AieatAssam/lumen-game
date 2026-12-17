// Progression state: motes (spendable and total), Luminance, upgrades, powers, relit objects. Plain data, JSON round-trip.
// Erasable TypeScript only, so scripts/check-progression.ts runs under Node's type stripping.

/** Total motes that bring Luminance to 1. */
export const LUM_MOTES = 240;

/** Technique credit version written with every save. */
export const TECH_V = 2;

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
  { id: 'damage', name: 'Ember strike', costs: [85, 160, 300] },
  { id: 'radius', name: 'Light radius', costs: [85, 160, 300] },
  { id: 'energy', name: 'Energy', costs: [85, 160, 300] },
  { id: 'cooldown', name: 'Quick recovery', costs: [85, 160, 300] },
  { id: 'dashLong', name: 'Flare Dash: longer', costs: [120], power: 'dash' },
  { id: 'dashChain', name: 'Flare Dash: chain of 3, turns in the air', costs: [160], power: 'dash', requires: 'dashLong' },
  { id: 'arcChain', name: 'Arc: chain of 8', costs: [120], power: 'arc' },
  { id: 'arcFork', name: 'Arc: forks', costs: [160], power: 'arc', requires: 'arcChain' },
  { id: 'wellRadius', name: 'Gravity Well: wider pull', costs: [120], power: 'well' },
  { id: 'wellShield', name: 'Gravity Well: debris shield', costs: [160], power: 'well', requires: 'wellRadius' },
  { id: 'dilateLong', name: 'Time Dilation: longer', costs: [250], power: 'dilation' },
  { id: 'dilateEcho', name: 'Time Dilation: striking afterimages', costs: [400], power: 'dilation', requires: 'dilateLong' },
  { id: 'novaFast', name: 'Nova: faster charge', costs: [250], power: 'nova' },
  { id: 'novaBurn', name: 'Nova: burning field', costs: [400], power: 'nova', requires: 'novaFast' },
];

export interface ProgressionJSON {
  v: 1 | 2;
  /** The level seed the run was generated from (v2; v1 saves were seed 1 unless the URL said otherwise). */
  seed?: number;
  /** This biome's boss is dead (v2): Continue must not revive it, and its exit stays open. */
  bossDown?: boolean;
  /** Where the boss's death raised its shrine (a reload puts it back there, not at the rebuilt boss's start). */
  shrineX?: number;
  walked?: boolean;
  /** Biome being played (absent in saves from before the city: the forest). */
  biome?: 'forest' | 'city' | 'caverns' | 'peaks' | 'core';
  /** Last checkpoint x in that biome (absent: its start). */
  checkpoint?: number;
  /** The surface the checkpoint stands on (a quit on a bridge, a platform); absent: the ground at that x. */
  checkpointY?: number;
  motes: number;
  total: number;
  upgrades: Record<string, number>;
  powers: string[];
  relit: string[];
  taken: string[];
  /** Power-ups held in this biome, and the kinds picked up in it (Phoenix used: picked up, no longer held). */
  ups?: string[];
  upsTaken?: string[];
  /** Crossing techniques the player has made a crossing with (world/route.ts): their lessons are not shown again. */
  techs?: string[];
  /** The core's heart has been out-shone at least once (New Game Plus is offered). */
  done?: boolean;
  /** New Game Plus round (0: a first run): upgrades carried over, enemies denser. */
  ng?: number;
  /** Write count of this run (v2): a save never replaces one with a higher revision (another tab, a newer handoff). */
  rev?: number;
  /** Technique credit version: 2 from 471a4e0 (a ground dash off a lip no longer counts as jumpdash). */
  tv?: number;
}

/** New Game Plus rounds are capped: each adds a full set of enemies. */
export const MAX_NG = 8;
const BOSS_POWER = { forest: 'dash', city: 'arc', caverns: 'well', peaks: 'dilation', core: 'nova' } as const;

export class Progression {
  /** Motes to spend at a shrine. */
  motes = 0;
  /** Every mote ever collected: this sets Luminance and never drops. */
  total = 0;
  upgrades: Record<string, number> = {};
  techs = new Set<string>(); // learned by crossing that way, never assumed per biome
  powers = new Set<string>(); // 'dash' is added when the ash forest's boss dies, 'arc' when the city's does, 'well' when the caverns' does, 'dilation' when the peaks' does
  /** The biome the player is in: finishing the forest moves it to the city. */
  biome: 'forest' | 'city' | 'caverns' | 'peaks' | 'core' = 'forest';
  checkpoint: number | undefined;
  checkpointY: number | undefined;
  /** The level seed (positive integer). */
  seed = 1;
  /** This biome's boss is dead. */
  bossDown = false;
  shrineX: number | undefined;
  /** The hero has walked in this run (the walking lesson is learned; Continue does not teach it again). */
  walked = false;
  relit = new Set<string>();
  /** Level motes already collected (ids), so they never come back. */
  taken = new Set<string>();
  /** Power-ups held until the biome ends, and the kinds picked up here (their pickups do not come back). */
  ups = new Set<string>();
  upsTaken = new Set<string>();

  /** The ending has been reached (New Game Plus is offered), and which New Game Plus round this run is. */
  done = false;
  ng = 0;
  /** Revision: raised by every write, compared before writing. */
  rev = 0;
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
    return { v: 2, tv: TECH_V, seed: this.seed, bossDown: this.bossDown, shrineX: this.shrineX, walked: this.walked, rev: this.rev, biome: this.biome, checkpoint: this.checkpoint, checkpointY: this.checkpointY, motes: this.motes, total: this.total, upgrades: { ...this.upgrades }, powers: [...this.powers], relit: [...this.relit], taken: [...this.taken], ups: [...this.ups], upsTaken: [...this.upsTaken], techs: [...this.techs], done: this.done, ng: this.ng };
  }

  /** A saved run, validated field by field: anything malformed falls back to its default rather than reaching the
   * generator or Rapier (a string checkpoint once gave NaN heights). Throws only on an unknown version. */
  static fromJSON(j: ProgressionJSON, v1Seed = 1): Progression {
    if (!j || (j.v !== 1 && j.v !== 2)) throw new Error(`progression save version ${j?.v}`);
    const num = (v: unknown, d: number, min = 0) => (typeof v === 'number' && Number.isFinite(v) && v >= min ? v : d);
    const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    const p = new Progression();
    p.motes = Math.floor(num(j.motes, 0)); p.total = Math.max(p.motes, Math.floor(num(j.total, 0)));
    p.biome = (['forest', 'city', 'caverns', 'peaks', 'core'] as const).find((b) => b === j.biome) ?? 'forest';
    p.checkpoint = typeof j.checkpoint === 'number' && Number.isFinite(j.checkpoint) ? j.checkpoint : undefined;
    p.checkpointY = p.checkpoint !== undefined && typeof j.checkpointY === 'number' && Number.isFinite(j.checkpointY) ? j.checkpointY : undefined;
    const okSeed = (v: unknown) => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 2147483647;
    p.seed = okSeed(j.seed) ? j.seed! : j.v === 1 && okSeed(v1Seed) ? v1Seed : 1; // v1 kept no seed: the URL's
    p.upgrades = {};
    if (j.upgrades && typeof j.upgrades === 'object') for (const [k, v] of Object.entries(j.upgrades)) if (UPGRADES.some((u) => u.id === k)) p.upgrades[k] = Math.floor(num(v, 0));
    p.powers = new Set(strs(j.powers)); p.relit = new Set(strs(j.relit)); p.taken = new Set(strs(j.taken)); p.ups = new Set(strs(j.ups)); p.upsTaken = new Set(strs(j.upsTaken)); p.techs = new Set(strs(j.techs)); if (j.tv !== TECH_V) p.techs.delete('jumpdash'); /* an older save may hold a false jumpdash */ p.done = j.done === true; p.ng = Math.min(MAX_NG, Math.floor(num(j.ng, 0)));
    // v1 kept no boss flag: a biome's boss is down when the power it yields is held (the core's Heart ends the run).
    p.bossDown = j.v === 2 ? j.bossDown === true : p.biome === 'core' ? p.done : p.powers.has(BOSS_POWER[p.biome]); // a finished v1 Core run: the Heart is down
    p.rev = Math.floor(num(j.rev, 0));
    p.shrineX = typeof j.shrineX === 'number' && Number.isFinite(j.shrineX) ? j.shrineX : undefined;
    p.walked = typeof j.walked === 'boolean' ? j.walked : p.checkpoint !== undefined || p.total > 0 || p.motes > 0 || p.techs.size > 0 || p.biome !== 'forest'; // older saves: a shrine reached, motes, a technique, or past the forest
    return p;
  }

  /** Enters the next biome: the forest's boss is dead, so its power is held. */
  enterCity(): void { this.ups.clear(); this.upsTaken.clear(); this.biome = 'city'; this.checkpoint = this.checkpointY = undefined; this.bossDown = false; this.shrineX = undefined; this.powers.add('dash'); }
  /** Enters the crystal caverns: the Undertow is dead, so Flare Dash and Arc are held. */
  enterCaverns(): void { this.ups.clear(); this.upsTaken.clear(); this.biome = 'caverns'; this.checkpoint = this.checkpointY = undefined; this.bossDown = false; this.shrineX = undefined; this.powers.add('dash'); this.powers.add('arc'); }
  /** Enters the storm peaks: the Geode is dead, so Flare Dash, Arc and Gravity Well are held. */
  enterPeaks(): void { this.enterCaverns(); this.biome = 'peaks'; this.powers.add('well'); }
  /** New Game Plus from a finished run: back to the ash forest with every upgrade bought (and the motes banked), the
   * powers to be won again, the enemies denser. */
  newGamePlus(): Progression {
    const p = new Progression();
    p.upgrades = { ...this.upgrades }; p.motes = this.motes; p.total = this.total; p.ng = Math.min(MAX_NG, this.ng + 1); p.seed = this.seed; p.rev = this.rev;
    return p;
  }
  /** Enters the core: the Tempest is dead, so all four earlier powers are held. */
  enterCore(): void { this.enterPeaks(); this.biome = 'core'; this.powers.add('dilation'); }
}

/** localStorage key of the saved run (Progression JSON). */
export const SAVE_KEY = 'lumen.progress';
