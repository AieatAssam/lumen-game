// Assert-based check for progression state. Run via `npm run check`.
import assert from 'node:assert/strict';
import { LUM_MOTES, Progression, UPGRADES, luminanceFor } from '../src/game/progression.ts';

// Luminance curve: 0 at none, 1 at the full count, monotonic, slow at first.
assert.equal(luminanceFor(0), 0);
assert.equal(luminanceFor(LUM_MOTES), 1);
assert.equal(luminanceFor(LUM_MOTES * 2), 1, 'clamped above the full count');
let prev = -1;
for (let m = 0; m <= LUM_MOTES; m++) { const l = luminanceFor(m); assert.ok(l >= prev, 'monotonic'); prev = l; }
assert.ok(luminanceFor(LUM_MOTES * 0.25) < 0.25, 'slow at first: a quarter of the motes gives less than a quarter of Luminance');

// Collect, spend, and the prerequisites of the dash evolutions.
{
  const p = new Progression();
  p.collect(5);
  assert.equal(p.motes, 5); assert.equal(p.total, 5);
  assert.equal(p.buy('damage'), true, 'first damage level costs 3');
  assert.equal(p.motes, 2); assert.equal(p.total, 5, 'spending does not lower total');
  assert.equal(p.buy('damage'), false, 'cannot afford the next level');
  assert.equal(p.buy('dashChain'), false, 'chain needs the longer dash first');
  p.collect(100);
  assert.equal(p.buy('dashLong'), true);
  assert.equal(p.buy('dashChain'), true, 'chain after longer');
  assert.equal(p.buy('dashChain'), false, 'owned: max level');
}

// Round trip through JSON, including upgrades, powers and relit ids.
{
  const p = new Progression();
  p.collect(40); p.buy('radius'); p.relit.add('brazier-7'); p.taken.add('m12.50'); p.powers.add('arc');
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(back.toJSON(), p.toJSON());
  assert.equal(back.level('radius'), 1);
  assert.ok(back.relit.has('brazier-7'));
  assert.ok(back.taken.has('m12.50'));
  assert.equal(back.luminance, p.luminance);
  assert.throws(() => Progression.fromJSON({ ...p.toJSON(), v: 2 as 1 }));
}

// Every upgrade has a positive cost per level.
for (const u of UPGRADES) for (const c of u.costs) assert.ok(c > 0, u.id);
