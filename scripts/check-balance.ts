// Review 10: no single power, fully upgraded and Overcharged, kills a boss inside one opening. Each boss is put into
// each of its openings and stepped by its own rules until the opening ends, while one power strikes it at that power's
// fastest rate (fresh strike ids as the game issues them, at every height, through the boss's own hit test).
import assert from 'node:assert/strict';
import { hitBoss, newBoss, stepBoss, coreOpen, BOSS } from '../src/game/boss.ts';
import { hitUndertow, newUndertow, stepUndertow, undertowOpen, UNDERTOW } from '../src/game/undertow.ts';
import { hitGeode, newGeode, stepGeode, geodeOpen, GEODE } from '../src/game/geode.ts';
import { hitTempest, newTempest, stepTempest, tempestOpen, TEMPEST } from '../src/game/tempest.ts';
import { hitHeart, newHeart, stepHeart, heartOpen, HEART } from '../src/game/heart.ts';
import { COMBAT, ARC, WELL, NOVA, DILATION } from '../src/game/combat.ts';
import { LevelData } from '../src/world/levelgen.ts';

const DT = 1 / 60, OC = 2, LV = 3, QUICK = 1 - 0.15 * LV;
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const POWERS: Record<string, { every: number; dmg: number; far?: boolean }> = {
  swing: { every: COMBAT.attackCooldown * QUICK, dmg: (COMBAT.attackDamage + LV) * OC },
  dash: { every: COMBAT.dashCooldown * QUICK, dmg: (COMBAT.dashDamage + LV) * OC },
  arc: { every: ARC.cooldown, dmg: ARC.damage * OC },
  well: { every: WELL.cooldown, dmg: WELL.damage * OC },
  nova: { every: NOVA.cooldown, dmg: NOVA.damage * OC, far: true },
  burn: { every: NOVA.burnTick, dmg: NOVA.burnDamage * OC, far: true },
  echoes: { every: DILATION.bossEvery, dmg: DILATION.echoDamage * OC },
};
const B: Record<string, Any> = {
  forest: { mk: newBoss, step: stepBoss, hit: hitBoss, open: coreOpen, modes: ['recover', 'stagger'], hp: BOSS.hp },
  city: { mk: newUndertow, step: stepUndertow, hit: hitUndertow, open: undertowOpen, modes: ['stuck', 'surface', 'stagger'], hp: UNDERTOW.hp },
  caverns: { mk: newGeode, step: stepGeode, hit: hitGeode, open: geodeOpen, modes: ['stunned', 'sing', 'stagger'], hp: GEODE.hp },
  peaks: { mk: newTempest, step: stepTempest, hit: hitTempest, open: tempestOpen, modes: ['grounded', 'gale', 'downed', 'stagger'], hp: TEMPEST.hp },
  core: { mk: newHeart, step: stepHeart, hit: hitHeart, open: heartOpen, modes: ['open'], hp: HEART.need },
};
const worst: string[] = [];
for (const [biome, K] of Object.entries(B)) for (const mode of K.modes) for (const [pw, P] of Object.entries(POWERS)) for (const phase of [0]) {
  const arena = new LevelData(1, biome as never).arena, s = K.mk(arena.x0 + 22, 1);
  s.mode = mode; s.t = 0; s.phase = phase; s.y = s.y ?? 0;
  if (biome === 'core') s.y = HEART.low;
  let id = 1e6, next = 0, dealt = 0;
  for (let k = 0; k < 60 * 30 && K.open(s) && s.mode !== 'dead'; k++) {
    if ((next -= DT) <= 0) { next = P.every; const i = id++; for (let y = 0.25; y <= 9; y += 0.25) dealt += K.hit(s, s.x - 1.5, s.x + 1.5, y, P.dmg, i, P.far); }
    K.step(s, DT, arena.x0 + 2, true, arena);
  }
  const share = dealt / K.hp;
  if (share >= 1 || s.mode === 'dead') worst.push(`${biome} ${mode} phase ${phase}: ${pw} dealt ${dealt} of ${K.hp}`);
}
assert.equal(worst.length, 0, `a single power kills a boss inside one opening:\n${worst.join('\n')}`);
console.log('check-balance: no single power, fully upgraded and Overcharged, kills any boss inside one opening');
// Review 10: the one strike memory, on every target type: alternating overlapping strike ids land once each.
import { newCrawler, hitCrawler } from '../src/game/combat.ts';
{
  const targets: [string, () => number][] = [];
  const c = newCrawler(1); c.hp = 99; targets.push(['crawler', () => 0]);
  let n = 0; for (let k = 0; k < 10; k++) n += hitCrawler(c, 1, 1, k % 2 ? 7001 : 7002, true) > 0 ? 1 : 0;
  assert.equal(n, 2, `crawler: alternating ids landed ${n} times`);
  for (const [biome, K] of Object.entries(B)) {
    const arena = new LevelData(1, biome as never).arena, s = K.mk(arena.x0 + 22, 1); s.mode = K.modes[0]; s.t = 0; if (biome === 'core') s.y = HEART.low;
    let m = 0; for (let k = 0; k < 10; k++) for (let y = 0.25; y <= 9; y += 0.25) m += K.hit(s, s.x - 1.5, s.x + 1.5, y, 0.5, k % 2 ? 7001 : 7002) > 0 ? 1 : 0;
    assert.equal(m, 2, `${biome}: alternating ids landed ${m} times`);
  }
  console.log('check-balance: on crawlers and all five bosses, overlapping strike ids land once each');
}
// Review 10: each Quick Recovery rank strikes faster than the one before (held attack, 60 Hz, as the game steps).
import { applyUpgrades } from '../src/game/upgrades.ts';
import { Progression } from '../src/game/progression.ts';
import { newCombatState as newCombat, tickCombat, tryAttack } from '../src/game/combat.ts';
{
  const per: number[] = [];
  for (let rank = 0; rank <= 3; rank++) {
    const p = new Progression(); for (let k = 0; k < rank; k++) p.upgrades.cooldown = k + 1;
    applyUpgrades(p);
    const c = newCombat(); let n = 0;
    for (let t = 0; t < 600; t++) { tickCombat(c, 1 / 60); if (tryAttack(c)) n++; }
    per.push(n);
  }
  applyUpgrades(new Progression());
  for (let r = 1; r <= 3; r++) assert.ok(per[r] > per[r - 1], `Quick Recovery ${r} strikes no faster than ${r - 1}: ${per.join(', ')} strikes in 10 s`);
  console.log(`check-balance: Quick Recovery 0-III strike ${per.join(', ')} times in 10 s`);
}
// Review 11: three casts of Time Dilation in a row each strike an open boss (the beat restarts with every cast).
import { tickDilation, newDilation } from '../src/game/combat.ts';
{
  const d = newDilation(); d.level = 3; let id = 0; const nextId = () => ++id;
  const s = newHeart(100, 1); s.mode = 'open'; s.t = 0; s.y = HEART.low;
  const per: number[] = [];
  for (let cast = 0; cast < 3; cast++) {
    let dealt = 0; s.open = undefined;
    tickDilation(d, 1 / 60, true, true, s.x, s.y, nextId);
    for (let k = 0; k < 60 * 12 && (k < 2 || d.t >= 0); k++) { tickDilation(d, 1 / 60, false, true, s.x, s.y, nextId); if (d.t >= 0) dealt += hitHeart(s, s.x - 1, s.x + 1, s.y, 0.01, d.bossId ?? -1); }
    for (let k = 0; k < 60 * 11; k++) tickDilation(d, 1 / 60, false, true, s.x, s.y, nextId); // the cooldown passes
    per.push(dealt);
  }
  assert.ok(per.every((x) => x > 0), `Time Dilation casts dealt ${per.join(', ')} to an open boss`);
  console.log(`check-balance: three Time Dilation casts in a row each strike the open Heart (${per.map((x) => x.toFixed(2)).join(', ')})`);
}
// Review 11: an opening whose share is spent ends at once: the next step leaves the open mode (never open and taking nothing).
{
  const bad: string[] = [];
  for (const [biome, K] of Object.entries(B)) for (const mode of K.modes) {
    const arena = new LevelData(1, biome as never).arena, s = K.mk(arena.x0 + 22, 1); s.mode = mode; s.t = 0; if (biome === 'core') s.y = HEART.low;
    // Spend the whole share within one tick, then exactly one step: it must leave the opening (no natural expiry).
    let id = 5e6; for (let k = 0; k < 200; k++) { let got = 0; for (let y = 0.25; y <= 9; y += 0.25) got += Number(K.hit(s, s.x - 1.5, s.x + 1.5, y, 50, id, true)) || 0; id++; if (!got) break; }
    K.step(s, DT, arena.x0 + 2, true, arena);
    if (s.mode === mode && s.mode !== 'dead') bad.push(`${biome} ${mode}`);
  }
  assert.equal(bad.length, 0, `still open with its share spent: ${bad.join(', ')}`);
  console.log('check-balance: every boss leaves an opening once its share is spent');
}
