// Review 3, A12/A13: routes the verifier proves are replayed through the shipping controller and Rapier, with the
// core's lifts moving on the world clock and the peaks' gusts blowing (nothing frozen), by the same route rules the
// in-page playtest agent uses (route-bot.js). Each run starts at the biome's start with its powers held and must reach
// the boss arena. Reports how many lifts were ridden and how long gusts pushed. REPLAY_SEEDS=1,2,... for more.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initRapier } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { Game } from '../src/game/game.ts';
import { CHAR_FOOT } from '../src/game/controller.ts';
import { LevelStream } from '../src/world/stream.ts';
import { forestDressing, type StreamAssets } from '../src/world/forestDressing.ts';
import './route-bot.js';

await initRapier();
const stub = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => k in t ? t[k] : () => {}, set: (t: Record<string, unknown>, k: string, v) => { t[k] = v; return true; } });
const routeBot = (globalThis as unknown as { routeBot: (g: Game, lv: LevelData, A: Record<string, unknown>, o: Record<string, boolean>, rnd: () => number) => boolean }).routeBot;
const gm = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshBasicMaterial();
const assets: StreamAssets = { ash: m, bark: m, rock: m, blockRock: m, trees: [gm, gm, gm, gm], rocks: [gm], stump: gm, emberTree: gm, brazier: gm, lamp: gm };
const BIOMES = ['forest', 'city', 'caverns', 'peaks', 'core'] as const;
const SEEDS = (process.env.REPLAY_SEEDS ?? '1,7,15').split(',').map(Number);

let fails = 0;
for (const biome of BIOMES) for (const seed of SEEDS) {
  const lv = new LevelData(seed, biome), ground = makeGround(lv);
  const g = new Game(ground, stub as never, new THREE.PerspectiveCamera(), START_X);
  g.dashUnlocked = biome !== 'forest'; // each biome's start: the powers won before it
  const stream = new LevelStream(lv, ground, g.phys, forestDressing(assets));
  stream.update(START_X); stream.flush();
  let rs = seed * 7919 + 1; const rnd = () => ((rs = (Math.imul(rs, 1103515245) + 12345) >>> 0) / 4294967296);
  const A: Record<string, number | boolean> & { jit: number; retry: number; stallT: number; jumpT: number; bestX: number } = { jit: 0, retry: 0, dashPit: false, stallT: 0, jumpT: 0, bestX: -1e9 };
  const ridden = new Set<number>(); let gustS = 0, deaths = 0, lastDeathX = -1e9, respawns = g.respawns, t = 0;
  const deathXs: number[] = [];
  let why = '';
  while (g.x < lv.arena.x0) {
    const o: Record<string, boolean> = { right: true, left: false, jump: false, dash: false };
    routeBot(g, lv, A, o, rnd);
    const raw = { move: o.right ? 1 : o.left ? -1 : 0, jump: o.jump, attack: false, dash: o.dash };
    g.advance(1 / 60, () => raw);
    stream.update(g.x);
    t += 1 / 60;
    if (g.x > A.bestX + 0.3) { A.bestX = g.x; A.stallT = 0; } else A.stallT += 1 / 60;
    g.lifts.forEach((L, i) => { if (g.move.grounded && Math.abs(g.x - L.l.cx) < L.l.hx + 0.15 && Math.abs(g.y - CHAR_FOOT - L.top) < 0.15) ridden.add(i); });
    if (g.gust.k > 0.5) gustS += 1 / 60;
    if (g.respawns !== respawns) {
      respawns = g.respawns; deaths++; deathXs.push(lastDeathX = A.bestX);
      A.retry = Math.abs(A.bestX - (deathXs.at(-2) ?? -1e9)) < 3 ? A.retry + 1 : 0;
      A.jit = A.retry ? (rnd() - 0.6) * 0.9 : 0; A.bestX = g.x; A.stallT = 0;
    }
    if (deathXs.some((d) => deathXs.filter((e) => Math.abs(e - d) < 4).length >= 10)) { why = `stuck: 10 deaths near x ${lastDeathX.toFixed(1)}`; break; }
    if (A.stallT > 40) { why = `stalled at x ${g.x.toFixed(1)}`; break; }
    if (t > 1200) { why = 'time limit'; break; }
  }
  const tag = `${biome} seed ${seed}`;
  const extra = biome === 'core' ? `, ${ridden.size} lifts ridden` : biome === 'peaks' ? `, ${gustS.toFixed(0)} s in gusts` : '';
  if (why) { fails++; console.log(`check-replay: FAIL ${tag}: ${why} (${deaths} deaths)`); }
  else console.log(`check-replay: ${tag} reaches the arena in ${t.toFixed(0)} s, ${deaths} deaths${extra}`);
  if (!why && biome === 'core') assert.ok(ridden.size > 0, `${tag}: no lift was ridden`);
}
assert.equal(fails, 0, `${fails} replays failed`);
