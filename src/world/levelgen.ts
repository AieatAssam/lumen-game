// The ash-forest level as pure data: a run of chunks, each generated from (seed, chunk index) alone, so any chunk
// can be built in any order and always comes out the same. Terrain is a seeded base height (the Milestone 1 ground)
// plus per-section edits that return to zero on flat pads at both chunk ends, so neighbouring chunks always meet.
// Obstacles stay inside the movement envelope (envelope.ts) for run, jump and wall jump, with margins; Flare Dash
// is never required. scripts/check-level.ts proves it by search over many seeds.
// Pure and erasable TypeScript (no three, no Rapier): Node runs it under type stripping.
import { fbm2, mulberry32, valueNoise2D, type Rng } from '../rng.ts';
import { CRAWLER } from '../game/combat.ts';
import { CHAR_FOOT, GRAVITY } from '../game/controller.ts';
import { ENVELOPE } from './envelope.ts';

/** Terrain sample spacing (m), chunk length (m), samples per chunk. */
/** The forest tutorial's wall and ledge (prompts teach them near these x). */
export const LEVEL = { wallX: 70, ledgeX0: 100, ledgeX1: 112 };
export const STEP = 0.25;
export const CHUNK = 32;
export const SAMPLES = CHUNK / STEP;
/** Level extent: chunk 0 (behind the start) begins at LEVEL_X0; START_X opens chunk 1. The forest's first
 * TUTORIAL_CHUNKS are its lesson strip; the last ARENA_CHUNKS are the boss arena. */
export const LEVEL_X0 = -32;
export const LEVEL_CHUNKS = 28;
export const TUTORIAL_CHUNKS = 5;
export const ARENA_CHUNKS = 2;
/** The other biomes' opening: the chunk behind the start and one quiet chunk with the first rest. */
export const CITY_INTRO = 2;
export const LEVEL_X1 = LEVEL_X0 + LEVEL_CHUNKS * CHUNK;
export const START_X = 0;
/** The one validity rule for a resume position: the saver clamps to it and the loader rejects outside it. */
export const RESUME_MIN = START_X - 30, RESUME_MAX = LEVEL_X1 - 4;
export const resumeInLevel = (x: number): boolean => x >= RESUME_MIN && x <= RESUME_MAX;
/** Flat run-up at both ends of every generated chunk: no obstacle crosses a seam. */
const PAD = 4;
/** Pits drop this far below the lower rim; falling 4 m into one kills. */
const PIT_DEPTH = 14, PIT_KILL = 10;
/** Deep water: the surface sits this far under the lower rim; sinking this far under the surface drowns. */
const WATER_DROP = 0.4, WATER_KILL = 0.7;
/** Wading pools: floor this far under the street, water this far over the floor. */
export const WADE_DEPTH = 0.5, WADE_WATER = 0.38;

/** Generator limits, from the envelope with margins (the verifier uses the raw controller, so it tests with headroom). */
export const LIMITS = {
  gapMin: 1.0,
  gapMax: Math.floor((ENVELOPE.flatReach - 0.35) * 0.85 / STEP) * STEP,          // ≈ 2.25 m of 3.15 m reach
  /** Side paths may ask more of a jump than the main path does. */
  hardGap: Math.floor((ENVELOPE.flatReach - 0.35) * 0.93 / STEP) * STEP,
  stepMax: Math.floor(ENVELOPE.heldApex * 0.6 / 0.05) * 0.05,                    // ≈ 1.45 m of 2.42 m apex
  chimneyMin: Math.max(1.4, ENVELOPE.chimneyMin + 0.4),                          // widths with ≥ 1.6 m gain per kick
  chimneyMax: Math.min(2.4, ENVELOPE.chimneyMax - 0.45),
  wallMin: ENVELOPE.heldApex + 1.0,                                               // walls that need wall jumps
  wallMax: ENVELOPE.heldApex + 3.4,
  headroom: 2.1,                                                                  // under overhangs and in caves
  /** The city's dash channels: wider than any jump, inside a jump plus Flare Dash with margin. */
  dashGapMin: Math.ceil((ENVELOPE.flatReach + 0.3) / STEP) * STEP,
  dashGapMax: Math.floor((ENVELOPE.flatReach + ENVELOPE.dashReach * 0.55) / STEP) * STEP,
  /** Gaps inside a storm-peak gust zone: sized for a jump made in a full headwind. */
  gustGapMax: Math.floor((ENVELOPE.gustReach - 0.35) * 0.78 / STEP) * STEP,
  /** The core's gravity zones: a heavy zone's gaps and steps sized for its cut-short jump; a light zone's step-ups and
   * lava channels out of reach of a normal jump (and of Flare Dash, which gains no height) and inside the light one. */
  heavyGapMax: Math.max(1.0, Math.floor((ENVELOPE.heavyReach - 0.35) * 0.78 / STEP) * STEP),
  heavyStepMax: Math.floor(ENVELOPE.heavyApex * 0.6 / 0.05) * 0.05,
  lightStepMin: Math.ceil((ENVELOPE.heldApex + 0.4) / 0.05) * 0.05,
  lightStepMax: Math.floor(ENVELOPE.lightApex * 0.7 / 0.05) * 0.05,
  lightGapMin: Math.ceil((ENVELOPE.flatReach + 0.4) / STEP) * STEP,
  lightGapMax: Math.floor((ENVELOPE.lightReach - 0.35) * 0.78 / STEP) * STEP,
  /** A lift's travel, and the gap from a rim to it: inside a jump from either end of its travel. */
  liftRise: 1.2, liftGap: 1.25,
};
/** A solid that moves or comes and goes (game/movers.ts runs them, the verifier takes each at its worst):
 * lift: top between y0 and y1, eased, on the world clock (the core); raft: the same, on the city's tide;
 * debris: a raft that sinks while stood on (the verifier takes it MOVER.dwell seconds down);
 * bough: crumbles MOVER.hold seconds after it is landed on, and regrows; lume: solid only while its crystal (group) is lit. */
export type MoverKind = 'lift' | 'raft' | 'debris' | 'bough' | 'lume';
export interface Lift { cx: number; hx: number; y0: number; y1: number; period: number; phase: number; kind?: MoverKind; group?: number }
/** hold/gone: a bough's seconds under weight before it crumbles, and until it is back; sink/rise (m/s) and dwell (s):
 * debris; lit: seconds a struck crystal keeps its platforms solid. */
export const MOVER = { hold: 0.9, gone: 2.5, sink: 0.6, rise: 0.5, dwell: 1, lit: 7 };
/** The city's tide: one cycle for the whole area; every deep channel's water stands between lo and hi under its rim. */
export const TIDE = { period: 13, lo: 2.6, hi: 0.4 };
/** Tide 0 (low) .. 1 (high) at world time t. */
export const tideAt = (t: number): number => 0.5 - 0.5 * Math.cos(2 * Math.PI * t / TIDE.period);
/** A struck crystal: its group's platforms turn solid (the caverns). y: the ground it stands on. */
export interface KeyCrystal { x: number; y: number; group: number }
/** The foes that fight with the terrain (game side: lumen-m3c). y: the surface it stands on; absent: the terrain at x. */
export type FoeKind = 'spitter' | 'lurker' | 'prism' | 'diver' | 'ember';
export interface Foe { kind: FoeKind; x: number; y?: number }
/** A level mote, and whether it lies on an optional side path. */
export interface Mote { x: number; y: number; side: boolean }
export const LIFT_THICK = 0.5;
export function liftTop(l: Lift, t: number): number { return l.y0 + (l.y1 - l.y0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (t / l.period + l.phase))); }

/** Axis-aligned block on the play plane: centre (cx, cy), half extents (hx, hy). */
/** perch: a thin platform of a high side path, on a post behind the play plane. */
export type BoxKind = 'wall' | 'step' | 'overhang' | 'ceiling' | 'end' | 'bridge' | 'perch';
export interface Box { cx: number; cy: number; hx: number; hy: number; kind: BoxKind }
/** Objects the player relights. `id` is stable and derived from seed, kind and position; ry: the prop's turn. */
export type LandmarkKind = 'brazier' | 'lamp' | 'emberTree' | 'streetLamp' | 'crystal' | 'beacon' | 'hearth';
export interface Landmark { id: string; kind: LandmarkKind; x: number; y: number; z: number; ry: number }
/** water: surface height of flooded pits (city; tidal: at high tide); shallow: a wading pool whose floor is walkable, not a hazard. */
export interface Pit { x0: number; x1: number; floor: number; ember: boolean; water?: number; shallow?: boolean; tidal?: boolean }
export type Section = 'tutorial' | 'rest' | 'arena' | 'encounter'
  | 'hops' | 'trench' | 'towers' | 'shaft' | 'tunnel' | 'chasm' | 'bridge' | 'gale'
  | 'boughs' | 'tide' | 'lumes' | 'draught' | 'channel' | 'heavy' | 'light';

export interface ChunkData {
  index: number; x0: number; x1: number; section: Section; difficulty: number;
  /** Play-plane height at x0 + k * STEP, k = 0..SAMPLES. Both end samples equal the neighbours'. */
  heights: Float32Array;
  boxes: Box[]; pits: Pit[];
  /** x spans taken by obstacles (boxes, pits): crawlers keep clear of them. */
  features: [number, number][];
  /** Crawler patrol centres. */
  crawlers: number[];
  /** Flyer beat centres (the city). */
  flyers: number[];
  /** Shardbacks (the caverns): armoured crawlers. */
  shards: number[];
  /** Stormstriders (the peaks), and swarm crawlers: packs of twenty and more that die to one blow. */
  striders: number[];
  swarm: number[];
  swarmFlyers: number[];
  /** Checkpoint x if this chunk holds a rest spot. */
  rest: number | null;
  landmarks: Landmark[];
  /** About half lie on the main path, the rest on side paths. */
  motes: Mote[];
  foes: Foe[];
  /** The caverns: crystals to strike, each lighting the lume platforms of its group. */
  keys: KeyCrystal[];
  /** Gust zones (storm peaks): x spans where the gale gusts in its cycle (controller.ts GUST). */
  gusts: [number, number][];
  /** The core: rising and sinking platforms over lava channels, and gravity zones (x span, factor: <1 light, >1 heavy). */
  lifts: Lift[];
  gravity: [number, number, number][];
  /** How its side path starts, and which of its section's three layouts it is. */
  way?: Way; form?: number;
}

export interface Arena { x0: number; x1: number; floor: number }
/** Which biome a level belongs to. The forest is biome 1; the drowned city follows its boss. */
export type Biome = 'forest' | 'city' | 'caverns' | 'peaks' | 'core';
export const BIOMES: Biome[] = ['forest', 'city', 'caverns', 'peaks', 'core'];

function hash(seed: number, i: number, salt = 0): number {
  let h = Math.imul(seed ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(i + 0x632be5ab, 0xc2b2ae35) ^ Math.imul(salt + 1, 0x27d4eb2f);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return (h ^ (h >>> 16)) >>> 0;
}
/** RNG for one chunk and purpose: depends on (seed, chunk, salt) only. */
export const chunkRng = (seed: number, i: number, salt = 0): Rng => mulberry32(hash(seed, i, salt));

/** The Milestone 1 ground: gentle rolling ash, from the seed alone. */
export function baseHeight(seed: number, biome: Biome = 'forest'): (x: number) => number {
  const n = valueNoise2D(seed ^ 0x51ed);
  if (biome === 'city') return (x: number) => fbm2(n, x * 0.022, 0.5, 3) * 1.6; // streets: long, gentle grades
  if (biome === 'caverns') return (x: number) => fbm2(n, x * 0.03, 2.5, 4) * 1.8 + fbm2(n, x * 0.4, 9.5, 2) * 0.2; // cave floor
  if (biome === 'peaks') return (x: number) => fbm2(n, x * 0.035, 4.5, 4) * 2.6 + fbm2(n, x * 0.5, 11.5, 2) * 0.22; // a ridge crest, rough underfoot
  if (biome === 'core') return (x: number) => fbm2(n, x * 0.03, 6.5, 4) * 1.8 + fbm2(n, x * 0.6, 13.5, 2) * 0.15; // a basalt causeway
  return (x: number) => fbm2(n, x * 0.045, 0.5, 4) * 3.2 + fbm2(n, x * 0.4, 9.5, 2) * 0.25;
}

const smooth = (t: number) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
const range = (r: Rng, a: number, b: number) => a + (b - a) * r();
const snap = (v: number) => Math.round(v / STEP) * STEP;

/** Box from its x span and y span. */
const box = (x0: number, x1: number, y0: number, y1: number, kind: BoxKind): Box => ({ cx: (x0 + x1) / 2, cy: (y0 + y1) / 2, hx: (x1 - x0) / 2, hy: (y1 - y0) / 2, kind });

/** Which foe each area adds. */
const FOE: Record<Biome, FoeKind> = { forest: 'spitter', city: 'lurker', caverns: 'prism', peaks: 'diver', core: 'ember' };
const MARK: Record<Biome, LandmarkKind> = { forest: 'lamp', city: 'streetLamp', caverns: 'crystal', peaks: 'beacon', core: 'hearth' };
/** Each area's own mechanic, met every third chunk: introduced safely, then combined, then tested. */
const SIGNATURE: Record<Biome, Section> = { forest: 'boughs', city: 'tide', caverns: 'lumes', peaks: 'draught', core: 'channel' };
/** The rest of an area, dealt in shuffled hands so no section repeats until all have been seen. */
const DECK: Record<Biome, Section[]> = {
  forest: ['hops', 'trench', 'encounter', 'shaft', 'towers', 'encounter', 'tunnel'],
  city: ['towers', 'encounter', 'tunnel', 'chasm', 'encounter', 'shaft', 'hops'],
  caverns: ['towers', 'shaft', 'encounter', 'trench', 'chasm', 'tunnel', 'encounter'],
  peaks: ['gale', 'encounter', 'shaft', 'bridge', 'chasm', 'encounter', 'gale'],
  core: ['heavy', 'encounter', 'light', 'hops', 'encounter', 'shaft', 'chasm'],
};
/** How a side path starts: a block then a shelf; a stair of two blocks; up and back over a broad block; long low shelves;
 * or from the far end, doubling back. Each area deals its own four in turn, so neighbours never match. */
export type Way = 'hop' | 'stair' | 'zigzag' | 'shelves' | 'back';
const WAYS: Record<Biome, Way[]> = {
  forest: ['hop', 'back', 'zigzag', 'shelves'], city: ['stair', 'zigzag', 'back', 'zigzag'], caverns: ['back', 'hop', 'stair', 'shelves'],
  peaks: ['shelves', 'stair', 'back', 'stair'], core: ['zigzag', 'back', 'stair', 'back'],
};
/** An area's shelves: their widths, and the line they follow over the height a side path needs (m). */
const SHELF: Record<Biome, { w0: number; w1: number; line: number[] }> = {
  forest: { w0: 2, w1: 3.25, line: [0.3, 0, 0.9] },        // long fallen trunks, uneven
  city: { w0: 2, w1: 2.5, line: [1.5, 0, 1.5, 1.5] },       // a storey up, a storey down
  caverns: { w0: 1.5, w1: 1.75, line: [0.5, 1.2, 0.2] },    // a jagged row of columns
  peaks: { w0: 2.5, w1: 3.25, line: [0.7, 1.4, 2.1, 1.2] }, // cornices climbing the ridge
  core: { w0: 1.75, w1: 2.25, line: [0.9, 1.4, 0.9, 0] },   // the arc of a broken ring
};
const REST_EVERY = 6, REST_AT = 5;

/** The section of generated chunk g (0..gens-1): a function of the seed and g alone. */
function sectionOf(seed: number, g: number, gens: number, biome: Biome): { section: Section; stage: 0 | 1 | 2 } {
  const f = g / (gens - 1), stage = f < 0.2 ? 0 : f < 0.68 ? 1 : 2;
  if (g % REST_EVERY === REST_AT) return { section: 'rest', stage };
  const k = g - Math.floor((g + REST_EVERY - REST_AT - 1) / REST_EVERY); // the non-rest chunks, counted
  if (k % 3 === 0 || g === gens - 1) return { section: SIGNATURE[biome], stage: g === gens - 1 ? 2 : stage };
  const j = k - Math.floor(k / 3) - 1, D = DECK[biome], hand = [...D], r = chunkRng(seed, Math.floor(j / D.length), 11);
  for (let i = hand.length - 1; i > 0; i--) { const q = Math.floor(r() * (i + 1)); [hand[i], hand[q]] = [hand[q], hand[i]]; }
  const s = hand[j % D.length];
  return { section: biome === 'core' && f > 0.5 && s === 'shaft' ? 'encounter' : s, stage }; // the late core: more swarms
}

/** Builds one chunk. Pure: the result depends only on (seed, index). */
export function generateChunk(seed: number, index: number, biome: Biome = 'forest'): ChunkData {
  const base = baseHeight(seed, biome);
  const x0 = LEVEL_X0 + index * CHUNK, x1 = x0 + CHUNK;
  const rng = chunkRng(seed, index, 1);
  const heights = new Float32Array(SAMPLES + 1);
  for (let k = 0; k <= SAMPLES; k++) heights[k] = base(x0 + k * STEP);
  const c: ChunkData = { index, x0, x1, section: 'tutorial', difficulty: 0, heights, boxes: [], pits: [], features: [], crawlers: [], flyers: [], shards: [], striders: [], swarm: [], swarmFlyers: [], rest: null, landmarks: [], motes: [], foes: [], keys: [], gusts: [], lifts: [], gravity: [] };
  const at = (u: number) => heights[Math.round(u / STEP)];
  const ext = (f: (...v: number[]) => number, u0: number, u1: number) => { let m = at(Math.max(0, u0)); for (let k = Math.max(0, Math.floor(u0 / STEP)); k <= Math.min(SAMPLES, Math.ceil(u1 / STEP)); k++) m = f(m, heights[k]); return m; };
  const maxIn = (u0: number, u1: number) => ext(Math.max, u0, u1), minIn = (u0: number, u1: number) => ext(Math.min, u0, u1);
  const feature = (u0: number, u1: number) => c.features.push([x0 + u0, x0 + u1]);
  const landmark = (kind: LandmarkKind, u: number, z: number) => c.landmarks.push({ id: `${seed}:${biome === 'forest' ? '' : biome + ':'}${kind}:${Math.round((x0 + u) * 100)}`, kind, x: x0 + u, y: at(u), z, ry: mulberry32(index * 31 + x0 + u)() * 6.28 });
  // Flattens [u0, u1] to the height at its middle, easing over `ease` metres on each side (inside the chunk).
  const flatten = (u0: number, u1: number, ease: number, level = at((u0 + u1) / 2)) => {
    for (let k = 0; k <= SAMPLES; k++) {
      const u = k * STEP;
      const w = Math.min(smooth((u - (u0 - ease)) / ease), smooth(((u1 + ease) - u) / ease));
      heights[k] += (level - heights[k]) * w;
    }
  };
  const A = PAD, B = CHUNK - PAD; // section span in chunk coordinates
  const mark = (u: number) => landmark(MARK[biome], u, -range(rng, 1.4, 2.3));

  if (index === 0) c.boxes.push(box(x0 - 1, x0, at(0) - 20, at(0) + 40, 'end')); // a cliff the player cannot leave by
  if (index === 0) return c;
  if (biome === 'forest' && index < TUTORIAL_CHUNKS) { tutorial(); return c; }

  const first = biome === 'forest' ? TUTORIAL_CHUNKS : CITY_INTRO;
  const g = index - first, gens = LEVEL_CHUNKS - ARENA_CHUNKS - first;
  if (index >= LEVEL_CHUNKS - ARENA_CHUNKS) {
    // Boss arena: one flat floor across both chunks, reached by a ramp in the first; a cliff closes the end.
    c.section = 'arena'; c.difficulty = 1;
    const level = base(LEVEL_X1 - ARENA_CHUNKS * CHUNK + 10);
    if (index === LEVEL_CHUNKS - ARENA_CHUNKS) flatten(10, CHUNK + 10, 8, level); else flatten(-10, CHUNK, 1e-3, level);
    if (index === LEVEL_CHUNKS - 1) c.boxes.push(box(x1 - 1, x1 + 1, level - 20, level + 40, 'end'));
    return c;
  }
  const { section, stage } = g < 0 ? { section: 'rest' as Section, stage: 0 } : sectionOf(seed, g, gens, biome);
  const d = c.difficulty = Math.min(1, Math.max(0, g) / (gens - 1));
  /** How hard the jumps are: rises along the level, and each area starts harder than the last one did. */
  const hard = Math.min(1, 0.12 * BIOMES.indexOf(biome) + 0.2 + 0.7 * d);
  c.section = section;

  // Everything below stands on one flat level L, in chunk coordinates (u) and heights over L (h).
  const L = (heights[0] + heights[SAMPLES]) / 2;
  flatten(A, B, PAD, L);
  const gap = (max = LIMITS.gapMax) => snap(LIMITS.gapMin + 0.25 + (max - LIMITS.gapMin - 0.25) * Math.min(1, hard * range(rng, 0.8, 1.15)));
  const solid = (u: number, w: number, h: number, kind: BoxKind = 'step', deep = 2) => { c.boxes.push(box(x0 + u, x0 + u + w, L - deep, L + h, kind)); };
  /** A block standing h over the ground in front of it: crawlers keep clear of it. */
  const block = (u: number, w: number, h: number): number => { h = Math.min(h, h + minIn(u - 1.5, u) - L); solid(u, w, h); feature(u, u + w); return h; };
  const slab = (u: number, w: number, h: number, kind: BoxKind = 'perch') => { c.boxes.push(box(x0 + u, x0 + u + w, L + h - (kind === 'perch' ? 0.35 : 0.5), L + h, kind)); };
  /** A lethal pit: bare in the forest, the caverns and the peaks, flooded in the city, molten in the core. */
  const pit = (u0: number, w: number) => {
    for (let k = Math.round(u0 / STEP) + 1; k < Math.round((u0 + w) / STEP); k++) heights[k] = L - PIT_DEPTH;
    c.pits.push({ x0: x0 + u0, x1: x0 + u0 + w, floor: L - PIT_DEPTH, ember: (biome === 'forest' || biome === 'peaks') && rng() < 0.5, ...(biome === 'city' ? { water: L - TIDE.hi, tidal: true } : biome === 'core' ? { water: L - 0.8 } : {}) });
    feature(u0, u0 + w);
  };
  /** A trench: a fall into it costs only the climb out at its far end. */
  const TRENCH = 2.75;
  const trench = (u0: number, w: number) => {
    for (let k = Math.round(u0 / STEP) + 1; k < Math.round((u0 + w) / STEP); k++) heights[k] = L - TRENCH;
    c.boxes.push(box(x0 + u0 + w - 1.75, x0 + u0 + w, L - TRENCH - 2, L - TRENCH / 2, 'step'));
    feature(u0, u0 + w);
  };
  const pillar = (u: number, w: number, h: number, floor = PIT_DEPTH) => solid(u, w, h, 'step', floor + 2);
  const mover = (kind: MoverKind, u: number, w: number, y0: number, y1: number, extra: Partial<Lift> = {}) => { c.lifts.push({ cx: x0 + u + w / 2, hx: w / 2, y0: L + y0, y1: L + y1, period: TIDE.period, phase: 0, kind, ...extra }); };
  const mote = (u: number, h = 0, side = false) => { c.motes.push({ x: x0 + u, y: L + h + 1.1, side }); };
  const foe = (u: number, h?: number) => { c.foes.push({ kind: FOE[biome], x: x0 + u, ...(h === undefined ? {} : { y: L + h }) }); };
  // Crawlers in [u0, u1], kept clear of every obstacle by their patrol range plus room to fight.
  const crawlers = (n: number, u0: number, u1: number) => {
    const clear = CRAWLER.patrolRange + 2.1;
    for (let tries = 0; tries < 30 && n > 0; tries++) {
      const u = range(rng, u0, u1), x = x0 + u;
      if (c.features.some(([a, b]) => x > a - clear && x < b + clear) || c.crawlers.some((o) => Math.abs(o - x) < 1.6)) continue;
      c.crawlers.push(x); n--;
    }
  };
  /** The high side path clears a full jump made under it from the ground. */
  const HIGH = 4.75;
  /** So the main path's footings under one stay this low (a held jump from them just clears it). */
  const LOW = HIGH - LIFT_THICK - ENVELOPE.heldApex - 2 * CHAR_FOOT - 0.02;
  /** This chunk's layout of its section, and its way up: neighbours never share a way up (check-level.ts). */
  const form = (index + (seed >>> 2)) % 3; // neighbours never share a layout; with the four ways above, twelve chunks pass before both come round
  const way = WAYS[biome][(index + (seed % 4)) % 4], shelf = SHELF[biome];
  c.way = way; c.form = form;
  /** Every other chunk's first block is this much wider, so two sections that open alike never do so side by side. */
  const odd = index % 2 ? 0.5 : 0;
  /** A run of heights for n footings between lo and hi: rolling, a stair up and off its end, or high and low by turns. */
  const profile = (n: number, lo: number, hi: number): number[] => {
    let h = 0;
    return Array.from({ length: n }, (_, i) => form === 1 ? lo + (hi - lo) * (n > 1 ? i / (n - 1) : 0.5) : form === 2 ? (i % 2 ? hi : lo + 0.3 * rng()) : (h = Math.max(lo, Math.min(hi, h + range(rng, -0.9, 0.9)))));
  };
  /** The climb to a side path from u: where its first perch may start, and the height climbed from. */
  const climb = (u: number): [number, number] => {
    if (way === 'zigzag') { const h = block(u, 4.25 - odd, 1.3); slab(u + 1.75, 1.5, h + 1.9); return [u + 4.5, h + 1.9]; } // on, under the shelf, and back up over it
    if (way === 'back') { const h = block(u, 2.75 + odd, 1.9); return [u + 4, h]; } // no room to come back over: one broad block, taken with a held jump
    if (way === 'stair') { const a = block(u, 1.5 + odd, 1); block(u + 1.5 + odd, 2 - odd, a + 1.2); return [u + 4.5, Math.max(a + 1.2, 1.6)]; }
    const h = Math.min(3, block(u, (way === 'shelves' ? 2.5 : 1.75) + odd, way === 'shelves' ? 1.1 : 1.4) + 1.6);
    slab(u + (way === 'shelves' ? 3.5 : 2.5), shelf.w0, h);
    return [u + (way === 'shelves' ? 3.5 : 2.5) + shelf.w0 + 1, h];
  };
  /** The optional way over the main path: up by the climb, then shelf to shelf in the area's own widths and line, its jumps
   * harder than the main path's. Where the ground leaves it lower, the climb takes its height back over more shelves. */
  const highPath = (u: number, n: number, kind?: MoverKind, top = HIGH): number => {
    let [v, h] = climb(u); h = Math.min(h, HIGH);
    for (let i = 0, up = 0; i < n; i++) {
      const w = snap(range(rng, shelf.w0, shelf.w1));
      if (v + w > CHUNK - 1) break;
      if (h < top - 0.01) h = Math.min(top, h + 1.75);
      else { const t = shelf.line[up++ % shelf.line.length]; h = top + t; }
      if (kind && i > 0) mover(kind, v, w, h, h); else slab(v, w, h);
      if (i > 0 && (i % 2 || n < 4)) mote(v + w / 2, h, true);
      v = snap(v + w + LIMITS.gapMax + (LIMITS.hardGap - LIMITS.gapMax) * hard * rng());
    }
    return v;
  };
  /** The same from the far side: past the main path's landing at e, up, and back over the way it came. */
  const backPath = (e: number, n: number, kind?: MoverKind, top = HIGH): void => {
    const u = snap(e + 4.25); if (u + 1.75 > CHUNK - 1.5) { highPath(1.5, n, kind, top); return; }
    let h = block(u, 1.75, 1.4) + 1.6; slab(u - 2.25, 1.5, h);
    let v = u - 2.25 - 1;
    for (let i = 0, up = 0; i < n; i++) {
      const w = snap(range(rng, shelf.w0, shelf.w1)); if (v - w < 1) break;
      if (h < top - 0.01) h = Math.min(top, h + 1.75); else h = top + shelf.line[up++ % shelf.line.length];
      if (kind && i > 0) mover(kind, v - w, w, h, h); else slab(v - w, w, h);
      if (i > 0 && (i % 2 || n < 4)) mote(v - w / 2, h, true);
      v = snap(v - w - LIMITS.gapMax);
    }
  };
  const sideWay = (u: number, e: number, n: number, kind?: MoverKind, top?: number) => { if (way === 'back') backPath(e, n, kind, top); else highPath(u, n, kind, top); };

  switch (section) {
    case 'rest': {
      // A checkpoint and its shrine; past it a short climb to a mote, so the way on is never bare.
      const u = g < 0 ? 0 : biome === 'core' ? 22 : snap(range(rng, 9, 12));
      c.rest = x0 + u;
      landmark(biome === 'forest' ? 'brazier' : MARK[biome], u + 1.6, -1.4);
      mote(g < 0 ? 9 : u === 22 ? 13 : 5);
      if (u === 22) { block(7, 2.25, 1.4); mote(8.1, 1.4, true); break; }
      const s = g < 0 ? 14 : 19;
      if (form === 0) { block(s, 2.25, 1.2); slab(s + 3.25, 2, 2.6); mote(s + 4.25, 2.6, true); }
      else if (form === 1) { const h = block(s, 1.25, 1.4); slab(s + 2.25, 3.25, h + 1.3); mote(s + 4.5, h + 1.3, true); } // a narrow step to a long shelf
      else { block(s, 1.5, 0.9); block(s + 1.5, 2.5, 2); mote(s + 2.75, 2, true); }
      if (g < 0) { block(24, 2, 1.2); mote(25, 1.2); }
      break;
    }
    case 'hops': case 'gale': {
      // Linked jumps over a lethal pit, pillar to pillar, rising and falling; the peaks' under the gale.
      const gale = section === 'gale', gm = gale ? LIMITS.gustGapMax : LIMITS.gapMax, n = 2 + (hard > 0.45 ? 1 : 0) + (hard > 0.8 && !gale ? 1 : 0);
      let u = 8.5; const P: [number, number, number][] = [], u0 = u, H = profile(n, -0.8, LOW);
      for (let i = 0; i < n; i++) {
        u += Math.max(LIMITS.gapMin, gap(gm)); const w = snap(form === 2 ? (i % 2 ? 1.5 : 3) : range(rng, 1.75, 2.5));
        P.push([u, w, H[i]]); u += w;
      }
      u = snap(u + Math.max(LIMITS.gapMin, gap(gm)));
      pit(u0, u - u0);
      for (const [a, b, t] of P) pillar(a, b, t);
      mote(u0 + 0.75, 1.2); mote(P[n - 1][0] + P[n - 1][1] / 2, P[n - 1][2]);
      sideWay(1.75, u, gale ? 3 : 4);
      if (gale) c.gusts.push([x0 + u0 - 3, x0 + Math.min(B, u + 2)]);
      if (hard > 0.4) foe(Math.min(CHUNK - 1, u + 1.5));
      break;
    }
    case 'trench': {
      // Pillars across a trench: the high way jumps along their tops, the low way runs the floor past its lights.
      const u0 = 7.5, u1 = 25; trench(u0, u1 - u0);
      let u = u0; let i = 0; const H = form === 1 ? [0.9, 0.1, -0.6, 0.2, 0.6] : form === 2 ? [0.2, 1.1, 0.2, 1.1, 0.4] : Array.from({ length: 6 }, () => range(rng, 0, 0.9));
      while (u < u1 - 5) { u += gap(); const w = snap(form === 2 && i === 1 ? 4.5 : range(rng, 1.75, 2.5)) + (i ? 0 : 1.5 * odd); if (u + w > u1 - 1.75 - 1) break; pillar(u, w, H[i % H.length], TRENCH - 1.2); if (i++ === 1) mote(u + w / 2, 0.9); u += w; }
      // The pillars are arches: cut them off above the floor so the low way passes under.
      for (const b of c.boxes) if (b.cy + b.hy > L - 0.7) { const top = b.cy + b.hy; b.hy = 0.3; b.cy = top - 0.3; b.kind = 'perch'; }
      mote(5.5);
      mote(u0 + 4, -TRENCH, true); mote(u0 + 10, -TRENCH, true);
      foe(u0 + 7);
      break;
    }
    case 'towers': {
      // Up a stair of blocks, across a lethal gap from the top of one tower to the next, and down; a perch above both.
      if (form === 1) { // the stair is on the far side: a drop from shelf to shelf over the gap
        const h = range(rng, 2, 2.4), g1 = gap(), g2 = gap(), a = snap(9.5 + g1), b = snap(a + 2.5 + g2);
        block(6 - odd, 1.5 + odd, 1.2); block(7.5, 2, h); pit(9.5, b - 9.5); pillar(a, 2.5, h - 0.8);
        block(b, 2, h - 1.4); block(b + 4.5, 3.5, 1.4);
        mote(a + 1.25, h - 0.8); mote(b + 1, h - 1.4);
        slab(b + 3, 1.75, 3); mote(b + 3.9, 3, true); slab(b - 0.5, 2, 4.7); mote(b + 0.5, 4.7, true); slab(a + 1, 2, 6); mote(a + 2, 6, true);
        foe(a + 1.5, h - 0.8); break;
      }
      if (form === 2) { // up across the gap, tower by tower, then the long step down
        const g1 = gap(), g2 = gap(), g3 = gap(), a = snap(8.5 + g1), b = snap(a + 2 + g2), e = snap(b + 2.5 + g3);
        block(6.5 - odd, 2 + odd, 1); pit(8.5, e - 8.5); pillar(a, 2, 1.9); pillar(b, 2.5, 2.8); block(e, 2, 1.6); block(e + 2, 2, 0.8);
        mote(a + 1, 1.9); mote(b + 1.25, 2.8);
        slab(a - 0.75, 1.75, 5); slab(b - 0.25, 2, 6.4); mote(b + 0.75, 6.4, true); slab(6.5, 1.5, 4); mote(7.2, 4, true); slab(4, 1.5, 2.5); mote(e + 4.8, 0.3);
        foe(b + 1.2, 2.8); break;
      }
      const h1 = range(rng, 1.1, 1.4), h2 = h1 + range(rng, 0.9, LIMITS.stepMax);
      block(6 - odd, 2 + odd, h1); block(8, 3, h2);
      const g1 = gap(), g2 = gap(), w2 = snap(range(rng, 2.5, 3.5)), h3 = h2 + range(rng, -0.8, 0.4), u2 = 11 + g1, u3 = u2 + w2 + g2;
      pit(11, u3 - 11);
      pillar(u2, w2, h3);
      const h4 = h3 + range(rng, -1.2, 0.2);
      block(u3, 2.25, h4); if (h4 > 1.5) block(u3 + 2.25, 1.75, h4 / 2);
      mote(11 + g1 / 2, h2 + 0.6); mote(u2 + w2 + g2 / 2, h3 + 0.5);
      // The high way starts back over the first step, clear of the jumps below it.
      slab(4.75, 1.75, h2 + 1.9); mote(5.6, h2 + 1.9, true);
      slab(8.25, 1.75, h2 + 3.7); slab(u2, 2.25, h3 + 4.1); mote(u2 + 1.1, h3 + 4.1, true);
      foe(u2 + w2 / 2, h3);
      break;
    }
    case 'shaft': {
      // In under an overhang, up between its face and the wall by wall jumps, then straight into a leap from the top.
      const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax)), H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * 0.75 * hard);
      const ov = 4, wf = snap(A + 1 + ov + w);
      c.boxes.push(box(x0 + A + 1, x0 + A + 1 + ov, L + LIMITS.headroom, L + H + 0.8, 'overhang'));
      solid(wf, 2.5, H, 'wall', 2); feature(A + 1, wf + 2.5);
      if (form === 1) { // a terrace beyond the wall, down in two steps
        const t = wf + 2.5; block(t, 3, H - 1.5); block(t + 3, 2.5, Math.max(0.6, H - 3)); mote(wf - w / 2, 1.6); mote(t + 1.5, H - 1.5);
        mote(A + 2, H + 0.8, true); mote(A + 3.5, H + 0.8, true);
        const q = snap(t + 5.5 + 3), gw = gap(); if (q + gw < CHUNK - 3) { pit(q, gw); mote(q + gw / 2, 0.6); }
        foe(t + 4.2, Math.max(0.6, H - 3)); break;
      }
      const g1 = gap(), p = snap(wf + 2.5 + g1), pw = form === 2 ? 3.75 : 2.25, g2 = gap();
      pit(wf + 2.5, g1 + pw + g2);
      pillar(p, pw, Math.max(0.4, H - 1.6));
      mote(wf - w / 2, 1.6); mote(p + pw / 2, Math.max(0.4, H - 1.6));
      // Over the overhang, back the way you came: lights only the climber sees.
      mote(A + 2, H + 0.8, true); mote(A + 3.5, H + 0.8, true);
      foe(Math.min(CHUNK - 1, p + pw + g2 + 1.5));
      break;
    }
    case 'tunnel': {
      // A low passage with holes in its floor; or over its roof, by the blocks at its mouth.
      if (form === 2) { // an arcade: three short roofs with sky between, a hole under each break
        const r = LIMITS.headroom + range(rng, 0.7, 1), U = [8.5, 14.5, 20.5];
        for (const [i, a] of U.entries()) { c.boxes.push(box(x0 + a, x0 + a + 3.75, L + r, L + r + 0.8, 'ceiling')); if (i % 2) mote(a + 1.9, r + 0.8, true); }
        const gw = Math.min(1.75, gap()); pit(12.5, gw); pit(18.5, gw); mote(12.5 + gw / 2, 0.4); mote(18.5 + gw / 2, 0.4);
        block(4 - odd, 1.75 + odd, 1.4); slab(6, 1.5, 2.8); mote(24, r + 0.8, true); foe(16.4); break;
      }
      const u0 = form === 1 ? 8.5 : 9.5, u1 = form === 1 ? 26 : 24, roof = LIMITS.headroom + range(rng, 0.7, 1.1);
      const g1 = Math.min(1.75, gap()), g2 = Math.min(1.75, gap());
      pit(13, g1); if (form === 1) { block(19, 2.5, 0.8); mote(20.2, 0.8); } else pit(18.5, g2); // a hole, then a sill to climb or a second hole
      c.boxes.push(box(x0 + u0, x0 + u1, L + roof, L + roof + 1, 'ceiling'));
      if (form === 1) { block(2.5 - odd, 1.25 + odd, 1); slab(4.5, 2.75, 2.2); } else { block(5 - odd, 1.75 + odd, 1.4); slab(7.25, 1.5, 2.8); }
      mote(13 + g1 / 2, 0.4); mote(22);
      mote(13.5, roof + 1, true); mote(20, roof + 1, true);
      foe(16.5); if (hard > 0.5) foe(21, roof + 1);
      break;
    }
    case 'chasm': {
      // A chasm only the dash crosses, along the ground or up from perch to perch; often a second gap after it.
      const w = snap(range(rng, LIMITS.dashGapMin, LIMITS.dashGapMin + (LIMITS.dashGapMax - LIMITS.dashGapMin) * hard));
      pit(8, w); mote(8 + w / 2, 1.4);
      const e = 8 + w;
      if (hard > 0.35) { const g2 = gap(), g3 = gap(); pit(e + 3.5, g2 + 2 + g3); pillar(e + 3.5 + g2, 2, range(rng, 0.2, 1.1)); mote(e + 4.5 + g2, 1.1); }
      else { block(e + 4, 3, 1.3); mote(e + 5.5, 1.3); }
      let [v, h] = climb(way === 'shelves' ? 0.5 : 1.25); v = Math.max(5.75, v - 1) + LIMITS.dashGapMin; h = Math.min(HIGH, h);
      for (let i = 0; i < 3; i++) { h = Math.min(HIGH, h + (i ? 1.75 : 1.2)); slab(v, 2, h); mote(v + 1, h, true); v += 2 + LIMITS.gapMax; }
      foe(e + 1.75);
      break;
    }
    case 'bridge': {
      // A rope bridge in the gale, a jump onto it and off it, and a ledge high over its middle.
      const g1 = LIMITS.gustGapMax, bl = snap(range(rng, 4.5, 6)), u0 = 8;
      if (form > 0) { // two short bridges, hung one over the other or with a spur between
        const b1 = 3.5, b2 = form === 1 ? 4.5 : 3.5, hA = form === 1 ? 0.6 : 0, hB = form === 1 ? -0.5 : 0.5, sp = form === 2 ? 1.75 + g1 : 0, b = u0 + g1 + b1 + g1 + sp, e = b + b2 + g1;
        pit(u0, e - u0); slab(u0 + g1, b1, hA, 'bridge'); if (sp) pillar(u0 + g1 + b1 + g1, 1.75, 0.2); slab(b, b2, hB, 'bridge');
        c.gusts.push([x0 + u0 - 3, x0 + Math.min(CHUNK - 1, e + 3)]); mote(u0 + g1 + 1.7, hA); mote(b + b2 / 2, hB); sideWay(1.5, e, 4); foe(b + b2 - 1, hB); break;
      }
      pit(u0, g1 + bl + g1);
      const deck = range(rng, -0.1, 0.4); slab(u0 + g1, bl, deck, 'bridge');
      c.gusts.push([x0 + u0 - 3, x0 + u0 + 2 * g1 + bl + 3]);
      mote(4.5); mote(u0 + g1 + bl - 1, 0.4); // the first lies on the way up to the gap: there may be a gust to wait out there
      sideWay(1.5, u0 + 2 * g1 + bl, 4);
      foe(u0 + g1 + bl - 1, deck);
      break;
    }
    case 'encounter': {
      const late = biome === 'core' && d >= 0.5;
      if (!late) { if (way === 'back') backPath(22.5, 3); else highPath(form === 1 ? 2.5 : 4.5, form === 2 ? 4 : 3); mote(way === 'back' ? 8 : 16); mote(way === 'back' ? 15 : 24); }
      else if (form === 0) { mote(8); mote(20); block(26, 1.75, 1.4); mote(26.9, 1.4, true); }
      else if (form === 1) { block(2.5, 2.5, 1.4); slab(6, 2, 3); slab(10, 2, 4.75); mote(11, 4.75, true); mote(14); mote(24); }
      else { mote(7); mote(17); block(23.5, 3, 1.1); block(26.5, 2, 2.2); mote(27.5, 2.2, true); }
      const cr = (n: number) => crawlers(n, late ? 8 : way === 'back' ? 6 : 12, late ? 20 : way === 'back' ? 22 : Math.min(B, CHUNK + 0.5 - CRAWLER.patrolRange - 2.1));
      if (biome === 'forest') cr(2 + Math.round(2.2 * hard));
      else if (biome === 'city') { cr(3 + Math.round(3 * hard)); for (let n = rng() < 0.3 + 0.5 * d ? 2 : 1; n > 0; n--) c.flyers.push(x0 + range(rng, 12, B)); }
      else if (biome === 'caverns') { cr(3 + Math.round(3 * hard)); for (let n = rng() < hard ? 2 : 1; n > 0; n--) c.shards.push(x0 + range(rng, 14, B)); c.flyers.push(x0 + range(rng, 12, B)); }
      else {
        // Swarms that die to one blow: twenty and more on the peaks, thirty and more in the late core.
        cr(1 + Math.round(hard * rng()));
        const n = late ? 30 + Math.floor(rng() * 12) : 20 + Math.floor(rng() * 8), sa = 10, sb = B - 1;
        for (let i = 0; i < n; i++) c.swarm.push(x0 + sa + ((sb - sa) * (i + 0.2 + 0.6 * rng())) / n);
        for (let k = (late ? 8 : 4) + Math.floor(rng() * 3); k > 0; k--) c.swarmFlyers.push(x0 + range(rng, 10, B - 2));
        if (biome === 'peaks') { for (let k = rng() < 0.3 + 0.5 * d ? 2 : 1; k > 0; k--) c.striders.push(x0 + range(rng, 14, B - 4)); c.flyers.push(x0 + range(rng, 12, B - 4)); }
      }
      foe(22);
      break;
    }
    case 'boughs': {
      // Charred boughs that crumble under you. First over a trench; then in a chain with solid ground between; then alone.
      const w = 2.25;
      if (stage === 0) {
        const u0 = 8, u1 = 25; trench(u0, u1 - u0);
        const H = [[0.2, 0.6, 0.4], [0.6, 0.1, 0.7], [0, 0.5, 0.9]][form]; H.forEach((t, i) => mover('bough', 9.5 + 4.5 * i, w + 0.5, t, t)); slab(22, 1.25, 0.2);
        mote(5.5); mote(15.4, 0.6); mote(12, -TRENCH, true); mote(19, -TRENCH, true);
      } else {
        const u0 = 7.5, n = stage === 1 ? 3 : 4; let u = u0; const rest = stage === 1 ? form : 9, P: [number, number][] = [], H = profile(n, -0.6, LOW);
        for (let i = 0; i < n; i++) {
          u = snap(u + gap()); const h = H[i];
          if (i === rest) P.push([u, h]); else mover('bough', u, w, h, h);
          if (i === 0 || i === n - 1) mote(u + w / 2, h);
          u += w;
        }
        u = snap(u + gap()); pit(u0, u - u0); for (const [a, t] of P) pillar(a, w, t);
        sideWay(1.25, u, 5, 'bough');
        foe(Math.min(CHUNK - 1, u + 1.5));
      }
      break;
    }
    case 'tide': {
      // The tide: a channel crossed on what floats, up at the rims when it is high and down by the bed when it is low;
      // the high water reaches the perches, the low bares a step out by the far rim.
      const u0 = 8;
      const cause = (a: number, b: number) => { c.boxes.push(box(x0 + a, x0 + b, L - PIT_DEPTH - 2, L - LIMITS.stepMax, 'step')); };
      if (stage === 0) { // a safe bridge over it all, the rafts riding beside it: watch the water work
        pit(u0, 15); slab(u0 + 1.5, 3, 0.2); slab(u0 + 10.5, 3, 0.2);
        mover('raft', u0 + 6, 3, 0.1 - TIDE.lo + TIDE.hi, 0.1);
        cause(u0 + 5, u0 + 10); mote(u0 + 3, 0.2); mote(u0 + 12, 0.2);
        mote(u0 + 5.5, -LIMITS.stepMax, true); mote(u0 + 9.5, -LIMITS.stepMax, true);
      } else {
        const n = stage === 1 ? 3 : 4; let u = u0; const spans: number[] = [];
        for (let i = 0; i < n; i++) {
          u = snap(u + gap(LIMITS.gapMax - 0.25)); const w = 2.25;
          if (form === 1 ? i < n / 2 : i % 2 === (form === 0 ? 1 : 0)) mover('debris', u, w, 0.1 - TIDE.lo + TIDE.hi, 0.1); else mover('raft', u, w, 0.1 - TIDE.lo + TIDE.hi, 0.1);
          if (i === 0 || i === n - 1) mote(u + w / 2, 0.3);
          spans.push(u); u += w;
        }
        u = snap(u + gap(LIMITS.gapMax - 0.25)); pit(u0, u - u0);
        // Never shut: at low water it is crossed down on the bed, and climbed out of by this step the high tide drowns.
        c.boxes.push(box(x0 + u - 1, x0 + u, L - PIT_DEPTH - 2, L - 1.1, 'step'));
        sideWay(1.5, u, 4);
        foe(Math.min(CHUNK - 1, u + 1.5)); if (stage === 2) foe(5.5);
      }
      break;
    }
    case 'lumes': {
      // A dead crystal and the ghosts of platforms: strike it, and they hold for a few seconds.
      const key = (u: number, h: number, group: number) => c.keys.push({ x: x0 + u, y: L + h, group });
      const G = index * 10;
      key(6.75, 0, G);
      if (stage === 0) {
        trench(8.5, 16); [[0.2, 0.7, 0.3], [0.8, 0.4, 0], [0, 0.5, 0.9]][form].forEach((t, i) => mover('lume', 10.25 + 4.25 * i, 2.5, t, t, { group: G }));
        mote(5); mote(15.75, 0.7); mote(13.5, -TRENCH, true); mote(19, -TRENCH, true);
      } else {
        const u0 = 8.5; let u = u0, h = form === 1 ? -0.6 : 0, j = 0;
        const run = (n: number, group: number) => { for (let i = 0; i < n; i++) { u = snap(u + gap()); const w = form === 2 && j % 2 ? 3 : 2; h = form === 1 ? Math.min(LOW, h + 0.5) : form === 2 ? (j % 2 ? LOW : -0.5) : Math.max(-0.6, Math.min(LOW, h + range(rng, -0.7, 0.9))); j++; mover('lume', u, w, h, h, { group }); u += w; } };
        run(2, G); mote(u - 1, h);
        if (stage === 2) { u = snap(u + gap()); const a = u; pillar(u, 2.5, h); key(u + 2, h, G + 1); mote(a + 0.6, h); u += 2.5; run(1, G + 1); }
        else mote(u0 + 0.75, 1);
        u = snap(u + gap()); pit(u0, u - u0);
        // The high way: more of the same light, climbing.
        let [v, hh] = climb(way === 'shelves' ? 0.5 : 1); hh = Math.min(hh, HIGH); for (let i = 0; i < 4; i++) { hh = Math.min(HIGH, hh + 1.75); mover('lume', v, 2, hh, hh, { group: G }); if (i % 2) mote(v + 1, hh, true); v = snap(v + 2 + LIMITS.gapMax); }
        foe(Math.min(CHUNK - 1, u + 1.5));
      }
      break;
    }
    case 'draught': {
      // Updraughts: columns of rising snow that carry a jump onto ledges nothing else reaches.
      const up = (a: number, b: number) => c.gravity.push([x0 + a, x0 + b, GRAVITY.light]);
      const h = range(rng, LIMITS.lightStepMin, LIMITS.lightStepMax);
      if (stage === 0) {
        up(8, 15); block(14, form === 1 ? 3 : 5, h); block(form === 1 ? 17 : 19, form === 1 ? 4 : 2, h / 2);
        mote(11, 2.2); mote(16, h); slab(9.5, 1.75, h + 1.6); mote(10.4, h + 1.6, true); slab(20, 2, h + 0.6); mote(21, h + 0.6, true);
      } else {
        // Off the rim, up the column over the chasm, onto the far shoulder; then down, and the wind again.
        const w = snap(range(rng, LIMITS.lightGapMin - 0.75, LIMITS.lightGapMin));
        up(5, 8 + w + 0.5); pit(8, w); pillar(8 + w, 3, stage === 1 ? 1.8 : 2.2);
        const e = 11 + w, g2 = LIMITS.gustGapMax; pit(e, g2 + 2 + g2); pillar(e + g2, 2, 0.8);
        if (stage === 2) c.gusts.push([x0 + e - 1, x0 + e + 2 * g2 + 4]);
        mote(8 + w / 2, 2.4); mote(e + g2 + 1, 0.8);
        slab(5.5, 1.75, 3.4); mote(6.4, 3.4, true); slab(8 + w, 2, 4.7); mote(9 + w, 4.7, true);
        foe(e - 1.2, stage === 1 ? 1.8 : 2.2);
      }
      break;
    }
    case 'channel': {
      // Molten channels crossed on lifts that rise and sink out of step; later with the pull turned light over them.
      const n = stage === 0 ? 1 : 2, lw = 2.25, G = LIMITS.liftGap, u0 = 8; let u = u0;
      const lifts = (k: number, rise: number) => { for (let i = 0; i < k; i++) { u += G; c.lifts.push({ cx: x0 + u + lw / 2, hx: lw / 2, y0: L - 0.55, y1: L - 0.55 + rise, period: range(rng, 3.6, 5), phase: i * 0.5 + rng() * 0.2 }); u += lw; } u += G; };
      lifts(form === 2 && stage > 0 ? 1 : n, LIMITS.liftRise); let e = u;
      if (stage > 0) { pillar(u, 2.25, form === 1 ? -0.4 : 0.4); u += 2.25; mote(u - 1.1, 0.4); lifts(form === 2 ? 2 : 1, LIMITS.liftRise); e = u; } else { block(u + 4, 3, 1.3); mote(u + 5.5, 1.3); }
      pit(u0, e - u0); mote(u0 + G + lw / 2, 0.6);
      sideWay(1.5, e, 4, undefined, stage === 2 ? HIGH + 1.5 : HIGH); // clear of the long jumps the light pull gives
      if (stage === 2) c.gravity.push([x0 + 5, x0 + e + 1, GRAVITY.light]);
      foe(Math.min(CHUNK - 1, e + 1.5));
      break;
    }
    case 'heavy': {
      // The pull doubled: low steps and short hops only, over molten notches; the high way starts before it.
      let u = 8; const z0 = 6;
      if (form === 1) { block(u, 2, LIMITS.heavyStepMax); block(u + 2, 2, 2 * LIMITS.heavyStepMax); block(u + 4, 1.5, LIMITS.heavyStepMax); u += 7.5; } else { block(u, form === 2 ? 4 : 2.5, LIMITS.heavyStepMax); u += form === 2 ? 6 : 4.5; }
      for (let k = 0; k < (form ? 2 : 3); k++) { const gw = LIMITS.heavyGapMax; pit(u, gw); if (k !== 1 || form) mote(u + gw / 2, 0.3); u = snap(u + gw + range(rng, 2, 3)); }
      c.gravity.push([x0 + z0, x0 + Math.min(B, u), GRAVITY.heavy]);
      block(1 - odd, 1.75 + odd, 1.4); slab(3.5, 1.75, 2.8); slab(6.5, 1.75, 3.5); mote(7.4, 3.5, true); slab(9.25, 2, 3.2); mote(10.25, 3.2, true);
      foe(Math.min(B, u));
      break;
    }
    case 'light': {
      // The pull halved: a ledge no plain jump reaches, then a channel as wide, and perches higher still.
      const hi = range(rng, LIMITS.lightStepMin, LIMITS.lightStepMax), gw = snap(range(rng, LIMITS.lightGapMin, LIMITS.lightGapMax));
      block(9 - odd, (form === 1 ? 2.5 : 5) + odd, hi); block(form === 1 ? 11.5 : 14, form === 1 ? 4.25 : 1.75, form === 2 ? hi - 1 : hi / 2); pit(18, gw);
      c.gravity.push([x0 + 5, x0 + B, GRAVITY.light]);
      mote(7.5, 1.8); mote(18 + gw / 2, 1.6);
      slab(13, 1.75, hi + 2.4); mote(13.9, hi + 2.4, true); slab(17.5, 2, hi + 1.6); mote(18.5, hi + 1.6, true);
      foe(form === 1 ? 10 : 11.5, hi);
      break;
    }
  }
  if (section !== 'rest' && rng() < 0.6) mark(rng() < 0.5 ? range(rng, 1, 3) : range(rng, B, B + 2.5));
  return c;

  /** The forest's lesson strip: a block to hop, crawlers, a wall-jump shaft, a notch, a ledge with a perch above it. */
  function tutorial(): void {
    c.section = 'tutorial';
    const inC = (x: number) => x >= x0 && x < x1, put = (x: number, y: number, side = false) => { if (inC(x)) c.motes.push({ x, y: y + 1.1, side }); };
    const h = (x: number) => at(x - x0);
    const stand = (a: number, b: number, rise: number) => { const top = maxIn(a - x0, b - x0) + rise; c.boxes.push(box(a, b, minIn(a - x0, b - x0) - 2, top, 'step')); feature(a - x0, b - x0); return top; };
    for (const x of [33, 42, 122]) if (inC(x)) c.crawlers.push(x);
    if (inC(START_X)) {
      c.rest = START_X; landmark('brazier', 5, -1.4);
      put(10, h(10)); const t = stand(17, 19.5, 0.8); put(18.2, t); c.boxes.push(box(21, 23, t + 0.9, t + 1.4, 'perch')); put(22, t + 1.4, true);
    }
    if (inC(50)) put(52, h(52));
    if (inC(70)) {
      const top = base(70) + 4.2, wf = 69.5, w = 2.0;
      c.boxes.push(box(wf, 70.5, top - 6, top, 'wall'));
      const o1 = wf - w, o0 = o1 - 5, clr = maxIn(o0 - x0, wf - x0) + LIMITS.headroom;
      c.boxes.push(box(o0, o1, clr, top + 0.8, 'overhang'));
      feature(o0 - x0, 70.5 - x0);
      put(64, top + 0.8, true); put(68.5, h(68.5) + 1.6); put(76, h(76));
      // A hollow to jump, shallow enough to climb out of.
      const rim = h(84); flatten(84 - x0, 86 - x0, 3, rim);
      for (let k = Math.round((84 - x0) / STEP) + 1; k < Math.round((86 - x0) / STEP); k++) heights[k] = rim - 1.2;
      feature(84 - x0, 86 - x0); put(85, rim + 0.8);
      stand(90, 92.5, 0.9); put(91.2, h(91.2) + 1);
    }
    if (inC(106)) {
      // The strip's ledge height, capped so it stays a single jump from the ground in front of it on every seed.
      const top = Math.min(Math.max(base(100), base(106), base(112)) + 1.4, minIn(96 - x0, 100 - x0) + LIMITS.stepMax);
      c.boxes.push(box(100, 112, -12, top, 'step'));
      feature(100 - x0, 112 - x0);
      c.boxes.push(box(103, 105.5, top + 1.0, top + 1.5, 'perch'), box(107.5, 109.5, top + 2.1, top + 2.6, 'perch'));
      put(102, top); put(108.5, top + 2.6, true); put(118, h(118));
    }
  }
}

/** The whole level of one seed: chunks generated on demand and kept, plus queries over the play plane. */
export class LevelData {
  readonly seed: number;
  readonly biome: Biome;
  private readonly cache = new Map<number, ChunkData>();
  readonly arena: Arena;
  constructor(seed: number, biome: Biome = 'forest') {
    this.seed = normalizeSeed(seed); this.biome = biome;
    const a = this.chunk(LEVEL_CHUNKS - 1);
    this.arena = { x0: LEVEL_X1 - ARENA_CHUNKS * CHUNK + 10, x1: LEVEL_X1 - 1, floor: a.heights[0] };
  }
  /** A block the high tide covers deep enough to drown on: footing for now, never a place to come back to. */
  private drowns(c: ChunkData, b: Box): boolean { return c.pits.some((p) => !!p.tidal && b.cx > p.x0 && b.cx < p.x1 && b.cy + b.hy < p.water! - WATER_KILL); }
  /** A box (a bridge, a ledge) whose top is under feet at (x, feetY), within 0.3 m, and stays above the tide. */
  boxUnder(x: number, feetY: number): boolean {
    const i = Math.floor((x - LEVEL_X0) / CHUNK);
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS && this.chunk(j).boxes.some((b) => Math.abs(x - b.cx) < b.hx && Math.abs(feetY - (b.cy + b.hy)) < 0.3 && !this.drowns(this.chunk(j), b))) return true;
    return false;
  }
  /** A box whose top lies at or below feetY (within 0.3 m above) at x: something to land on, above the tide. */
  boxBelow(x: number, feetY: number): boolean {
    const i = Math.floor((x - LEVEL_X0) / CHUNK);
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS && this.chunk(j).boxes.some((b) => Math.abs(x - b.cx) < b.hx && b.cy + b.hy <= feetY + 0.3 && !this.drowns(this.chunk(j), b))) return true;
    return false;
  }
  /** The pit (gap, water or lava) whose span holds x, if any. */
  pitAt(x: number): Pit | undefined {
    const i = Math.floor((x - LEVEL_X0) / CHUNK);
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS) { const p = this.chunk(j).pits.find((q) => x > q.x0 && x < q.x1); if (p) return p; }
    return undefined;
  }

  chunk(i: number): ChunkData {
    let c = this.cache.get(i);
    if (!c) { c = generateChunk(this.seed, i, this.biome); this.cache.set(i, c); }
    return c;
  }
  static indexAt(x: number): number { return Math.min(LEVEL_CHUNKS - 1, Math.max(0, Math.floor((x - LEVEL_X0) / CHUNK))); }
  /** Play-plane height (pit floors included), linear between samples. Beyond the level: the end samples. */
  height(x: number): number {
    const c = this.chunk(LevelData.indexAt(x));
    const f = Math.min(SAMPLES, Math.max(0, (x - c.x0) / STEP)), k = Math.min(SAMPLES - 1, Math.floor(f));
    return c.heights[k] + (c.heights[k + 1] - c.heights[k]) * (f - k);
  }
  /** The tide now (0 low .. 1 high): the game sets it every tick; at rest it stands high, the worst case. */
  tide = 1;
  /** A pit's water surface now. */
  waterOf(p: Pit): number { return p.tidal ? p.water! - (TIDE.lo - TIDE.hi) * (1 - this.tide) : p.water!; }
  /** Feet below this die: inside a pit, PIT_KILL under its rims; elsewhere far below the ground. */
  killY(x: number): number {
    const c = this.chunk(LevelData.indexAt(x));
    for (const p of c.pits) if (x > p.x0 && x < p.x1) {
      if (p.shallow) break;
      return p.water !== undefined ? this.waterOf(p) - WATER_KILL : p.floor + PIT_DEPTH - PIT_KILL;
    }
    return this.height(x) - 30;
  }
  /** The top of what kills at x: a flooded pit's visible surface (water, lava), else killY. */
  lethalTop(x: number): number {
    const c = this.chunk(LevelData.indexAt(x));
    for (const p of c.pits) if (x > p.x0 && x < p.x1 && !p.shallow && p.water !== undefined) return this.waterOf(p);
    return this.killY(x);
  }
  /** Start of the gust zone over x (storm peaks), or NaN outside every zone. */
  gustZone(x: number): number {
    for (const z of this.chunk(LevelData.indexAt(x)).gusts) if (x >= z[0] && x <= z[1]) return z[0];
    return NaN;
  }
  /** Gravity factor over x (the core's zones), 1 outside every zone. */
  gravityAt(x: number): number {
    for (const z of this.chunk(LevelData.indexAt(x)).gravity) if (x >= z[0] && x <= z[1]) return z[2];
    return 1;
  }
  /** Checkpoints in order. */
  /** Power-ups: one at every rest spot (3 m past the checkpoint, on the rest's open ground), kinds cycling from the seed. */
  powerUps(): { x: number; kind: 'overcharge' | 'swarm' | 'prism' | 'magnet' | 'phoenix' }[] {
    const K = ['overcharge', 'swarm', 'prism', 'magnet', 'phoenix'] as const;
    return this.restSpots().filter((r) => r > START_X + 10).map((r, k) => ({ x: r + 3, kind: K[(this.seed + k) % K.length] }));
  }

  restSpots(): number[] {
    const out: number[] = [];
    for (let i = 0; i < LEVEL_CHUNKS; i++) { const r = this.chunk(i).rest; if (r !== null) out.push(r); }
    return out;
  }
}

/** Any number to a seed every generator accepts: a positive integer up to 2^31-1 (modulo indexing needs it positive). */
export function normalizeSeed(n: number): number {
  if (Number.isInteger(n) && n >= 1 && n <= 2147483647) return n;
  if (!Number.isFinite(n)) return 1;
  return Math.trunc(Math.abs(n)) % 2147483647 || 1;
}
