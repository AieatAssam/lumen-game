// Boss cycles: with no strikes (the player stands still), how long each boss goes between one opening and the next. From zero
// light a gate power waits LIGHT.cost / LIGHT.trickle seconds; that wait must be shorter than every such gap, or a player
// at zero could never reach the opening. Run via `npm run check`.
import assert from 'node:assert/strict';
import * as B from '../src/game/boss.ts';
import * as U from '../src/game/undertow.ts';
import * as G from '../src/game/geode.ts';
import * as Tm from '../src/game/tempest.ts';
import * as Ht from '../src/game/heart.ts';
import { LevelData } from '../src/world/levelgen.ts';
import { OPENING_SHARE } from '../src/game/hazards.ts';
import type { Biome } from '../src/world/levelgen.ts';

const DT = 1 / 60;
interface S { mode: string; t: number; hp: number; win?: number; x: number }
interface Boss { biome: Biome; name: string; make(x: number, seed: number): S; step(s: S, px: number, a: LevelData['arena']): void; open(s: S): boolean; hit(s: S, dmg: number, id: number): number; aid?(s: S): void }
const BOSSES: Boss[] = [
  { biome: 'forest', name: 'Warden', make: B.newBoss as never, step: (s, px, a) => B.stepBoss(s as never, DT, px, true, a), open: (s) => B.coreOpen(s as never), hit: (s, d, id) => B.hitBoss(s as never, -1e4, 1e4, B.BOSS.coreLow, d, id) },
  { biome: 'city', name: 'Undertow', make: U.newUndertow as never, step: (s, px, a) => U.stepUndertow(s as never, DT, px, true, a), open: (s) => U.undertowOpen(s as never), hit: (s, d, id) => U.hitUndertow(s as never, -1e4, 1e4, U.UNDERTOW.coreLow, d, id) },
  { biome: 'caverns', name: 'Geode', make: G.newGeode as never, step: (s, px, a) => G.stepGeode(s as never, DT, px, true, a), open: (s) => G.geodeOpen(s as never), hit: (s, d, id) => G.hitGeode(s as never, -1e4, 1e4, G.geodeHeartY(s as never), d, id) },
  { biome: 'peaks', name: 'Tempest', make: Tm.newTempest as never, step: (s, px, a) => Tm.stepTempest(s as never, DT, px, true, a), open: (s) => Tm.tempestOpen(s as never), hit: (s, d, id) => Tm.hitTempest(s as never, -1e4, 1e4, Tm.tempestHeartY(s as never), d, id), aid: (s) => Tm.wellTempest(s as never, s.x) },
  { biome: 'core', name: 'Heart', make: Ht.newHeart as never, step: (s, px, a) => Ht.stepHeart(s as never, DT, px, true, a), open: (s) => Ht.heartOpen(s as never), hit: (s, d, id) => Ht.hitHeart(s as never, -1e4, 1e4, (s as unknown as { y: number }).y, d, id), aid: (s) => Ht.wellHeart(s as never, s.x) },
];

import { LIGHT } from '../src/game/combat.ts';
import { bossNeed } from '../src/game/needs.ts';

// Waits from zero light to each gate power, at the trickle rate.
const WAIT = { arc: LIGHT.cost.arc / LIGHT.trickle, well: LIGHT.cost.well / LIGHT.trickle, nova: LIGHT.cost.nova / LIGHT.trickle };
const HORIZON = 240; // seconds of boss time simulated per boss
const cycles: string[] = [], short: string[] = [];
for (const b of BOSSES) {
  const a = new LevelData(1, b.biome).arena, s = b.make(a.x0 + 24, 1), px = a.x0 + 20;
  // The phases whose gates only show past two-thirds of a boss's health (the Geode's high heart, the Tempest's soar): start
  // them there, so the sim reaches the gate. (Their openings are then driven by that phase, not by a stationary player.)
  if (b.name === 'Geode' || b.name === 'Tempest') { s.hp = 1; s.phase = 2; }
  // Openings that need a gate power (needs.ts): the boss state's own rising edges, per power.
  const starts: Record<string, number[]> = { arc: [], well: [], nova: [] }, open: number[] = [];
  let was: Record<string, boolean> = {}, wasOpen = false;
  for (let t = 0; t < HORIZON; t += DT) {
    b.step(s, px, a);
    if (b.aid && Math.floor(t / DT) % 240 === 0) b.aid(s);
    const need = bossNeed(b.biome, s as never)?.act;
    for (const k of Object.keys(starts)) { const now = need === k; if (now && !was[k]) starts[k].push(t); was[k] = now; }
    const o = b.open(s); if (o && !wasOpen) open.push(t); wasOpen = o;
  }
  assert.ok(open.length >= 2, `${b.name}: fewer than two openings in ${HORIZON} s`);
  const gaps = open.slice(1).map((t, i) => t - open[i]);
  cycles.push(`${b.name} ${open.length} openings, gaps ${Math.min(...gaps).toFixed(1)}-${Math.max(...gaps).toFixed(1)} s`);
  for (const k of Object.keys(starts)) {
    const at = starts[k];
    if (at.length < 2) continue; // this boss never asks for this power
    const g = at.slice(1).map((t, i) => t - at[i]), shortest = Math.min(...g);
    cycles.push(`  ${b.name} needs ${k}: ${at.length} times, gaps ${shortest.toFixed(1)}-${Math.max(...g).toFixed(1)} s`);
    const w = WAIT[k as keyof typeof WAIT];
    if (w >= shortest) short.push(`${b.name} ${k} waits ${w.toFixed(1)} >= ${shortest.toFixed(1)}`);
  }
}
console.log('check-boss-cycles: ' + cycles.join('; '));
assert.deepEqual(short, [], 'a gate power waits as long as a gap between openings: ' + short.join('; '));
console.log('check-boss-cycles: ' + cycles.join('; '));
console.log(`check-boss-cycles: from zero, arc waits ${WAIT.arc.toFixed(1)} s, well and nova ${WAIT.well.toFixed(1)} s`);
