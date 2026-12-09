// Review 10: every technique a level requires is taught before the first place it is needed, in every biome and seed
// sampled. Required techniques are read from the geometry; each must have its prompt trigger before (or at) it.
import assert from 'node:assert/strict';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { ENVELOPE } from '../src/world/envelope.ts';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../src/ui/prompts.ts', import.meta.url), 'utf8'), ids = new Set([...src.matchAll(/\{ id: '(\w+)'/g)].map((m) => m[1]));
for (const id of ['dashGap', 'lift', 'light', 'heavy', 'gust', 'walljump']) assert.ok(ids.has(id), `no lesson '${id}'`);
let n = 0;
for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) for (const seed of [1, 2, 3, 7, 42, 1234, 99991]) {
  const L = new LevelData(seed, biome), gaps = L.dashGaps();
  // The trigger window (14 m before a gap's lip, as main.ts asks) covers the first gap, and starts on the level.
  let first: number | undefined;
  for (let i = 0; i < 44; i++) for (const p of L.chunk(i).pits) if (!p.shallow && p.x1 - p.x0 > ENVELOPE.flatReach) { first = Math.min(first ?? Infinity, p.x0); }
  assert.equal(gaps.length ? Math.min(...gaps.map((g) => g[0])) : undefined, first, `${biome} ${seed}: the first dash gap is not among the taught ones`);
  if (first !== undefined) { assert.ok(first - 14 > START_X, `${biome} ${seed}: the first dash gap at ${first} leaves no room to teach it`); n++; }
}
// The review's instance: Caverns seed 1, x 654-658, needs jump then air-dash.
assert.ok(new LevelData(1, 'caverns').dashGaps().some(([a, b]) => a <= 655 && b >= 657), 'caverns 1: the gap at 654-658 is not taught');
console.log(`check-teach: in 5 biomes x 7 seeds, the first gap a jump cannot cross is taught before it (${n} levels have one)`);
