// Regression checks for the code review's findings (screenshots/codex-review.md), one block per finding. Run via `npm run check`.
import assert from 'node:assert/strict';
import { LevelData, normalizeSeed, type Biome } from '../src/world/levelgen.ts';

// 6: any seed the URL accepts yields a valid level (negative, zero and out-of-range seeds once indexed past the power-up kinds).
for (const raw of [-1, -7, 0, 2 ** 31, -(2 ** 40), NaN, Infinity]) {
  const s = normalizeSeed(raw);
  assert.ok(Number.isInteger(s) && s >= 1 && s <= 2147483647, `seed ${raw} -> ${s}`);
  for (const b of ['forest', 'city', 'caverns', 'peaks', 'core'] as Biome[]) {
    for (const p of new LevelData(raw, b).powerUps()) assert.ok(p.kind, `seed ${raw} ${b}: power-up kind defined`);
  }
}
assert.equal(normalizeSeed(1), 1); assert.equal(normalizeSeed(42), 42); // existing seeds unchanged
console.log('check-review: 6 seeds normalised');

// 2: the save carries the seed and the boss state; 6: malformed saves load as safe defaults (no NaN, no bad types).
import { Progression, type ProgressionJSON } from '../src/game/progression.ts';
{
  const p = new Progression(); p.seed = 7; p.bossDown = true; p.biome = 'city'; p.checkpoint = 210; p.collect(5);
  const b = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.equal(b.seed, 7, 'seed round-trips'); assert.equal(b.bossDown, true, 'boss state round-trips'); assert.equal(b.checkpoint, 210);
  b.enterCaverns(); assert.equal(b.bossDown, false, 'a new biome starts with its boss alive');
  assert.equal(p.newGamePlus().seed, 7, 'New Game Plus keeps the seed');
  const bad = Progression.fromJSON({ v: 1, checkpoint: 'x', motes: 'many', upgrades: { nope: 3, energy: NaN }, powers: [1, 'dash'], biome: 'moon' } as unknown as ProgressionJSON);
  assert.equal(bad.checkpoint, undefined); assert.equal(bad.motes, 0); assert.equal(bad.total, 0); assert.ok(Number.isFinite(bad.luminance));
  assert.equal(bad.biome, 'forest'); assert.deepEqual([...bad.powers], ['dash']); assert.deepEqual(bad.upgrades, { energy: 0 }); assert.equal(bad.seed, 1);
  assert.throws(() => Progression.fromJSON({ v: 9 } as unknown as ProgressionJSON));
  console.log('check-review: 2 save carries seed and boss state; 6 malformed saves load safely');
}
