// Assert-based check for combat rules. Run via `npm run check`.
import assert from 'node:assert/strict';
import { generateChunk } from '../src/world/levelgen.ts';
import { COMBAT, CRAWLER, SHARD, STRIDER, SWARM, shockHits, hitCrawler, lungeLive, newCrawler, thinkCrawler, newCombatState, resetCombat, takeDamage, tickCombat, tryAttack, tryDash } from '../src/game/combat.ts';

// Damage and invulnerability window.
{
  const s = newCombatState();
  assert.equal(takeDamage(s, 2), 2);
  assert.equal(s.hp, COMBAT.maxHealth - 2);
  assert.equal(takeDamage(s, 2), 0, 'hit during invulnerability is ignored');
  tickCombat(s, COMBAT.invulnTime + 0.01);
  assert.equal(takeDamage(s, 1), 1, 'hit lands after invulnerability ends');
  tickCombat(s, COMBAT.invulnTime + 0.01);
  assert.equal(takeDamage(s, 99), COMBAT.maxHealth - 3, 'damage is capped at remaining hp');
  assert.equal(s.hp, 0);
  tickCombat(s, 5);
  assert.equal(takeDamage(s, 1), 0, 'dead player takes no damage');
}

// Attack cooldown and duration.
{
  const s = newCombatState();
  assert.equal(tryAttack(s), true);
  assert.equal(tryAttack(s), false, 'no re-attack while attacking');
  tickCombat(s, COMBAT.attackTime + 0.01);
  assert.equal(tryAttack(s), false, 'still on cooldown');
  tickCombat(s, COMBAT.attackCooldown);
  assert.equal(tryAttack(s), true, 'attack again after cooldown');
}

// Dash: locked by default, gives invulnerability, has cooldown.
{
  const s = newCombatState();
  assert.equal(tryDash(s, false), false, 'dash locked behind the flag');
  assert.equal(tryDash(s, true), true);
  assert.ok(s.invuln >= COMBAT.dashTime, 'invulnerable during dash');
  assert.equal(takeDamage(s, 1), 0, 'dash blocks damage');
  assert.equal(tryDash(s, true), false, 'no dash while dashing or on cooldown');
  tickCombat(s, COMBAT.dashTime + 0.01);
  assert.equal(s.dashT, 0, 'dash ends');
  assert.equal(tryDash(s, true), false, 'dash still on cooldown');
  tickCombat(s, COMBAT.dashCooldown);
  assert.equal(tryDash(s, true), true);
}

// Timers never go negative; reset restores full health.
{
  const s = newCombatState();
  tickCombat(s, 10);
  assert.equal(s.invuln, 0); assert.equal(s.attackCd, 0); assert.equal(s.dashCd, 0);
  takeDamage(s, 3);
  resetCombat(s);
  assert.equal(s.hp, COMBAT.maxHealth);
  assert.equal(s.invuln, 0);
}

// Dash invulnerable for its whole duration, and not after.
{
  const s = newCombatState();
  tryDash(s, true);
  tickCombat(s, COMBAT.dashTime - 0.02);
  assert.equal(takeDamage(s, 1), 0, 'still invulnerable at the end of the dash');
  tickCombat(s, 0.04);
  assert.equal(s.invuln, 0, 'no invulnerability left after the dash');
  assert.equal(takeDamage(s, 1), 1, 'hit lands after the dash');
}

// Crawler: notices, approaches, telegraphs, lunges once, recovers.
{
  const c = newCrawler(1), dt = 1 / 60;
  assert.ok(thinkCrawler(c, dt, 20, 0, true) > 0, 'patrols while the player is far');
  thinkCrawler(c, dt, -5, 0, true);
  assert.equal(c.mode, 'notice'); assert.equal(c.dir, -1, 'turns to the player');
  for (let i = 0; i < 40; i++) thinkCrawler(c, dt, -5, 0, true);
  assert.equal(c.mode, 'approach');
  assert.ok(thinkCrawler(c, dt, -5, 0, true) < 0, 'approaches the player');
  thinkCrawler(c, dt, -2, 0, true);
  assert.equal(c.mode, 'telegraph');
  let n = 0; while (c.mode === 'telegraph') { thinkCrawler(c, dt, -2, 0, true); n++; }
  assert.ok(n * dt >= CRAWLER.telegraph - 1e-6, 'telegraph lasts its full time');
  assert.equal(c.mode, 'lunge'); assert.ok(lungeLive(c));
  c.lungeHit = true; assert.ok(!lungeLive(c), 'one lunge lands once');
  assert.equal(thinkCrawler(c, dt, -2, 0, true), 0, 'a landed lunge stops dead');
  while (c.mode === 'lunge') thinkCrawler(c, dt, -2, 0, true);
  assert.equal(c.mode, 'recover');
}

// Crawler damage: a strike hits once, staggers and interrupts the telegraph, zero hp kills, the dead ignore hits.
{
  const c = newCrawler(1);
  c.mode = 'telegraph';
  assert.equal(hitCrawler(c, 1, -1, 7), 1);
  assert.equal(c.mode, 'stagger', 'a hit interrupts the telegraph');
  assert.equal(c.dir, 1, 'faces the attacker');
  assert.equal(hitCrawler(c, 1, -1, 7), 0, 'the same strike hits once');
  for (let i = 0; i < 30; i++) thinkCrawler(c, 1 / 60, 5, 0, true);
  assert.equal(c.mode, 'approach', 'recovers from the stagger');
  assert.equal(hitCrawler(c, 5, 1, 8), CRAWLER.hp - 1, 'damage capped at remaining hp');
  assert.equal(c.mode, 'dead');
  assert.equal(hitCrawler(c, 1, 1, 9), 0, 'the dead take no damage');
  assert.equal(thinkCrawler(c, 1 / 60, 1, 0, true), 0);
}

console.log('combat: ok');

// Flyer: notices, perches above the player, telegraphs in full, then dives toward where the player stood.
{
  const { FLYER, newFlyer, thinkFlyer } = await import('../src/game/combat.ts');
  const f = newFlyer(1), out = { vx: 0, vy: 0 }, dt = 1 / 60;
  let x = 0, y = 3, tele = 0, dived = false;
  const px = 5, py = 0.6;
  for (let i = 0; i < 600 && !dived; i++) {
    thinkFlyer(f, dt, px - x, py - y, x, y, true, out);
    if (f.mode === 'telegraph') tele += dt;
    if (f.mode === 'lunge') { dived = true; break; }
    x += out.vx * dt; y += out.vy * dt;
  }
  assert.ok(dived, 'flyer never dives');
  assert.ok(tele >= FLYER.telegraph - 1e-6, 'flyer dive telegraphed in full');
  assert.ok(f.ay < 0 && Math.sign(f.ax) === Math.sign(px - x), 'flyer dives down toward the player');
  console.log(`check-combat: flyer perches, telegraphs ${tele.toFixed(2)} s, dives (${f.ax.toFixed(2)}, ${f.ay.toFixed(2)})`);
}

// Arc: 3 hops, then 8, then forks; nearest first, inside reach and hop; every target struck once.
{
  const { ARC, arcChain, arcLevel } = await import('../src/game/combat.ts');
  const line = Array.from({ length: 12 }, (_, i) => ({ x: 2 + i * 3, y: 0 }));
  assert.equal(arcChain(0, 0, line, 0).length, 0, 'no Arc without the power');
  const l1 = arcChain(0, 0, line, 1), l2 = arcChain(0, 0, line, 2);
  assert.deepEqual(l1, [[-1, 0], [0, 1], [1, 2]], 'level 1: a chain of 3, nearest first');
  assert.equal(l2.length, 8, 'level 2: a chain of 8');
  const grid = Array.from({ length: 30 }, (_, i) => ({ x: 2 + (i % 6) * 2.5, y: Math.floor(i / 6) * 2.5 }));
  const l3 = arcChain(0, 0, grid, 3), kids = new Map<number, number>();
  for (const [a] of l3) kids.set(a, (kids.get(a) ?? 0) + 1);
  assert.ok(l3.length > 8 && l3.length <= ARC.forkCap && [...kids.values()].some((n) => n === 2), 'level 3: forks, capped');
  assert.equal(new Set(l3.map(([, b]) => b)).size, l3.length, 'each target struck once');
  assert.equal(arcChain(0, 0, [{ x: ARC.reach + 0.5, y: 0 }], 3).length, 0, 'nothing beyond reach');
  assert.equal(arcChain(0, 0, [{ x: 2, y: 0 }, { x: 2 + ARC.hop + 0.5, y: 0 }], 2).length, 1, 'no hop beyond hop range');
  assert.equal(arcLevel(new Set(['dash']), () => 1), 0, 'Arc locked until the Undertow dies');
  assert.equal(arcLevel(new Set(['arc']), (id) => (id === 'arcChain' ? 1 : 0)), 2);
  console.log(`check-combat: Arc chains 3, 8, forks ${l3.length} (cap ${ARC.forkCap}); reach and hop limits hold`);
}

// Stormstrider: charges from farther off, pounces in a leap timed to the lunge, and its landing shocks the ground
// around it: a grounded player inside the radius is hurt, one in the air is not. Swarm crawlers die to any blow.
{
  const t = newCrawler(1, 'strider'); let tt = 0;
  assert.ok(STRIDER.lungeRange > CRAWLER.lungeRange + 2, 'pounces from far off');
  thinkCrawler(t, 0.01, STRIDER.lungeRange - 0.1, 0, true);
  let shocks = 0;
  for (; tt < 6; tt += 0.01) { thinkCrawler(t, 0.01, STRIDER.lungeRange - 0.1, 0, true); if (t.shock) shocks++; if (t.mode === 'recover') break; }
  assert.equal(shocks, 1, 'one shock as the pounce lands');
  assert.ok(Math.abs(2 * STRIDER.leap / 24 - STRIDER.lunge) < 0.05, 'the leap lands as the lunge ends');
  thinkCrawler(t, 0.01, 1, 0, true); assert.ok(!t.shock, 'the shock lasts one tick');
  assert.ok(shockHits(STRIDER.shock - 0.2, 0, true) && !shockHits(STRIDER.shock - 0.2, 0, false) && !shockHits(STRIDER.shock + 0.2, 0, true), 'grounded inside the radius only');
  const c = newCrawler(1, 'crawler'); for (let i = 0; i < 400; i++) { thinkCrawler(c, 0.01, 2, 0, true); assert.ok(!c.shock, 'only striders shock'); }
  for (let i = 0; i < 25; i++) { const w = newCrawler(1, 'swarm'); assert.equal(hitCrawler(w, 1, -1, 1), 1); assert.equal(w.mode, 'dead', 'a swarm crawler dies to one blow'); }
  assert.equal(SWARM.hp, 1);
  let enc = 0;
  for (let seed = 1; seed <= 200; seed++) for (let i = 1; i < 40; i++) {
    const ch = generateChunk(seed, i, 'peaks');
    if (ch.section !== 'encounter') continue;
    enc++; assert.ok(ch.swarm.length >= 20 && ch.swarmFlyers.length >= 4, `seed ${seed} chunk ${i}: swarm of ${ch.swarm.length}`); assert.ok(ch.striders.length >= 1);
  }
  assert.ok(enc > 200);
  console.log(`check-combat: Stormstrider pounces from ${STRIDER.lungeRange} m, one landing shock (radius ${STRIDER.shock} m) that a jump clears; ${enc} peak encounters hold swarms of 20+ crawlers and 4+ flyers that die to one blow`);
}

// Shardback: a frontal swing glances off; the dash, Arc, or a blow from behind or while it reels land.
{
  const s = newCrawler(1, 'shard'); // faces right
  assert.equal(s.hp, SHARD.hp);
  assert.equal(hitCrawler(s, 1, -1, 1), 0, 'a swing from the front glances off');
  assert.equal(s.mode, 'patrol', 'a glancing blow does not stagger');
  assert.equal(hitCrawler(s, 1, -1, 2, true), 1, 'the dash pierces the carapace');
  assert.equal(s.mode, 'stagger');
  assert.equal(hitCrawler(s, 1, -1, 3), 1, 'reeling, its guard is down');
  s.mode = 'patrol'; s.dir = 1;
  assert.equal(hitCrawler(s, 1, 1, 4), 1, 'a blow from behind lands');
  const t = newCrawler(1, 'shard'); let tt = 0;
  for (thinkCrawler(t, 0.01, 1, 0, true); t.mode !== 'lunge' && tt < 5; tt += 0.01) thinkCrawler(t, 0.01, 1, 0, true);
  assert.ok(tt >= SHARD.notice + SHARD.telegraph - 0.02, 'a longer telegraph than a crawler');
  console.log(`check-combat: Shardback guards its front (hp ${SHARD.hp}), dash and Arc pierce, telegraph ${SHARD.telegraph}s`);
}

// Gravity Well: pulls inside its radius only; Arc leaps between held enemies; the debris shield turns hits.
{
  const W = await import('../src/game/combat.ts');
  const v = { vx: 0, vy: 0 };
  assert.ok(W.wellPull(2, 0, 0, 0, W.wellRadius(1), v) && v.vx < 0, 'inside the radius: pulled toward the well');
  assert.ok(!W.wellPull(W.wellRadius(1) + 0.5, 0, 0, 0, W.wellRadius(1), v) && v.vx === 0, 'outside: untouched');
  assert.ok(W.wellRadius(2) > W.wellRadius(1), 'the radius upgrade widens the pull');
  assert.equal(W.wellLevel(new Set(['arc']), () => 1), 0, 'Gravity Well locked until the Geode dies');
  // Three enemies spaced wider than an Arc hop: Arc alone reaches the first; held in a well, all three.
  const { ARC, arcChain } = W;
  const T = [0, 1, 2].map((i) => ({ x: 3 + i * (ARC.hop + 1), y: 0 }));
  const alone = arcChain(0, 0, T, 1);
  assert.equal(alone.length, 1, 'Arc alone cannot hop the gaps');
  const held = W.arcThroughWell(alone, new Set([0, 1, 2]));
  assert.deepEqual(new Set(held.map(([, b]) => b)), new Set([0, 1, 2]), 'held in a well, every enemy takes the Arc');
  assert.equal(W.arcThroughWell(alone, new Set([0])).length, 1, 'one held enemy passes it to no one');
  const sh = { shield: W.WELL.shield, shieldT: 5 };
  let turned = 0; for (let i = 0; i < 5; i++) if (W.shieldTurns(sh)) turned++;
  assert.equal(turned, W.WELL.shield, 'each shard of the shield turns one hit');
  assert.ok(!W.shieldTurns({ shield: 2, shieldT: 0 }), 'an expired shield turns nothing');
  console.log(`check-combat: Gravity Well pulls within ${W.wellRadius(1)} m (${W.wellRadius(2)} m upgraded); Arc through a well reaches ${held.length} of 3 (alone ${alone.length}); shield turns ${turned} hits`);
}
