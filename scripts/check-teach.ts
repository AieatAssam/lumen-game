// Reviews 10 and 11: lessons come from the level's route (src/world/route.ts, the verifier's own search), each crossing
// tagged with the simplest technique that makes it. Walking the route in every biome and many seeds: before every
// crossing whose technique the run has not yet used, the prompt names that technique; no prompt names a technique on
// a crossing that needs another one. And the review's instances, positive and negative.
import assert from 'node:assert/strict';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { route, aheadTech, type Tech } from '../src/world/route.ts';

const SEEDS = Number(process.env.TEACH_SEEDS ?? 8);
let taught = 0;
for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) for (let seed = 1; seed <= SEEDS; seed++) {
  const lv = new LevelData(seed, biome), cs = route(lv);
  assert.ok(cs.length > 0 || biome === 'peaks', `${biome} ${seed}: no route`);
  const learned = new Set<Tech>(biome === 'forest' ? [] : ['jump', 'hold', 'walljump']); // the forest teaches these
  for (let x = START_X; x < lv.arena.x1 - 4; x += 0.5) {
    const t = aheadTech(cs, x, (k) => learned.has(k)), next = cs.find((k) => k.x1 > x && k.tech !== 'walk' && !learned.has(k.tech));
    // Every prompt names the technique of the crossing in front of it (never another crossing's).
    if (t) { const front = cs.find((k) => k.x1 > x && k.tech === t)!; assert.equal(cs.find((k) => k.x1 > x && k.x0 - x < 14 && !learned.has(k.tech) && k.tech !== 'walk'), front, `${biome} ${seed} x ${x}: the prompt names ${t}, not the crossing in front`); }
    // Before every unlearned crossing (from 6 m out to its start), its own technique is taught.
    if (next && next.x0 - x <= 6 && next.x0 >= x) { assert.equal(t, next.tech, `${biome} ${seed}: ${next.tech} at ${next.x0.toFixed(1)}-${next.x1.toFixed(1)} untaught at x ${x} (says ${t})`); }
    for (const k of cs) if (x > k.x1 && x - 0.5 <= k.x1) { if (!learned.has(k.tech)) taught++; learned.add(k.tech); } // crossed it that way
  }
}
// The review's instances.
const c1 = route(new LevelData(1, 'caverns'));
assert.ok(!c1.some((k) => k.tech === 'jumpdash' && k.x0 < 100), `caverns 1: the crystal bridge near x 72 needs no jump-dash: ${JSON.stringify(c1.filter((k) => k.x0 < 100))}`);
assert.ok(c1.some((k) => k.tech === 'jumpdash' && k.x0 <= 655 && k.x1 >= 657), 'caverns 1: the chasm at 654-658 is a jump-dash');
const k1 = route(new LevelData(1, 'core')).find((k) => k.x0 < 82 && k.x1 > 70);
assert.equal(k1?.tech, 'lift', `core 1: the 8.25 m channel near x 73-81 is crossed on the lifts, said ${k1?.tech}`);
console.log(`check-teach: 5 biomes x ${SEEDS} seeds walked along the route: ${taught} first crossings of a technique, each taught before it; caverns 72 bridge no jump-dash, 654 jump-dash; core 73 lift`);
