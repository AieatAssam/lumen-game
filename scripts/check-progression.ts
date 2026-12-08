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
  assert.equal(p.buy('dashLong'), false, 'dash upgrades wait for the boss to unlock the dash');
  p.powers.add('dash');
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

// Upgrades reach the real gameplay values, from base, and the dash chain follows the rules in combat.
import { COMBAT, newCombatState, tickCombat, tryDash } from '../src/game/combat.ts';
import { applyUpgrades, shrineRows } from '../src/game/upgrades.ts';
{
  const base = { damage: COMBAT.attackDamage, cd: COMBAT.attackCooldown, hp: COMBAT.maxHealth };
  const p = new Progression();
  p.collect(500);
  p.buy('damage'); p.buy('cooldown'); p.buy('energy'); p.buy('radius');
  assert.equal(applyUpgrades(p), 1.2, 'radius +20 % at level 1');
  assert.equal(COMBAT.attackDamage, base.damage + 1);
  assert.equal(COMBAT.maxHealth, base.hp + 1);
  assert.ok(COMBAT.attackCooldown < base.cd, 'cooldown shorter');
  assert.equal(applyUpgrades(p), 1.2, 'applying twice does not stack');
  assert.equal(COMBAT.attackDamage, base.damage + 1);
  assert.equal(shrineRows(p).find((r) => r.id === 'dashChain')!.buyable, false, 'locked without the dash');

  // Chain: three dashes, the third ends the chain with the full cooldown.
  p.powers.add('dash'); // the boss's reward
  p.buy('dashLong'); p.buy('dashChain'); applyUpgrades(p);
  assert.equal(COMBAT.dashChain, 3);
  const s = newCombatState();
  assert.equal(tryDash(s, true), true, 'first dash');
  assert.equal(tryDash(s, true), false, 'no dash during the streak');
  for (let t = 0; t < COMBAT.dashTime; t += 1 / 60) tickCombat(s, 1 / 60);
  assert.equal(tryDash(s, true), true, 'second dash in the chain window');
  for (let t = 0; t < COMBAT.dashTime; t += 1 / 60) tickCombat(s, 1 / 60);
  assert.equal(tryDash(s, true), true, 'third dash');
  for (let t = 0; t < COMBAT.dashTime; t += 1 / 60) tickCombat(s, 1 / 60);
  assert.equal(tryDash(s, true), false, 'chain spent: cooldown');
  // Restore the base values for anything else that runs in this process.
  applyUpgrades(new Progression());
}

// Arc survives the save: the Undertow's death adds it, JSON keeps it, with its evolutions.
{
  const { Progression: P } = await import('../src/game/progression.ts');
  const p = new P(); p.enterCity(); p.powers.add('arc'); p.collect(40); assert.ok(p.buy('arcChain') && p.buy('arcFork'));
  const r = P.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  assert.ok(r.powers.has('arc') && r.powers.has('dash') && r.level('arcFork') === 1 && r.biome === 'city', 'Arc and its forks survive the save');
  console.log('check-progression: Arc and its evolutions survive the save round trip');
}
