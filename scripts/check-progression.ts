// Assert-based check for progression state. Run via `npm run check`.
import assert from 'node:assert/strict';
import { LUM_MOTES, Progression, UPGRADES, luminanceFor, MAX_NG } from '../src/game/progression.ts';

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
  p.collect(100);
  assert.equal(p.motes, 100); assert.equal(p.total, 100);
  assert.equal(p.buy('damage'), true, 'first damage level costs 85');
  assert.equal(p.motes, 15); assert.equal(p.total, 100, 'spending does not lower total');
  assert.equal(p.buy('damage'), false, 'cannot afford the next level');
  assert.equal(p.buy('dashChain'), false, 'chain needs the longer dash first');
  p.collect(200);
  assert.equal(p.buy('dashLong'), false, 'dash upgrades wait for the boss to unlock the dash');
  p.powers.add('dash');
  assert.equal(p.buy('dashLong'), true);
  p.collect(200);
  assert.equal(p.buy('dashChain'), true, 'chain after longer');
  assert.equal(p.buy('dashChain'), false, 'owned: max level');
}

// Round trip through JSON, including upgrades, powers and relit ids.
{
  const p = new Progression();
  p.collect(100); p.buy('radius'); p.relit.add('brazier-7'); p.taken.add('m12.50'); p.powers.add('arc');
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p)));
  assert.deepEqual(back.toJSON(), p.toJSON());
  assert.equal(back.level('radius'), 1);
  assert.ok(back.relit.has('brazier-7'));
  assert.ok(back.taken.has('m12.50'));
  assert.equal(back.luminance, p.luminance);
  assert.throws(() => Progression.fromJSON({ ...p.toJSON(), v: 3 as 1 }));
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
  p.collect(2000); p.buy('damage'); p.buy('cooldown'); p.buy('energy'); p.buy('radius');
  assert.equal(applyUpgrades(p), 1.2, 'radius +20 % at level 1');
  assert.equal(COMBAT.attackDamage, base.damage + 1);
  assert.equal(COMBAT.maxHealth, base.hp + 1);
  assert.ok(COMBAT.attackCooldown < base.cd, 'cooldown shorter');
  assert.equal(applyUpgrades(p), 1.2, 'applying twice does not stack');
  assert.equal(COMBAT.attackDamage, base.damage + 1);
  assert.equal(shrineRows(p).find((r) => r.id === 'dashChain')!.buyable, false, 'locked without the dash');

  // Chain: three dashes, the third ends the chain with the full cooldown.
  p.powers.add('dash'); // the boss's reward
  p.collect(2000); p.buy('dashLong'); p.buy('dashChain'); applyUpgrades(p);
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
  const p = new P(); p.enterCity(); p.powers.add('arc'); p.collect(300); assert.ok(p.buy('arcChain') && p.buy('arcFork'));
  const r = P.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  assert.ok(r.powers.has('arc') && r.powers.has('dash') && r.level('arcFork') === 1 && r.biome === 'city', 'Arc and its forks survive the save');
  console.log('check-progression: Arc and its evolutions survive the save round trip');
}

// A whole run, scripted: a new game through all five biomes (each boss's power gained on leaving its biome, saved and
// loaded at every step), Nova at the core's midpoint, the ending (the heart out-shone), then New Game Plus from the
// saved ending: back in the ash forest, every upgrade kept, the powers to be won again, enemies denser.
{
  const { Progression: P } = await import('../src/game/progression.ts');
  const rt = (p: InstanceType<typeof P>) => P.fromJSON(JSON.parse(JSON.stringify(p.toJSON())));
  let p = rt(new P());
  assert.equal(p.biome, 'forest');
  p.collect(200); assert.ok(p.buy('damage') && p.buy('radius'));
  const steps: [() => void, string, string][] = [[() => p.enterCity(), 'city', 'dash'], [() => p.enterCaverns(), 'caverns', 'arc'], [() => p.enterPeaks(), 'peaks', 'well'], [() => p.enterCore(), 'core', 'dilation']];
  for (const [go, b, power] of steps) { go(); p = rt(p); assert.ok(p.biome === b && p.powers.has(power), `entered ${b} holding ${power}`); }
  p.collect(300); p.powers.add('nova'); assert.ok(p.buy('novaFast'), 'Nova evolutions buyable in the core'); p = rt(p);
  assert.ok(!p.done, 'no ending before the heart');
  p.done = true; p = rt(p);
  assert.ok(p.done && p.biome === 'core', 'the ending survives the save');
  const ng = rt(p.newGamePlus());
  assert.ok(ng.biome === 'forest' && ng.ng === 1 && ng.density === 2 && !ng.done, 'New Game Plus: the forest again, denser');
  assert.ok(ng.level('damage') === 1 && ng.level('radius') === 1 && ng.level('novaFast') === 1, 'upgrades carried into New Game Plus');
  assert.ok(ng.powers.size === 0 && ng.relit.size === 0 && ng.checkpoint === undefined, 'powers, relit landmarks and checkpoint start over');
  assert.equal(rt(ng.newGamePlus()).density, 3, 'each round denser again');
  console.log(`check-progression: a run from a new game through forest, city, caverns, peaks and core to the ending and into New Game Plus (density ×${ng.density}, ${Object.keys(ng.upgrades).length} upgrades kept), saved and loaded at every step`);
}

{ // Review 2, A2/A6/A4: legacy saves keep their seed and dead boss; NG+ rounds are capped; revisions round-trip.
  const v1 = { v: 1, biome: 'city', motes: 3, total: 9, upgrades: {}, powers: ['dash', 'arc'], relit: [], taken: [] } as unknown as ProgressionJSON;
  const a = Progression.fromJSON(v1, 7);
  assert.equal(a.seed, 7, 'a v1 save takes the URL seed (it kept none)');
  assert.ok(a.bossDown, 'a v1 city save holding Arc: the Undertow is dead');
  assert.ok(!Progression.fromJSON({ ...v1, powers: ['dash'] } as ProgressionJSON, 7).bossDown, 'without Arc it lives');
  assert.equal(Progression.fromJSON({ ...v1, v: 2, seed: 3 } as ProgressionJSON, 7).seed, 3, 'a v2 seed wins over the URL');
  assert.ok(!Progression.fromJSON({ ...v1, v: 2 } as ProgressionJSON).bossDown, 'v2: the stored flag, not the powers');
  assert.equal(Progression.fromJSON({ ...v1, ng: 1e300 } as ProgressionJSON).ng, MAX_NG, 'a huge ng is capped');
  let p = new Progression(); for (let i = 0; i < 20; i++) p = p.newGamePlus();
  assert.equal(p.ng, MAX_NG, 'New Game Plus stops at the cap');
  const r = new Progression(); r.rev = 41;
  assert.equal(Progression.fromJSON(JSON.parse(JSON.stringify(r.toJSON()))).rev, 41, 'revision round-trips');
  assert.equal(r.newGamePlus().rev, 41, 'New Game Plus keeps the revision, so it can be written over its own run');
  console.log('check-progression: v1 seed and boss flag, NG+ cap, revisions');
}

// Review 3, A2: a finished v1 Core save keeps the Heart down.
{ const p = Progression.fromJSON({ v: 1, biome: 'core', powers: ['dash', 'arc', 'well', 'dilation', 'nova'], done: true } as never); assert.ok(p.bossDown, 'a done v1 Core run has the Heart down'); }
console.log('check-progression: v1 Core done keeps the Heart down');
// Review 15, major 1: a save from before technique version 2 loses its (possibly false) jumpdash; a current one keeps it.
{ const old = Progression.fromJSON({ v: 2, biome: 'caverns', techs: ['jump', 'jumpdash'] } as never); assert.deepEqual([...old.techs], ['jump'], 'an old save drops jumpdash');
  const p = new Progression(); p.techs.add('jumpdash'); const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON()))); assert.ok(back.techs.has('jumpdash'), 'a current save keeps jumpdash'); }
// Saves before 'walked' (review 36): a checkpoint, motes or a technique mean the hero has walked; a bare save has not.
{
  const base = { v: 2, seed: 1, biome: 'forest' } as never;
  assert.equal(Progression.fromJSON(base).walked, false, 'a bare forest save is not walked');
  assert.equal(Progression.fromJSON({ ...(base as object), checkpoint: 240 } as never).walked, true, 'a checkpoint means walked');
  assert.equal(Progression.fromJSON({ ...(base as object), motes: 3, total: 3 } as never).walked, true, 'motes mean walked');
  assert.equal(Progression.fromJSON({ ...(base as object), techs: ['wallkick'] } as never).walked, true, 'a technique means walked');
}
console.log('check-progression: pre-v2 technique credit is dropped on load');
