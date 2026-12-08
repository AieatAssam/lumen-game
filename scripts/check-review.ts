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
