// Review 3, A12/A13: routes the verifier proves are replayed through the shipping controller and Rapier, with the
// core's lifts moving on the world clock and the peaks' gusts blowing (nothing frozen), by the follower
// the in-page playtest agent uses too (src/world/plan.ts). Each run starts at the biome's start with its powers held and must reach
// the boss arena. Reports the time, what was ridden and the longest
// stretch with nothing to do: no jump, foe, mote, crystal or landmark. REPLAY_SEEDS=1,2,... for more.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initRapier } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { LEVEL_CHUNKS, LevelData, LEVEL_X0, START_X } from '../src/world/levelgen.ts';
import { Game } from '../src/game/game.ts';
import { CHAR_FOOT } from '../src/game/controller.ts';
import { LevelStream } from '../src/world/stream.ts';
import { forestDressing, type StreamAssets } from '../src/world/forestDressing.ts';
import { follow, makePlan, newWalker } from '../src/world/plan.ts';

await initRapier();
const stub = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => k in t ? t[k] : () => {}, set: (t: Record<string, unknown>, k: string, v) => { t[k] = v; return true; } });
const gm = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshBasicMaterial();
const assets: StreamAssets = { ash: m, bark: m, rock: m, blockRock: m, trees: [gm, gm, gm, gm], rocks: [gm], stump: gm, emberTree: gm, brazier: gm, lamp: gm };
const BIOMES = ['forest', 'city', 'caverns', 'peaks', 'core'] as const;
const SEEDS = (process.env.REPLAY_SEEDS ?? '1,7,15').split(',').map(Number);

const BIOME = process.env.REPLAY_BIOMES?.split(',') ?? BIOMES, EMPTY = 5;
let fails = 0;
for (const biome of BIOME as (typeof BIOMES)[number][]) for (const seed of SEEDS) {
  const lv = new LevelData(seed, biome), ground = makeGround(lv), plan = makePlan(lv);
  stub.facing = 1; const g = new Game(ground, stub as never, new THREE.PerspectiveCamera(), START_X);
  g.dashUnlocked = biome !== 'forest'; // each biome's start: the powers won before it
  const stream = new LevelStream(lv, ground, g.phys, forestDressing(assets));
  stream.update(START_X); stream.flush();
  // What there is to meet, along the level: motes on the way, foes, landmarks.
  const things: number[] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) { const c = lv.chunk(i); things.push(...c.motes.map((m) => m.x), ...c.foes.map((f) => f.x), ...c.crawlers, ...c.flyers, ...c.shards, ...c.striders, ...c.swarm, ...c.landmarks.map((l) => l.x)); }
  things.sort((a, b) => a - b);
  let w = newWalker(), met = 0, quiet = 0, quietMax = 0, quietX = 0, wasAir = false;
  const trail: string[] = []; const ridden = new Set<number>(), deathXs: number[] = []; let respawns = g.respawns, t = 0, best = START_X, stall = 0, lastX = 0, why = '';
  while (g.x < lv.arena.x0 - 2) {
    const o = follow(plan, g, lv, w); if (o.move) stub.facing = Math.sign(o.move);
    g.advance(1 / 60, () => ({ move: o.move, jump: o.jump, attack: o.attack && Math.round(t * 60) % 4 === 0, dash: o.dash }));
    stream.update(g.x); t += 1 / 60;
    quiet += 1 / 60; const air = !g.move.grounded;
    if ((air && !wasAir) || o.attack) quiet = 0; wasAir = air;
    while (met < things.length && things[met] < g.x + 2) { met++; quiet = 0; }
    if (quiet > quietMax) { quietMax = quiet; quietX = g.x; }
    if (g.x > best + 0.3) { best = g.x; stall = 0; } else stall += 1 / 60;
    g.lifts.forEach((L, i) => { if (g.move.grounded && Math.abs(g.x - L.l.cx) < L.l.hx + 0.15 && Math.abs(g.y - CHAR_FOOT - L.top) < 0.15) ridden.add(i); });
    if (g.respawns !== respawns) { respawns = g.respawns; deathXs.push(lastX); if (process.env.VERBOSE) console.log(trail.splice(0).join('\n') + `\n  died at ${lastX.toFixed(1)} (u ${((lastX + 32) % 32).toFixed(1)}, ${lv.chunk(LevelData.indexAt(lastX)).section}) t ${t.toFixed(1)}`); w = newWalker(); best = g.x; stall = 0; }
    lastX = g.x; if (process.env.VERBOSE === '2') { if (g.respawns === respawns && Math.round(t * 60) % 6 === 0) { trail.push(`    ${t.toFixed(1)} u${(g.x - LEVEL_X0) % 32 | 0}.${Math.floor((((g.x - LEVEL_X0) % 1) + 1) % 1 * 10)} feet ${(g.y - CHAR_FOOT).toFixed(2)} v ${g.move.vx.toFixed(1)} ${g.move.vy.toFixed(1)} ${g.move.grounded ? 'G' : '-'} move ${o.move} ${o.jump ? 'J' : ''}${o.dash ? 'D' : ''}${o.attack ? 'A' : ''} ${w.why} ${w.air ? JSON.stringify(w.air.e) : ''}`); if (trail.length > 30) trail.shift(); } }
    if (deathXs.filter((e) => Math.abs(e - (deathXs.at(-1) ?? 0)) < 4).length >= 6) { why = `stuck: 6 deaths near x ${deathXs.at(-1)!.toFixed(1)}`; break; }
    if (stall > 40) { why = `stalled at x ${g.x.toFixed(1)}`; break; }
    if (t > 900) { why = 'time limit'; break; }
  }
  const c = lv.chunk(LevelData.indexAt(deathXs.length && why.startsWith('stuck') ? deathXs.at(-1)! : g.x)), tag = `${biome} seed ${seed}`;
  if (!why && quietMax > EMPTY) why = `${quietMax.toFixed(1)} s with nothing to do at x ${quietX.toFixed(0)} (${lv.chunk(LevelData.indexAt(quietX)).section})`; // a wait on the tide counts too
  if (why) { fails++; console.log(`check-replay: FAIL ${tag}: ${why} (u ${(g.x - c.x0).toFixed(1)} of ${c.section} ${c.difficulty.toFixed(2)}, ${w.why}; ${deathXs.length} deaths)`); }
  else console.log(`check-replay: ${tag} reaches the arena in ${t.toFixed(0)} s, ${deathXs.length} deaths, ${ridden.size} of ${g.lifts.length} movers ridden, longest quiet ${quietMax.toFixed(1)} s at x ${quietX.toFixed(0)}`);
  if (!why && biome !== 'peaks') assert.ok(ridden.size > 0, `${tag}: nothing was ridden`);
}
assert.equal(fails, 0, `${fails} replays failed`);
