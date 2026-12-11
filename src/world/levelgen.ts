// The ash-forest level as pure data: a run of chunks, each generated from (seed, chunk index) alone, so any chunk
// can be built in any order and always comes out the same. Terrain is a seeded base height (the Milestone 1 ground)
// plus per-section edits that return to zero on flat pads at both chunk ends, so neighbouring chunks always meet.
// Obstacles stay inside the movement envelope (envelope.ts) for run, jump and wall jump, with margins; Flare Dash
// is never required. scripts/check-level.ts proves it by search over many seeds.
// Pure and erasable TypeScript (no three, no Rapier): Node runs it under type stripping.
import { fbm2, mulberry32, valueNoise2D, type Rng } from '../rng.ts';
import { CRAWLER } from '../game/combat.ts';
import { ENVELOPE } from './envelope.ts';

/** Terrain sample spacing (m), chunk length (m), samples per chunk. */
/** The forest tutorial's wall and ledge (prompts teach them near these x). */
export const LEVEL = { wallX: 70, ledgeX0: 100, ledgeX1: 112 };
export const STEP = 0.25;
export const CHUNK = 32;
export const SAMPLES = CHUNK / STEP;
/** Level extent: chunk 0 starts at LEVEL_X0. The first TUTORIAL_CHUNKS reproduce the Milestone 2 test strip;
 * the last ARENA_CHUNKS are the boss arena. */
export const LEVEL_X0 = -96;
export const LEVEL_CHUNKS = 44;
export const TUTORIAL_CHUNKS = 9;
export const ARENA_CHUNKS = 2;
/** The city's opening chunks: the start street (START_X lies in chunk 3). */
export const CITY_INTRO = 4;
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
  gapMax: Math.floor((ENVELOPE.flatReach - 0.35) * 0.78 / STEP) * STEP,          // ≈ 1.75 m of 2.8 m reach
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
/** A rising and sinking platform (the core): top between y0 and y1, eased, on the world clock. */
export interface Lift { cx: number; hx: number; y0: number; y1: number; period: number; phase: number }
export const LIFT_THICK = 0.5;
export function liftTop(l: Lift, t: number): number { return l.y0 + (l.y1 - l.y0) * (0.5 - 0.5 * Math.cos(2 * Math.PI * (t / l.period + l.phase))); }

/** Axis-aligned block on the play plane: centre (cx, cy), half extents (hx, hy). */
export type BoxKind = 'wall' | 'step' | 'overhang' | 'ceiling' | 'end' | 'bridge';
export interface Box { cx: number; cy: number; hx: number; hy: number; kind: BoxKind }
/** Objects the player relights. `id` is stable and derived from seed, kind and position; ry: the prop's turn. */
export type LandmarkKind = 'brazier' | 'lamp' | 'emberTree' | 'streetLamp' | 'crystal' | 'beacon' | 'hearth';
export interface Landmark { id: string; kind: LandmarkKind; x: number; y: number; z: number; ry: number }
/** water: surface height of flooded pits (city); shallow: a wading pool whose floor is walkable, not a hazard. */
export interface Pit { x0: number; x1: number; floor: number; ember: boolean; water?: number; shallow?: boolean }
export type Section = 'tutorial' | 'rolling' | 'gap' | 'steps' | 'shaft' | 'cave' | 'encounter' | 'rest' | 'arena'
  | 'street' | 'rooftops' | 'flooded' | 'collapsed' | 'interior'
  | 'ledges' | 'bridge' | 'chasm' | 'tunnel' | 'hollow'
  | 'ridge' | 'climb' | 'exposed'
  | 'flow' | 'channel' | 'heavy' | 'light';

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
  /** Mote positions (x) on open ground: two per chunk, from their own random salt. */
  motes: number[];
  /** Where the generator before the one-metre spacing put this chunk's motes (old saves name them by those x). */
  legacyMotes: number[];
  /** Gust zones (storm peaks): x spans where the gale gusts in its cycle (controller.ts GUST). */
  gusts: [number, number][];
  /** The core: rising and sinking platforms over lava channels, and gravity zones (x span, factor: <1 light, >1 heavy). */
  lifts: Lift[];
  gravity: [number, number, number][];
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

/** Builds one chunk. Pure: the result depends only on (seed, index). */
export function generateChunk(seed: number, index: number, biome: Biome = 'forest'): ChunkData {
  const base = baseHeight(seed, biome);
  const x0 = LEVEL_X0 + index * CHUNK, x1 = x0 + CHUNK;
  const rng = chunkRng(seed, index, 1);
  const heights = new Float32Array(SAMPLES + 1);
  for (let k = 0; k <= SAMPLES; k++) heights[k] = base(x0 + k * STEP);
  const c: ChunkData = { index, x0, x1, section: 'rolling', difficulty: 0, heights, boxes: [], pits: [], features: [], crawlers: [], flyers: [], shards: [], striders: [], swarm: [], swarmFlyers: [], rest: null, landmarks: [], motes: [], legacyMotes: [], gusts: [], lifts: [], gravity: [] };
  const at = (u: number) => heights[Math.round(u / STEP)];
  const maxIn = (u0: number, u1: number) => { let m = -Infinity; for (let k = Math.floor(u0 / STEP); k <= Math.ceil(u1 / STEP); k++) m = Math.max(m, heights[Math.min(SAMPLES, Math.max(0, k))]); return m; };
  const minIn = (u0: number, u1: number) => { let m = Infinity; for (let k = Math.floor(u0 / STEP); k <= Math.ceil(u1 / STEP); k++) m = Math.min(m, heights[Math.min(SAMPLES, Math.max(0, k))]); return m; };
  const feature = (u0: number, u1: number) => c.features.push([x0 + u0, x0 + u1]);
  const landmark = (kind: LandmarkKind, u: number, z: number) => (kind = biome === 'caverns' ? 'crystal' : biome === 'peaks' ? 'beacon' : biome === 'core' ? 'hearth' : kind, c.landmarks.push({ id: `${seed}:${biome === 'forest' ? '' : biome + ':'}${kind}:${Math.round((x0 + u) * 100)}`, kind, x: x0 + u, y: at(u), z, ry: mulberry32(index * 31 + x0 + u)() * 6.28 }));
  // Flattens [u0, u1] to the height at its middle, easing over `ease` metres on each side (inside the chunk).
  const flatten = (u0: number, u1: number, ease: number, level = at((u0 + u1) / 2)) => {
    for (let k = 0; k <= SAMPLES; k++) {
      const u = k * STEP;
      const w = Math.min(smooth((u - (u0 - ease)) / ease), smooth(((u1 + ease) - u) / ease));
      heights[k] += (level - heights[k]) * w;
    }
  };
  const pit = (u0: number, w: number, water = false) => {
    const rim = Math.min(at(u0), at(u0 + w)), floor = rim - PIT_DEPTH;
    for (let k = Math.round(u0 / STEP) + 1; k < Math.round((u0 + w) / STEP); k++) heights[k] = floor;
    c.pits.push({ x0: x0 + u0, x1: x0 + u0 + w, floor, ember: !water && rng() < 0.5, ...(water ? { water: rim - WATER_DROP } : {}) });
    feature(u0, u0 + w);
  };
  // A wading pool: the street dips WADE_DEPTH over [u0, u1] on gentle ramps and floods; walkable, not a hazard.
  const wade = (u0: number, u1: number) => {
    const lvl = at((u0 + u1) / 2);
    flatten(u0 - 2, u1 + 2, 2, lvl);
    for (let k = 0; k <= SAMPLES; k++) { const u = k * STEP; heights[k] -= WADE_DEPTH * Math.min(smooth((u - u0 + 1.5) / 1.5), smooth((u1 + 1.5 - u) / 1.5)); }
    c.pits.push({ x0: x0 + u0 - 1.5, x1: x0 + u1 + 1.5, floor: lvl - WADE_DEPTH, ember: false, water: lvl - WADE_DEPTH + WADE_WATER, shallow: true });
  };
  // Crawlers in [u0, u1], kept clear of every obstacle by their patrol range plus room to fight.
  const crawlers = (n: number, u0: number, u1: number) => {
    const clear = CRAWLER.patrolRange + 3;
    for (let tries = 0; tries < 20 && n > 0; tries++) {
      const u = range(rng, u0, u1), x = x0 + u;
      if (c.features.some(([a, b]) => x > a - clear && x < b + clear)) continue;
      if (c.crawlers.some((o) => Math.abs(o - x) < 2.5)) continue;
      c.crawlers.push(x); n--;
    }
  };

  // Motes: two per chunk on open ground, clear of pits, obstacles and blocks, floating 1.1 m above the ground. Every
  // section places them, the tutorial strip included (it returned before this once, so the first 200 m had none).
  const placeMotes = () => {
    const mrng = chunkRng(seed, index, 7);
    for (let n = 0; n < 2; n++) {
      for (let tries = 0; tries < 12; tries++) {
        const u = 4 + mrng() * (CHUNK - 8), x = x0 + u, y = at(u) + 1.1;
        if (c.pits.some((p) => x > p.x0 - 1 && x < p.x1 + 1)) continue;
        if (c.features.some(([a, b]) => x > a - 1 && x < b + 1)) continue;
        if (c.boxes.some((b) => Math.abs(x - b.cx) < b.hx + 0.6 && b.cy - b.hy < y + 0.4 && b.cy + b.hy > y - 0.4)) continue;
        if (c.motes.some((m) => Math.abs(m - x) < 1)) continue; // a metre apart: ids round x to 1 cm, two at 570.479 were one
        c.motes.push(x);
        break;
      }
    }
    // The same draws without the spacing rule: the layout older saves were written against.
    const lrng = chunkRng(seed, index, 7); c.legacyMotes = [];
    for (let n = 0; n < 2; n++) {
      for (let tries = 0; tries < 12; tries++) {
        const u = 4 + lrng() * (CHUNK - 8), x = x0 + u, y = at(u) + 1.1;
        if (c.pits.some((p) => x > p.x0 - 1 && x < p.x1 + 1)) continue;
        if (c.features.some(([a, b]) => x > a - 1 && x < b + 1)) continue;
        if (c.boxes.some((b) => Math.abs(x - b.cx) < b.hx + 0.6 && b.cy - b.hy < y + 0.4 && b.cy + b.hy > y - 0.4)) continue;
        c.legacyMotes.push(x);
        break;
      }
    }
  };

  if (index === 0) { // level start: a cliff the player cannot leave by
    c.section = 'tutorial';
    c.boxes.push(box(x0 - 1, x0, at(0) - 20, at(0) + 40, 'end'));
  }
  if (biome !== 'forest' && index < CITY_INTRO) {
    // The city (and the caverns) open on a quiet stretch: the start's rest spot and nothing to fight.
    if (index === 0) c.section = 'tutorial';
    else c.section = 'rest';
    if (START_X >= x0 && START_X < x1) { c.rest = START_X; flatten(START_X - x0 - 6, START_X - x0 + 6, 3); landmark(biome === 'city' ? 'streetLamp' : 'brazier', START_X - x0 + 2, -1.4); }
    placeMotes();
    return c;
  }
  if (biome === 'forest' && index < TUTORIAL_CHUNKS) {
    // The Milestone 2 test strip on the seed's own ground: the stump at x 2.3, the crawlers at 33, 42, 127, 146,
    // a wall at x 70 (now the far face of a wall-jump shaft under an overhang) and a ledge at x 100-112.
    c.section = 'tutorial';
    const inC = (x: number) => x >= x0 && x < x1;
    for (const x of [33, 42, 127, 146]) if (inC(x)) c.crawlers.push(x);
    if (inC(START_X)) { c.rest = START_X; landmark('brazier', START_X - 9 - x0, -1.4); }
    if (inC(176)) { c.rest = 176; flatten(176 - x0 - 4, 176 - x0 + 4, 3); landmark('brazier', 176 - x0 + 1.5, -1.3); }
    if (inC(70)) {
      const top = base(70) + 4.2, wf = 69.5, w = 2.0;
      c.boxes.push(box(wf, 70.5, top - 6, top, 'wall'));
      const o1 = wf - w, o0 = o1 - 5, clr = maxIn(o0 - x0, wf - x0) + LIMITS.headroom;
      c.boxes.push(box(o0, o1, clr, top + 0.8, 'overhang'));
      feature(o0 - x0, 70.5 - x0);
    }
    if (inC(106)) {
      // The strip's ledge height, capped so it stays a single jump from the ground in front of it on every seed.
      const top = Math.min(Math.max(base(100), base(106), base(112)) + 1.4, minIn(96 - x0, 100 - x0) + LIMITS.stepMax);
      c.boxes.push(box(100, 112, -12, top, 'step'));
      feature(100 - x0, 112 - x0);
    }
    placeMotes();
    return c;
  }

  const first = biome === 'forest' ? TUTORIAL_CHUNKS : CITY_INTRO;
  const g = index - first, gens = LEVEL_CHUNKS - ARENA_CHUNKS - first;
  const d = c.difficulty = Math.min(1, g / (gens - 1));
  if (index >= LEVEL_CHUNKS - ARENA_CHUNKS) {
    // Boss arena: one flat floor across both chunks, reached by a ramp in the first; a cliff closes the end.
    c.section = 'arena';
    const level = base(LEVEL_X1 - ARENA_CHUNKS * CHUNK + 10);
    if (index === LEVEL_CHUNKS - ARENA_CHUNKS) flatten(10, CHUNK + 10, 8, level); else flatten(-10, CHUNK, 1e-3, level);
    if (index === LEVEL_CHUNKS - 1) c.boxes.push(box(x1 - 1, x1 + 1, level - 20, level + 40, 'end'));
    return c;
  }

  if (biome === 'city') { citySections(); placeMotes(); return c; }
  if (biome === 'caverns') { cavernSections(); placeMotes(); return c; }
  if (biome === 'peaks') { peakSections(); placeMotes(); return c; }
  if (biome === 'core') { coreSections(); placeMotes(); return c; }
  // The core: a basalt causeway over the molten sea. Lava notches and channels are lethal (with respawn); channels too
  // wide to jump are crossed on rising and sinking lifts, passable at every height of their travel; gravity zones,
  // telegraphed, either lighten the body (a step-up or a channel only a light jump clears) or weigh it down (small
  // steps and gaps sized for the heavy jump); dash chasms and chimneys as before. The second half is a power fantasy:
  // wide flat arenas with swarms of thirty and more that die to one blow.
  function coreSections(): void {
    let section: Section;
    const late = d >= 0.5;
    if (g % 6 === 3) section = 'rest';
    else {
      const w: [Section, number][] = late
        ? [['encounter', 2.6], ['flow', 0.6], ['channel', 0.7], ['heavy', 0.5], ['light', 0.6], ['chasm', 0.4]]
        : [['flow', 1.0], ['channel', 1.0], ['heavy', 0.8], ['light', 0.8], ['chasm', 0.5], ['climb', 0.5], ['encounter', 0.7]];
      let t = rng() * w.reduce((a, [, v]) => a + v, 0);
      section = w[w.length - 1][0];
      for (const [k, v] of w) { if ((t -= v) < 0) { section = k; break; } }
    }
    c.section = section;
    const A = PAD, B = CHUNK - PAD;
    const hearth = (u: number) => landmark('hearth', u, -range(rng, 1.6, 2.4));
    // A lava pit: lethal at its surface, just under the rims.
    const lava = (u: number, w: number) => { pit(u, w, true); c.pits[c.pits.length - 1].water = Math.min(at(u - 0.25), at(u + w + 0.25)) - 0.8; };
    switch (section) {
      case 'flow': {
        // Along the causeway: steps up and down, and a lava notch or two.
        flatten(A, B, 3.5);
        let u = snap(range(rng, A + 1, A + 3)), prev = maxIn(u - 2, u);
        const u0 = u;
        for (let i = 0; i < 3; i++) {
          const wd = snap(range(rng, 2.5, 4)), rise = i === 2 ? -range(rng, 0.6, LIMITS.stepMax) : range(rng, 0.5, LIMITS.stepMax);
          const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.4);
          if (top - prev > LIMITS.stepMax || u + wd > B - 9) break;
          c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, top, 'step'));
          prev = top; u += wd;
        }
        feature(u0, u);
        for (let k = 0; k < 2 && u < B - 7; k++) { const gw = snap(range(rng, LIMITS.gapMin, LIMITS.gapMax)), ug = snap(range(rng, u + 2, Math.min(B - 3 - gw, u + 6))); flatten(ug - 2, ug + gw + 2, 1.5); lava(ug, gw); u = ug + gw + 2; }
        if (rng() < 0.5) hearth(range(rng, A, u0));
        break;
      }
      case 'channel': {
        // A molten channel too wide to jump, crossed on one or two lifts that rise and sink out of step.
        const n = rng() < 0.4 + 0.4 * d ? 2 : 1, lw = snap(range(rng, 1.75, 2.5)), gap = LIMITS.liftGap;
        const span = gap + n * (lw + gap);
        const u0 = snap(range(rng, A + 3, B - 3 - span));
        flatten(u0 - 3, u0 + span + 3, 2);
        const rim = at(u0);
        lava(u0, span);
        for (let i = 0; i < n; i++) {
          const cx = x0 + u0 + gap + i * (lw + gap) + lw / 2;
          c.lifts.push({ cx, hx: lw / 2, y0: rim - 0.55, y1: rim - 0.55 + LIMITS.liftRise, period: range(rng, 3.6, 5.2), phase: i * 0.5 + rng() * 0.2 });
        }
        if (rng() < 0.6) hearth(u0 - 2);
        break;
      }
      case 'heavy': {
        // A heavy stretch: the pull doubles down; low steps and short notches sized for the cut-short jump.
        flatten(A, B, 2.5);
        const z0 = A + 1, z1 = B - 1;
        let u = snap(z0 + 4), prev = at(u);
        const top = Math.min(prev + LIMITS.heavyStepMax, maxIn(u, u + 3) + LIMITS.heavyStepMax);
        if (top - prev > 0.3) { c.boxes.push(box(x0 + u, x0 + u + 3, minIn(u, u + 3) - 2, top, 'step')); feature(u, u + 3); }
        u += 6;
        for (let k = 0; k < 3 && u + LIMITS.heavyGapMax + 3 < z1 - 3; k++) { const gw = LIMITS.heavyGapMax; flatten(u - 2, u + gw + 2, 1.2); lava(u, gw); u = snap(u + gw + range(rng, 3, 5)); }
        c.gravity.push([x0 + z0, x0 + z1, 1.45]);
        break;
      }
      case 'light': {
        // A light stretch: a step-up no normal jump reaches, and a channel no normal jump (nor the dash) clears.
        flatten(A, B, 2.5);
        const z0 = A + 1, z1 = B - 1;
        let u = snap(z0 + 4);
        const base0 = at(u), hi = base0 + range(rng, LIMITS.lightStepMin, LIMITS.lightStepMax), wd = snap(range(rng, 7, 9));
        c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, hi, 'step'));
        feature(u, u + wd);
        u += wd;
        // Down the far side by two short steps, then a wide channel.
        const s1 = hi - (hi - at(u + 2)) / 2;
        c.boxes.push(box(x0 + u, x0 + u + 2, minIn(u, u + 2) - 2, s1, 'step')); feature(u, u + 2);
        u = snap(u + 4);
        const gw = snap(range(rng, LIMITS.lightGapMin, LIMITS.lightGapMax));
        if (u + gw + 3 < z1) { flatten(u - 2.5, u + gw + 2.5, 1.2); lava(u, gw); }
        c.gravity.push([x0 + z0, x0 + z1, 0.55]);
        break;
      }
      case 'chasm': {
        const dash = rng() < 0.5 + 0.3 * d;
        const gap = dash ? snap(range(rng, LIMITS.dashGapMin, LIMITS.dashGapMax)) : snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * range(rng, 0.5, 1));
        const u = snap(range(rng, A + 6, B - 6 - gap));
        flatten(u - 5, u + gap + 5, 2);
        lava(u, gap);
        if (rng() < 0.6) hearth(range(rng, A, u - 2));
        break;
      }
      case 'climb': {
        const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax));
        const H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * (0.4 + 0.6 * d));
        const ov = snap(range(rng, 3, 5.5)), bw = snap(range(rng, 3, 5));
        const wf = snap(Math.min(B - bw, A + 1 + ov + w + range(rng, 0, 3)));
        const top = maxIn(wf - w - 1, wf + bw) + H;
        c.boxes.push(box(x0 + wf, x0 + wf + bw, minIn(wf, wf + bw) - 2, top, 'wall'));
        const o1 = wf - w, o0 = o1 - ov;
        c.boxes.push(box(x0 + o0, x0 + o1, maxIn(o0 - 0.5, wf) + LIMITS.headroom, top + 0.8, 'overhang'));
        feature(o0, wf + bw);
        break;
      }
      case 'encounter': {
        // Early on a pack; in the second half a wide flat arena and a swarm of thirty and more, crawlers and flyers,
        // that die to one blow: the power fantasy.
        flatten(late ? 1 : A + 2, late ? CHUNK - 1 : B - 2, late ? 1 : 3);
        crawlers(1 + Math.floor(d * 2 * rng()), A + 2, B - 2);
        const n = late ? 30 + Math.floor(rng() * 12) : 20 + Math.floor(rng() * 6), sa = A + 4, sb = B - 2;
        for (let i = 0; i < n; i++) c.swarm.push(x0 + sa + ((sb - sa) * (i + 0.2 + 0.6 * rng())) / n);
        for (let k = (late ? 8 : 4) + Math.floor(rng() * 4); k > 0; k--) c.swarmFlyers.push(x0 + range(rng, A + 4, B - 2));
        if (rng() < 0.5) hearth(range(rng, A, B));
        break;
      }
      case 'rest': {
        const u = snap(range(rng, 12, 20));
        flatten(u - 5, u + 5, 3);
        c.rest = x0 + u;
        hearth(u + 1.8);
        break;
      }
    }
  }
  // The storm peaks: a crest with steps up and down it, cliff climbs (stairs of ledges to a high shoulder, or a
  // wall-jump chimney), rope bridges over lethal chasms, chasms only Flare Dash crosses, exposed stretches where the
  // gale gusts (their gaps sized for a jump made in a full gust), and swarms on the open ridge. A pit is always lethal
  // with respawn; nothing is a trap.
  function peakSections(): void {
    let section: Section;
    if (g % 6 === 3) section = 'rest';
    else {
      const w: [Section, number][] = [['ridge', 1.0], ['climb', 0.7 + 0.6 * d], ['bridge', 0.9 + 0.3 * d], ['chasm', 0.6 + 0.5 * d], ['exposed', 0.9 + 0.5 * d], ['encounter', 0.9 + 0.5 * d]];
      let t = rng() * w.reduce((a, [, v]) => a + v, 0);
      section = w[w.length - 1][0];
      for (const [k, v] of w) { if ((t -= v) < 0) { section = k; break; } }
    }
    c.section = section;
    const A = PAD, B = CHUNK - PAD;
    const beacon = (u: number) => landmark('beacon', u, -range(rng, 1.6, 2.4));
    const gust = (u0: number, u1: number) => c.gusts.push([x0 + u0, x0 + u1]);
    switch (section) {
      case 'ridge': {
        // Along the crest: a few steps up, a shoulder, a few down; a lethal notch in the crest now and then.
        flatten(A, B, 3.5);
        let u = snap(range(rng, A + 1, A + 3)), prev = maxIn(u - 2, u);
        const u0 = u, up = 1 + (rng() < 0.5 ? 1 : 0);
        for (let i = 0; i < up + 2; i++) {
          const down = i >= up;
          const wd = snap(range(rng, 2.5, 4));
          const rise = down ? -range(rng, 0.6, LIMITS.stepMax) : range(rng, 0.6, LIMITS.stepMax);
          const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.4);
          if (top - prev > LIMITS.stepMax || u + wd > B - 8) break;
          c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, top, 'step'));
          prev = top; u += wd;
        }
        feature(u0, u);
        if (u < B - 7 && rng() < 0.5 + 0.3 * d) { const gw = snap(range(rng, LIMITS.gapMin, LIMITS.gapMax)), ug = snap(range(rng, u + 2, B - 3 - gw)); flatten(ug - 2, ug + gw + 2, 1.5); pit(ug, gw); }
        if (rng() < 0.5) beacon(range(rng, A, u0));
        break;
      }
      case 'climb': {
        if (rng() < 0.5) {
          // Up a stair of ledges to a high shoulder of the ridge, then down.
          flatten(A, B, 3.5);
          let u = snap(range(rng, A + 1, A + 3)), prev = maxIn(u - 2, u);
          const u0 = u, up = 3;
          for (let i = 0; i < up + 2; i++) {
            const down = i >= up;
            const wd = snap(i === up - 1 ? range(rng, 3, 5) : range(rng, 2, 3));
            const rise = down ? -range(rng, 1.0, LIMITS.stepMax) : range(rng, 0.9, LIMITS.stepMax);
            const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.5);
            if (top - prev > LIMITS.stepMax || u + wd > B - 1) break;
            c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, top, 'step'));
            prev = top; u += wd;
          }
          feature(u0, u);
          if (rng() < 0.4) beacon(range(rng, A, u0));
        } else {
          // A chimney up a cliff face: under the overhang, kick up between it and the face, over and down.
          const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax));
          const H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * (0.4 + 0.6 * d));
          const ov = snap(range(rng, 3, 5.5)), bw = snap(range(rng, 3, 5));
          const wf = snap(Math.min(B - bw, A + 1 + ov + w + range(rng, 0, 3)));
          const top = maxIn(wf - w - 1, wf + bw) + H;
          c.boxes.push(box(x0 + wf, x0 + wf + bw, minIn(wf, wf + bw) - 2, top, 'wall'));
          const o1 = wf - w, o0 = o1 - ov;
          c.boxes.push(box(x0 + o0, x0 + o1, maxIn(o0 - 0.5, wf) + LIMITS.headroom, top + 0.8, 'overhang'));
          feature(o0, wf + bw);
        }
        break;
      }
      case 'bridge': {
        // A rope bridge over a lethal chasm, a jump onto it from each rim; out in the open the gale gusts across it.
        const gusty = rng() < 0.4 + 0.4 * d, gm = gusty ? LIMITS.gustGapMax : LIMITS.gapMax;
        const g1 = snap(range(rng, LIMITS.gapMin, gm)), bl = snap(range(rng, 4, 8)), g2 = snap(range(rng, LIMITS.gapMin, gm));
        const u0 = snap(range(rng, A + 3, B - 3 - g1 - bl - g2));
        flatten(u0 - 3, u0 + g1 + bl + g2 + 3, 2);
        const rim = at(u0);
        pit(u0, g1 + bl + g2);
        c.boxes.push(box(x0 + u0 + g1, x0 + u0 + g1 + bl, rim - 0.35, rim + range(rng, -0.2, 0.3), 'bridge'));
        if (gusty) gust(u0 - 4, u0 + g1 + bl + g2 + 4);
        if (rng() < 0.5) beacon(u0 - 2);
        break;
      }
      case 'chasm': {
        // A chasm in the ridge: one only Flare Dash crosses, or a long jump. Never in a gust zone.
        const dash = index >= CITY_INTRO + 2 && rng() < 0.45 + 0.3 * d;
        const gap = dash ? snap(range(rng, LIMITS.dashGapMin, LIMITS.dashGapMax)) : snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * Math.min(1, (0.4 + 0.6 * d) * range(rng, 0.7, 1)));
        const u = snap(range(rng, A + 6, B - 6 - gap));
        flatten(u - 5, u + gap + 5, 2);
        pit(u, gap);
        if (rng() < 0.6) beacon(range(rng, A, u - 2));
        break;
      }
      case 'exposed': {
        // An exposed ledge along the crest: two or three lethal gaps, the gale gusting across the whole stretch.
        flatten(A, B, 2.5);
        let u = snap(range(rng, A + 3, A + 5));
        const u0 = u, n = 2 + (rng() < 0.3 + 0.5 * d ? 1 : 0);
        for (let i = 0; i < n; i++) {
          const gw = snap(range(rng, LIMITS.gapMin, LIMITS.gustGapMax));
          if (u + gw + 3 > B - 2) break;
          pit(u, gw);
          u = snap(u + gw + range(rng, 3, 5));
        }
        gust(u0 - 3, Math.min(B, u + 1));
        break;
      }
      case 'encounter': {
        flatten(A + 2, B - 2, 3);
        crawlers(1 + Math.floor(d * 2 * rng()), A + 2, B - 2);
        // A swarm of twenty and more spread through the stretch (Arc and the Well thin it), Stormstriders behind it.
        const n = 20 + Math.floor(rng() * (6 + 8 * d)), sa = A + 6, sb = B - 3;
        for (let i = 0; i < n; i++) c.swarm.push(x0 + sa + ((sb - sa) * (i + 0.2 + 0.6 * rng())) / n);
        for (let k = 4 + Math.floor(rng() * 3); k > 0; k--) c.swarmFlyers.push(x0 + range(rng, A + 6, B - 3)); // flyers in the swarm too
        for (let k = rng() < 0.3 + 0.5 * d ? 2 : 1; k > 0; k--) c.striders.push(x0 + range(rng, A + 8, B - 4));
        for (let k = rng() < 0.4 + 0.4 * d ? 2 : 1; k > 0; k--) c.flyers.push(x0 + range(rng, A + 4, B - 4));
        if (rng() < 0.5) beacon(range(rng, A, B));
        break;
      }
      case 'rest': {
        const u = snap(range(rng, 12, 20));
        flatten(u - 5, u + 5, 3);
        c.rest = x0 + u;
        beacon(u + 1.8);
        break;
      }
    }
  }
  // The crystal caverns: vertical as well as horizontal. Ledges climbing to a high shelf and dropping back, wall-jump
  // shafts, crystal bridges over lethal chasms, chasms only Flare Dash crosses, low tunnels, and hollows in the floor
  // shallow enough to climb out of (a pit is either lethal, with respawn, or climbable: never a trap).
  function cavernSections(): void {
    let section: Section;
    if (g % 6 === 3) section = 'rest';
    else {
      const w: [Section, number][] = [['ledges', 1.1], ['shaft', 0.7 + 0.6 * d], ['bridge', 0.9 + 0.3 * d], ['chasm', 0.7 + 0.5 * d], ['tunnel', 0.7], ['hollow', 0.6], ['encounter', 0.9 + 0.5 * d]];
      let t = rng() * w.reduce((a, [, v]) => a + v, 0);
      section = w[w.length - 1][0];
      for (const [k, v] of w) { if ((t -= v) < 0) { section = k; break; } }
    }
    c.section = section;
    const A = PAD, B = CHUNK - PAD;
    const crys = (u: number) => landmark('crystal', u, -range(rng, 1.4, 2.2));
    switch (section) {
      case 'ledges': {
        // Up a stair of ledges to a shelf, then down a second stair on the far side.
        flatten(A, B, 3.5);
        let u = snap(range(rng, A + 1, A + 3)), prev = maxIn(u - 2, u);
        const u0 = u, up = 2 + (rng() < 0.4 + 0.4 * d ? 1 : 0);
        for (let i = 0; i < up + 2; i++) {
          const down = i >= up;
          const wd = snap(i === up - 1 ? range(rng, 3, 5) : range(rng, 2, 3));
          const rise = down ? -range(rng, 0.9, LIMITS.stepMax) : range(rng, 0.8, LIMITS.stepMax * (0.75 + 0.25 * d));
          const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.5);
          if (top - prev > LIMITS.stepMax || u + wd > B - 1) break;
          c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, top, 'step'));
          prev = top; u += wd;
        }
        feature(u0, u);
        if (rng() < 0.5) crys(range(rng, A, u0));
        break;
      }
      case 'shaft': {
        // A wall-jump shaft: in under a rock shelf, kick up between its face and the cavern wall, over and down.
        const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax));
        const H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * (0.4 + 0.6 * d));
        const ov = snap(range(rng, 3, 5.5)), bw = snap(range(rng, 3, 5));
        const wf = snap(Math.min(B - bw, A + 1 + ov + w + range(rng, 0, 3)));
        const top = maxIn(wf - w - 1, wf + bw) + H;
        c.boxes.push(box(x0 + wf, x0 + wf + bw, minIn(wf, wf + bw) - 2, top, 'wall'));
        const o1 = wf - w, o0 = o1 - ov;
        c.boxes.push(box(x0 + o0, x0 + o1, maxIn(o0 - 0.5, wf) + LIMITS.headroom, top + 0.8, 'overhang'));
        feature(o0, wf + bw);
        break;
      }
      case 'bridge': {
        // A crystal bridge across a lethal chasm, a jump onto it from each rim.
        const g1 = snap(range(rng, LIMITS.gapMin, LIMITS.gapMax)), bl = snap(range(rng, 3, 6)), g2 = snap(range(rng, LIMITS.gapMin, LIMITS.gapMax));
        const u0 = snap(range(rng, A + 3, B - 3 - g1 - bl - g2));
        flatten(u0 - 3, u0 + g1 + bl + g2 + 3, 2);
        const rim = at(u0);
        pit(u0, g1 + bl + g2);
        c.boxes.push(box(x0 + u0 + g1, x0 + u0 + g1 + bl, rim - 0.35, rim + range(rng, -0.2, 0.4), 'bridge'));
        if (rng() < 0.5) crys(u0 - 2);
        break;
      }
      case 'chasm': {
        // A chasm: past the opening, often one only Flare Dash crosses; otherwise a long jump.
        const dash = index >= CITY_INTRO + 2 && rng() < 0.45 + 0.3 * d;
        const gap = dash ? snap(range(rng, LIMITS.dashGapMin, LIMITS.dashGapMax)) : snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * Math.min(1, (0.4 + 0.6 * d) * range(rng, 0.7, 1)));
        const u = snap(range(rng, A + 6, B - 6 - gap));
        flatten(u - 5, u + gap + 5, 2);
        pit(u, gap);
        if (rng() < 0.6) crys(range(rng, A, u - 2));
        break;
      }
      case 'tunnel': {
        // A low tunnel through the rock: the roof just over a jump.
        const u0 = snap(range(rng, A + 1, A + 4)), u1 = snap(Math.min(B - 1, u0 + range(rng, 12, 20)));
        flatten(u0, u1, 2.5);
        const bottom = maxIn(u0 - 0.5, u1 + 0.5) + LIMITS.headroom + range(rng, 0.2, 0.6);
        c.boxes.push(box(x0 + u0, x0 + u1, bottom, bottom + range(rng, 3, 6), 'ceiling'));
        feature(u0, u1);
        if (rng() < 0.4) crawlers(1, A + 2, B - 2);
        break;
      }
      case 'hollow': {
        // A hollow in the floor, shallow enough to climb out of from anywhere in it.
        const w = snap(range(rng, 3, 6)), u = snap(range(rng, A + 6, B - 6 - w));
        flatten(u - 3, u + w + 3, 2);
        const dep = range(rng, 0.8, LIMITS.stepMax), rim = at(u);
        for (let k = Math.round(u / STEP) + 1; k < Math.round((u + w) / STEP); k++) heights[k] = rim - dep;
        feature(u, u + w);
        crys(u + w / 2);
        break;
      }
      case 'encounter': {
        flatten(A + 2, B - 2, 3);
        crawlers(4 + Math.floor(d * 5 * rng() + 2 * d), A + 2, B - 2); // swarms Arc chains through
        for (let n = rng() < 0.3 + 0.5 * d ? 2 : 1; n > 0; n--) c.shards.push(x0 + range(rng, A + 3, B - 3));
        for (let n = rng() < 0.4 + 0.4 * d ? 2 : 1; n > 0; n--) c.flyers.push(x0 + range(rng, A + 4, B - 4));
        if (rng() < 0.5) crys(range(rng, A, B));
        break;
      }
      case 'rest': {
        const u = snap(range(rng, 12, 20));
        flatten(u - 5, u + 5, 3);
        c.rest = x0 + u;
        crys(u + 1.8);
        break;
      }
    }
  }
  function citySections(): void {
    let section: Section;
    if (g % 6 === 3) section = 'rest';
    else {
      const w: [Section, number][] = [['street', 1.1 - 0.5 * d], ['encounter', 0.8 + 0.6 * d], ['rooftops', 1 + 0.6 * d], ['flooded', 1.1], ['shaft', 0.5 + 0.7 * d], ['collapsed', 0.6 + 0.3 * d], ['interior', 0.7]];
      let t = rng() * w.reduce((a, [, v]) => a + v, 0);
      section = w[w.length - 1][0];
      for (const [k, v] of w) { if ((t -= v) < 0) { section = k; break; } }
    }
    c.section = section;
    const A = PAD, B = CHUNK - PAD;
    const lamp = (u: number) => landmark('streetLamp', u, -range(rng, 1.3, 1.9));
    switch (section) {
      case 'street': {
        flatten(A, B, 3);
        if (rng() < 0.5) { const u0 = snap(range(rng, A + 6, B - 12)); wade(u0, u0 + snap(range(rng, 3, 6))); }
        if (rng() < 0.4 + 0.4 * d) crawlers(1 + Math.floor(rng() * (1 + 2 * d)), A + 3, B - 3);
        lamp(range(rng, A + 2, B - 2));
        break;
      }
      case 'encounter': {
        flatten(A + 2, B - 2, 3);
        crawlers(3 + Math.floor(d * 3.5 * rng() + 1.5 * d), A + 2, B - 2); // packs: three to eight
        for (let n = rng() < 0.3 + 0.5 * d ? 2 : 1; n > 0; n--) c.flyers.push(x0 + range(rng, A + 4, B - 4));
        if (rng() < 0.6) lamp(range(rng, A, B));
        break;
      }
      case 'rooftops': {
        // Up onto a run of roofs standing in deep water, roof to roof across the gaps, and down on the far side.
        flatten(A, B, 2);
        let u = snap(range(rng, A + 1, A + 3)), prev = maxIn(u - 2, u);
        const u0 = u;
        const n = 2 + (rng() < 0.4 + 0.3 * d ? 1 : 0);
        for (let i = 0; i < n; i++) {
          const wd = snap(range(rng, 3, 5.5));
          const rise = i === 0 ? range(rng, 0.8, LIMITS.stepMax) : range(rng, -0.8, 0.6);
          const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.6);
          if (top - prev > LIMITS.stepMax || u + wd > B - 2) break;
          c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 16, top, 'step'));
          prev = top; u += wd;
          if (i < n - 1) {
            const gap = snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * Math.min(1, (0.3 + 0.7 * d) * range(rng, 0.6, 1)));
            if (u + gap + 3 > B - 2) break;
            pit(u, gap, true);
            u += gap;
          }
        }
        feature(u0, u);
        if (rng() < 0.5 + 0.3 * d) c.flyers.push(x0 + (u0 + u) / 2); // over the roofs, where a knock-back drops into the water
        break;
      }
      case 'flooded': {
        // A flooded street: wade in, cross a channel of deep water, wade out.
        const u0 = snap(range(rng, A + 1, A + 3)), u3 = snap(range(rng, B - 3, B - 1));
        flatten(u0 - 1, u3 + 1, 2);
        // Past the city's opening a channel may be one only the Flare Dash crosses.
        const gap = index >= CITY_INTRO + 2 && rng() < 0.35 + 0.3 * d ? snap(range(rng, LIMITS.dashGapMin, LIMITS.dashGapMax))
          : snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * Math.min(1, (0.25 + 0.6 * d) * range(rng, 0.7, 1)));
        const m = snap(range(rng, u0 + 7, u3 - 7 - gap));
        wade(u0 + 1, m - 1.5);
        pit(m, gap, true);
        wade(m + gap + 1.5, u3 - 1);
        feature(m - 1, m + gap + 1);
        if (rng() < 0.6) lamp(range(rng, A, u0 + 2));
        break;
      }
      case 'collapsed': {
        // Inside a gutted ground floor: its ceiling overhead, the floor fallen into the flooded basement.
        const u0 = snap(range(rng, A + 1, A + 4)), u1 = snap(Math.min(B - 1, u0 + range(rng, 12, 17)));
        flatten(u0 - 2, u1 + 2, 2.5);
        const gap = snap(range(rng, LIMITS.gapMin, Math.min(1.25, LIMITS.gapMax)));
        const m = snap((u0 + u1) / 2 - gap / 2);
        pit(m, gap, true);
        const clr = LIMITS.headroom + range(rng, 0.6, 1.0);
        const bottom = maxIn(u0 - 0.5, u1 + 0.5) + clr;
        c.boxes.push(box(x0 + u0, x0 + u1, bottom, bottom + range(rng, 2.5, 4), 'ceiling'));
        feature(u0, u1);
        break;
      }
      case 'interior': {
        // A hall: a long ceiling, a counter or a fallen slab inside to climb over.
        const u0 = snap(range(rng, A + 1, A + 3)), u1 = snap(Math.min(B - 1, u0 + range(rng, 13, 18)));
        flatten(u0 - 2, u1 + 2, 2.5);
        const sw = snap(range(rng, 2, 3.5)), su = snap(range(rng, u0 + 4, u1 - 4 - sw));
        const st = maxIn(su, su + sw) + range(rng, 0.6, 1.1);
        c.boxes.push(box(x0 + su, x0 + su + sw, minIn(su, su + sw) - 2, st, 'step'));
        const bottom = Math.max(maxIn(u0 - 0.5, u1 + 0.5), st) + LIMITS.headroom + range(rng, 0.5, 0.9);
        c.boxes.push(box(x0 + u0, x0 + u1, bottom, bottom + range(rng, 2.5, 4), 'ceiling'));
        feature(u0, u1);
        if (rng() < 0.5) crawlers(1, A + 2, B - 2);
        break;
      }
      case 'shaft': {
        // A light well between two buildings: in under a balcony slab, kick up between its face and the far wall.
        const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax));
        const H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * (0.3 + 0.7 * d));
        const ov = snap(range(rng, 3, 5.5)), bw = snap(range(rng, 3, 5));
        const wf = snap(Math.min(B - bw, A + 1 + ov + w + range(rng, 0, 3)));
        const top = maxIn(wf - w - 1, wf + bw) + H;
        c.boxes.push(box(x0 + wf, x0 + wf + bw, minIn(wf, wf + bw) - 2, top, 'wall'));
        const o1 = wf - w, o0 = o1 - ov;
        c.boxes.push(box(x0 + o0, x0 + o1, maxIn(o0 - 0.5, wf) + LIMITS.headroom, top + 0.8, 'overhang'));
        feature(o0, wf + bw);
        break;
      }
      case 'rest': {
        const u = snap(range(rng, 12, 20));
        flatten(u - 5, u + 5, 3);
        c.rest = x0 + u;
        lamp(u + 1.5);
        break;
      }
    }
  }

  // Generated sections. A rest spot every sixth chunk; the rest are drawn with weights that shift toward harder
  // sections as difficulty rises.
  let section: Section;
  if (g % 6 === 3) section = 'rest';
  else {
    const w: [Section, number][] = [['rolling', 1.2 - 0.6 * d], ['encounter', 0.8 + 0.6 * d], ['gap', 1 + 0.5 * d], ['steps', 1], ['shaft', 0.5 + 0.8 * d], ['cave', 0.7]];
    let t = rng() * w.reduce((s, [, v]) => s + v, 0);
    section = w[w.length - 1][0];
    for (const [s, v] of w) { if ((t -= v) < 0) { section = s; break; } }
  }
  c.section = section;
  const A = PAD, B = CHUNK - PAD; // section span in chunk coordinates

  switch (section) {
    case 'rolling': {
      // A broad swell or dip on the base ground; slope stays well under the 50° the body can climb.
      const amp = range(rng, -1.6, 1.6);
      for (let k = 0; k <= SAMPLES; k++) { const u = k * STEP; if (u > A && u < B) heights[k] += amp * Math.sin(Math.PI * (u - A) / (B - A)) ** 2; }
      if (rng() < 0.3 + 0.5 * d) crawlers(1, A + 4, B - 4);
      if (rng() < 0.5) landmark('lamp', range(rng, A, B), -range(rng, 1.8, 2.6));
      break;
    }
    case 'encounter': {
      flatten(A + 3, B - 3, 3);
      crawlers(2 + Math.floor(d * 2.4 * rng() + d), A + 3, B - 3);
      if (rng() < 0.6) landmark('emberTree', range(rng, A, B), -range(rng, 5, 9));
      break;
    }
    case 'gap': {
      const two = rng() < 0.25 + 0.5 * d;
      const width = () => snap(LIMITS.gapMin + (LIMITS.gapMax - LIMITS.gapMin) * Math.min(1, (0.3 + 0.7 * d) * range(rng, 0.7, 1.05)));
      if (two) { const w1 = width(), w2 = width(); pit(snap(range(rng, 8, 10)), w1); pit(snap(range(rng, 18, 20)), w2); }
      else pit(snap(range(rng, 12, 18)), width());
      if (rng() < 0.4) landmark('lamp', range(rng, A, B), -range(rng, 1.8, 2.6));
      break;
    }
    case 'steps': {
      // Two or three blocks stepping up, a plateau, then a drop back to the ground on the far side.
      const n = 2 + (rng() < 0.3 + 0.4 * d ? 1 : 0);
      let u = snap(range(rng, A + 2, A + 4)), prev = minIn(u - 2.5, u);
      const u0 = u;
      for (let i = 0; i < n; i++) {
        const wd = snap(i === n - 1 ? range(rng, 3.5, 6) : range(rng, 2.5, 3.5));
        const rise = range(rng, 0.7, 0.85 + (LIMITS.stepMax - 0.85) * (0.4 + 0.6 * d));
        const top = Math.max(prev + rise, maxIn(u, u + wd) + 0.5);
        if (top - prev > LIMITS.stepMax || u + wd > B) break;
        c.boxes.push(box(x0 + u, x0 + u + wd, minIn(u, u + wd) - 2, top, 'step'));
        prev = top; u += wd;
      }
      feature(u0, u);
      break;
    }
    case 'shaft': {
      // Walk in under an overhang into a shaft; kick between the overhang's face and the cliff face up onto the cliff
      // top; the cliff drops back to the ground on its far side.
      const w = snap(range(rng, LIMITS.chimneyMin, LIMITS.chimneyMax));
      const H = range(rng, LIMITS.wallMin, LIMITS.wallMin + (LIMITS.wallMax - LIMITS.wallMin) * (0.3 + 0.7 * d));
      const ov = snap(range(rng, 3, 5.5)), bw = snap(range(rng, 3, 5));
      const wf = snap(Math.min(B - bw, A + 1 + ov + w + range(rng, 0, 3)));
      const top = maxIn(wf - w - 1, wf + bw) + H;
      c.boxes.push(box(x0 + wf, x0 + wf + bw, minIn(wf, wf + bw) - 2, top, 'wall'));
      const o1 = wf - w, o0 = o1 - ov;
      c.boxes.push(box(x0 + o0, x0 + o1, maxIn(o0 - 0.5, wf) + LIMITS.headroom, top + 0.8, 'overhang'));
      feature(o0, wf + bw);
      break;
    }
    case 'cave': {
      // A short cave: a rock roof over the path, low enough to feel, high enough to jump in.
      const u0 = snap(range(rng, A + 1, A + 5)), u1 = snap(Math.min(B - 1, u0 + range(rng, 10, 17)));
      flatten(u0, u1, 2.5);
      const clr = LIMITS.headroom + range(rng, 0.35, 0.9) * (1 - 0.5 * d);
      const bottom = maxIn(u0 - 0.5, u1 + 0.5) + clr;
      c.boxes.push(box(x0 + u0, x0 + u1, bottom, bottom + range(rng, 3.5, 6), 'ceiling'));
      feature(u0, u1);
      break;
    }
    case 'rest': {
      const u = snap(range(rng, 12, 20));
      flatten(u - 5, u + 5, 3);
      c.rest = x0 + u;
      landmark('brazier', u + 1.5, -1.3);
      break;
    }
  }
  placeMotes();
  return c;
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
  /** A box (a bridge, a ledge) whose top is under feet at (x, feetY), within 0.3 m. */
  boxUnder(x: number, feetY: number): boolean {
    const i = Math.floor((x - LEVEL_X0) / CHUNK);
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS && this.chunk(j).boxes.some((b) => Math.abs(x - b.cx) < b.hx && Math.abs(feetY - (b.cy + b.hy)) < 0.3)) return true;
    return false;
  }
  /** A box whose top lies at or below feetY (within 0.3 m above) at x: something to land on. */
  boxBelow(x: number, feetY: number): boolean {
    const i = Math.floor((x - LEVEL_X0) / CHUNK);
    for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < LEVEL_CHUNKS && this.chunk(j).boxes.some((b) => Math.abs(x - b.cx) < b.hx && b.cy + b.hy <= feetY + 0.3)) return true;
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
  /** Feet below this die: inside a pit, PIT_KILL under its rims; elsewhere far below the ground. */
  killY(x: number): number {
    const c = this.chunk(LevelData.indexAt(x));
    for (const p of c.pits) if (x > p.x0 && x < p.x1) {
      if (p.shallow) break;
      return p.water !== undefined ? p.water - WATER_KILL : p.floor + PIT_DEPTH - PIT_KILL;
    }
    return this.height(x) - 30;
  }
  /** The top of what kills at x: a flooded pit's visible surface (water, lava), else killY. */
  lethalTop(x: number): number {
    const c = this.chunk(LevelData.indexAt(x));
    for (const p of c.pits) if (x > p.x0 && x < p.x1 && !p.shallow && p.water !== undefined) return p.water;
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
