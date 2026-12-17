// The light meter, the motes and the shrine prices. (1) Gate powers are payable from the floor a boss fight trickles to,
// and a fresh level or respawn starts above it. (2) Dropped motes are worth little light: a power's worst-case group of
// kills never pays for the power. (3) From zero, a gate's light arrives within the trickle's time. (4) Income per level
// on the real generator, both routes, and the prices they buy: about one upgrade a level direct, two exploring, with
// leftovers carried, and a rank-3 upgrade reachable by an explorer. Run: npm run check.
import assert from 'node:assert/strict';
import { ARC, KILL_MOTES, LIGHT, SWARM } from '../src/game/combat.ts';
import { UPGRADES } from '../src/game/progression.ts';
import { generateChunk, LEVEL_CHUNKS, type Biome } from '../src/world/levelgen.ts';

// (1)
for (const [k, c] of Object.entries({ arc: LIGHT.cost.arc, well: LIGHT.cost.well, nova: LIGHT.cost.nova })) assert.ok(c <= LIGHT.floor, `${k} costs ${c}, above the floor ${LIGHT.floor}`);
assert.ok(LIGHT.start >= LIGHT.floor, 'start below the floor');

// (2) Worst-case groups: Arc chains through ARC.hops[2] foes; a Nova, a Gravity Well or a Time Dilation's afterimages
// can take a swarm pack of thirty (levelgen: "a swarm of thirty and more"); each foe a power kills drops two motes.
const PACK = 30, dropPerKill = 2 * LIGHT.dropMote;
const worst: [string, number, number][] = [
  ['arc', ARC.hops[2], LIGHT.cost.arc],
  ['nova', PACK, LIGHT.cost.nova],
  ['well', PACK, LIGHT.cost.well],
  ['dilation', PACK, LIGHT.cost.dilation],
  ['swarm', 1, LIGHT.cost.swarm], // one 1-hp Swarm kill per strike, the strike's own cost
];
for (const [k, group, cost] of worst) assert.ok(group * dropPerKill < cost, `${k}: ${group} kills return ${(group * dropPerKill).toFixed(1)} light for a ${cost} cost`);
console.log(`check-light: dropped motes worth ${LIGHT.dropMote} light; worst-case kill returns, ${worst.map(([k, g, c]) => `${k} ${(g * dropPerKill).toFixed(1)}/${c}`).join(', ')}`);

// (3) From zero to a gate at the trickle rate.
const wait = (cost: number) => cost / LIGHT.trickle;
assert.ok(wait(LIGHT.floor) <= 6.01, `a Well or Nova from zero waits ${wait(LIGHT.floor)} s`);
console.log(`check-light: from zero, Arc waits ${wait(LIGHT.cost.arc).toFixed(1)} s, Well or Nova ${wait(LIGHT.floor).toFixed(1)} s`);

// (4) Income per level, five biomes in game order, averaged over seeds 1-5. Direct: the main path's motes, half the
// landmarks (3 each), half the foes (2 each), the boss's 12. Explorer: all of each.
const ORDER: Biome[] = ['forest', 'city', 'caverns', 'peaks', 'core'];
const SEEDS = [1, 2, 3, 4, 5];
const TERRAIN_FOES = false; // ChunkData.foes: true once the game spawns them (they add about 35 motes a level)
const income = ORDER.map((b) => {
  let P = 0, M = 0, L = 0, F = 0;
  for (const seed of SEEDS) for (let i = 0; i < LEVEL_CHUNKS; i++) {
    const c = generateChunk(seed, i, b);
    P += c.motes.length; M += c.motes.filter((m) => !m.side).length; L += c.landmarks.length;
    F += c.crawlers.length + c.flyers.length + c.shards.length + c.striders.length + c.swarm.length + c.swarmFlyers.length + (TERRAIN_FOES ? c.foes.length : 0);
  }
  const n = SEEDS.length; P /= n; M /= n; L /= n; F /= n;
  const k = KILL_MOTES[b] ?? 2;
  return { b, direct: M + 1.5 * L + 0.5 * k * F + 12, explorer: P + 3 * L + k * F + 12 };
});
console.log('check-light: motes per level (direct / explorer): ' + income.map((r) => `${r.b} ${r.direct.toFixed(0)} / ${r.explorer.toFixed(0)}`).join('; '));

// Greedy purchases carried over the five levels, cheapest affordable first, stats and powers alike (every power owned).
function run(route: 'direct' | 'explorer'): { perLevel: number[]; stat3: number } {
  const lv: Record<string, number> = {}; let bank = 0; const perLevel: number[] = []; let stat3Level = -1;
  income.forEach((r, k) => {
    bank += r[route]; let bought = 0;
    for (;;) {
      const next = UPGRADES.filter((u) => (lv[u.id] ?? 0) < u.costs.length && (!u.requires || (lv[u.requires] ?? 0) > 0))
        .map((u) => ({ u, c: u.costs[lv[u.id] ?? 0] })).filter((x) => x.c <= bank).sort((a, b) => a.c - b.c)[0];
      if (!next) break;
      bank -= next.c; lv[next.u.id] = (lv[next.u.id] ?? 0) + 1; bought++;
      if (next.u.id === 'damage' && lv.damage === 3 && stat3Level < 0) stat3Level = k;
    }
    perLevel.push(bought);
  });
  return { perLevel, stat3: stat3Level };
}
const direct = run('direct'), explorer = run('explorer');
const avg = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
console.log(`check-light: buys per level, direct ${direct.perLevel.join('/')} (avg ${avg(direct.perLevel).toFixed(2)}); explorer ${explorer.perLevel.join('/')} (avg ${avg(explorer.perLevel).toFixed(2)})`);
assert.ok(direct.perLevel.every((n) => n >= 1), `direct route buys nothing in some level: ${direct.perLevel.join('/')}`);
assert.ok(avg(explorer.perLevel) >= 1.6 && avg(explorer.perLevel) <= 2.2, `explorers buy ${avg(explorer.perLevel)} a level`);
// Rank 3 of one stat: an explorer who puts everything into it reaches the three ranks' total (a focused build).
const rank3 = UPGRADES.find((u) => u.id === 'damage')!.costs.reduce((a, c) => a + c, 0);
let cum = 0, focusLevel = -1;
income.forEach((r, k) => { cum += r.explorer; if (focusLevel < 0 && cum >= rank3) focusLevel = k + 1; });
console.log(`check-light: rank 3 of a stat (${rank3} motes) reached by an explorer focusing on it at level ${focusLevel}`);
assert.ok(focusLevel > 0 && focusLevel <= 5, 'an explorer cannot reach rank 3 in five levels');
assert.ok(UPGRADES.every((u) => u.costs.every((c) => c > 0)), 'a free upgrade');
void SWARM;
