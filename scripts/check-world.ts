// World-state checks on the game's own modules (run with scripts/ts-resolve.mjs): relit landmarks survive their chunk
// being disposed and streamed back and a JSON round trip; gathering motes raises Luminance; the boss arena has no
// inescapable spot on any of 200 seeds. Run via `npm run check`.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initRapier, Physics } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { LevelData, START_X, STEP } from '../src/world/levelgen.ts';
import { LevelStream } from '../src/world/stream.ts';
import { forestDressing, type StreamAssets } from '../src/world/forestDressing.ts';
import { Progression, type ProgressionJSON } from '../src/game/progression.ts';
import { relightNear } from '../src/game/relight.ts';
import { Motes } from '../src/render/motes.ts';
import { TUNING } from '../src/game/controller.ts';

await initRapier();

// Relit ids persist through chunk dispose/restore and JSON.
{
  const level = new LevelData(7), ground = makeGround(level), phys = new Physics(START_X, ground.height(START_X));
  const g = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshBasicMaterial();
  const a: StreamAssets = { ash: m, bark: m, rock: m, blockRock: m, trees: [g, g, g, g], rocks: [g], stump: g, emberTree: g, brazier: g, lamp: g };
  const stream = new LevelStream(level, ground, phys, forestDressing(a));
  stream.update(START_X); stream.flush();
  const lm = [...stream.landmarks.values()][0];
  assert.ok(lm, 'a landmark is loaded at the start');
  const p = new Progression();
  assert.equal(relightNear(stream.landmarks.values(), lm.x + 10, false, p.relit), 0, 'far away: nothing relit');
  assert.equal(relightNear(stream.landmarks.values(), lm.x + 0.5, false, p.relit), 1, 'passing close relights it');
  assert.equal(relightNear(stream.landmarks.values(), lm.x, false, p.relit), 0, 'relit once only (its motes drop once)');
  stream.update(START_X + 600); stream.flush();
  assert.ok(!stream.landmarks.has(lm.id), 'its chunk was disposed');
  stream.update(START_X); stream.flush();
  assert.ok(stream.landmarks.has(lm.id), 'its chunk streamed back with the same id');
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.ok(back.relit.has(lm.id) && [...stream.landmarks.keys()].filter((id) => back.relit.has(id)).length === 1, 'relit after restore and JSON');
  assert.ok(lm.id.startsWith('7:'), 'id derives from the seed');
  assert.ok(![...new LevelData(8).chunk(LevelData.indexAt(lm.x)).landmarks].some((l) => l.id === lm.id), 'another seed has other ids');
  console.log(`check-world: landmark ${lm.id} stays relit through dispose/restore and JSON`);
}

// Motes: a player walking through gathers them, and Luminance rises.
{
  const stub = { emitter: () => ({ p: { x: 0, y: 0, z: 0 }, rate: 0, active: true }) };
  const motes = new Motes(stub as never, new THREE.Scene());
  const p = new Progression();
  p.collect(100);
  const l0 = p.luminance;
  for (let i = 0; i < 6; i++) motes.spawnLevel(`m${i}`, 3 + i * 4, 1.1);
  motes.spawnDrop(12, 0.3, 2);
  let x = 0;
  for (let t = 0; t < 8 * 60; t++) { x += TUNING.maxSpeed / 60; motes.step(1 / 60, x, 0.62, (id) => { p.collect(1); if (id) p.taken.add(id); }); }
  assert.equal(p.taken.size, 6, 'every level mote on the path is gathered');
  assert.equal(p.total, 108, 'and the drops');
  assert.ok(p.luminance > l0, 'Luminance rises');
  console.log(`check-world: 8 motes gathered, Luminance ${l0.toFixed(3)} -> ${p.luminance.toFixed(3)}`);
}

// Arena: flat floor from the entrance to the end wall, no pits, no blocks but the wall, a climbable ramp in, so every
// spot can walk back out and reach the boss; the end wall is the only bound.
for (let seed = 1; seed <= 200; seed++) {
  const lv = new LevelData(seed), a = lv.arena;
  for (let x = a.x0; x < a.x1 - 1; x += STEP) assert.ok(Math.abs(lv.height(x) - a.floor) < 0.05, `seed ${seed}: arena floor not flat at ${x}`);
  for (let x = a.x0 - 12; x < a.x0; x += STEP) assert.ok(Math.abs(lv.height(x + STEP) - lv.height(x)) < STEP * 1.2, `seed ${seed}: ramp into the arena too steep at ${x}`);
  for (const i of [LevelData.indexAt(a.x0), LevelData.indexAt(a.x1 - 1)]) {
    const c = lv.chunk(i);
    assert.equal(c.pits.length, 0, `seed ${seed}: pit in the arena`);
    assert.ok(c.boxes.every((b) => b.kind === 'end' && b.cx - b.hx >= a.x1 - 1.01), `seed ${seed}: a block inside the arena`);
  }
}
console.log('check-world: arena flat, open and walkable on 200 seeds');

// Biomes: finishing the forest moves the run to the city with Flare Dash held; the save round-trips biome and
// checkpoint; old saves (no biome) load as the forest; city ids never collide with forest ids.
{
  const p = new Progression();
  p.collect(30); p.relit.add('7:lamp:1200'); p.checkpoint = 176;
  assert.equal(p.biome, 'forest');
  p.enterCity();
  assert.equal(p.biome, 'city'); assert.ok(p.powers.has('dash'), 'entering the city holds Flare Dash');
  assert.equal(p.checkpoint, undefined, 'the city starts at its own start');
  p.checkpoint = 410;
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.equal(back.biome, 'city'); assert.equal(back.checkpoint, 410); assert.equal(back.total, 30); assert.ok(back.powers.has('dash') && back.relit.has('7:lamp:1200'));
  const old = { ...p.toJSON() } as Partial<ProgressionJSON>; delete old.biome; delete old.checkpoint;
  assert.equal(Progression.fromJSON(old as ProgressionJSON).biome, 'forest', 'a save from before biomes loads as the forest');
  for (const seed of [1, 7, 99]) {
    const f = new LevelData(seed, 'forest'), c = new LevelData(seed, 'city');
    const fid = new Set<string>(), cid = new Set<string>();
    for (let i = 0; i < 44; i++) { for (const l of f.chunk(i).landmarks) fid.add(l.id); for (const l of c.chunk(i).landmarks) cid.add(l.id); }
    assert.ok(cid.size > 0 && [...cid].every((id) => !fid.has(id) && id.includes(':city:')), `seed ${seed}: city landmark ids are their own`);
  }
  console.log('check-world: forest -> city transition, save round trip (biome, checkpoint), distinct city ids');
}
// The city's end leads into the caverns with Flare Dash and Arc held (its upgrades kept); the save round-trips it;
// cavern landmark ids are their own.
{
  const p = new Progression();
  p.enterCity(); p.powers.add('arc'); p.collect(40); p.upgrades.arcChain = 1; p.checkpoint = 300;
  p.enterCaverns();
  assert.equal(p.biome, 'caverns'); assert.ok(p.powers.has('dash') && p.powers.has('arc'), 'the caverns hold Flare Dash and Arc');
  assert.equal(p.checkpoint, undefined, 'the caverns start at their own start');
  p.checkpoint = 222;
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.equal(back.biome, 'caverns'); assert.equal(back.checkpoint, 222); assert.equal(back.level('arcChain'), 1); assert.ok(back.powers.has('arc'));
  for (const seed of [1, 7, 99]) {
    const ids = new Set<string>(), others = new Set<string>();
    const cv = new LevelData(seed, 'caverns');
    for (let i = 0; i < 44; i++) { for (const l of cv.chunk(i).landmarks) ids.add(l.id); for (const b of ['forest', 'city'] as const) for (const l of new LevelData(seed, b).chunk(i).landmarks) others.add(l.id); }
    assert.ok(ids.size > 0 && [...ids].every((id) => !others.has(id) && id.includes(':caverns:')), `seed ${seed}: cavern landmark ids are their own`);
  }
  // The Geode's death gives Gravity Well; it and its upgrades survive the save, and the upgrades wait for the power.
  const { wellLevel } = await import('../src/game/combat.ts');
  assert.equal(back.canBuy('wellRadius'), false, 'Gravity Well upgrades wait for the Geode');
  back.powers.add('well'); back.collect(300);
  assert.ok(back.buy('wellRadius') && !back.canBuy('wellRadius'), 'the radius upgrade buys once');
  assert.ok(back.buy('wellShield'), 'the shield follows the radius');
  const again = Progression.fromJSON(JSON.parse(JSON.stringify(back.toJSON())) as ProgressionJSON);
  assert.ok(again.powers.has('well') && again.level('wellRadius') === 1 && again.level('wellShield') === 1);
  assert.equal(wellLevel(again.powers, (id) => again.level(id)), 3, 'the well at full strength after the round trip');
  console.log('check-world: city -> caverns transition, save round trip (arc, Gravity Well and their upgrades), distinct cavern ids');
}
// The caverns' end climbs into the storm peaks with Flare Dash, Arc and Gravity Well held; the save round-trips it.
{
  const p = new Progression();
  p.enterCaverns(); p.collect(60); p.upgrades.wellRadius = 1; p.checkpoint = 400;
  p.enterPeaks();
  assert.equal(p.biome, 'peaks'); assert.ok(['dash', 'arc', 'well'].every((k) => p.powers.has(k)), 'the peaks hold dash, Arc and Gravity Well');
  assert.equal(p.checkpoint, undefined, 'the peaks start at their own start');
  p.checkpoint = 333;
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.equal(back.biome, 'peaks'); assert.equal(back.checkpoint, 333); assert.equal(back.level('wellRadius'), 1); assert.ok(back.powers.has('well'));
  for (const seed of [1, 7, 99]) {
    const ids = new Set<string>(), others = new Set<string>();
    for (let i = 0; i < 44; i++) { for (const l of new LevelData(seed, 'peaks').chunk(i).landmarks) ids.add(l.id); for (const b of ['forest', 'city', 'caverns'] as const) for (const l of new LevelData(seed, b).chunk(i).landmarks) others.add(l.id); }
    assert.ok(ids.size > 0 && [...ids].every((id) => !others.has(id) && id.includes(':peaks:')), `seed ${seed}: peak landmark ids are their own`);
  }
  // The Tempest's death gives Time Dilation; its upgrades and the power survive the save.
  back.powers.add('dilation'); back.collect(700);
  assert.ok(!back.buy('dilateEcho'), 'striking afterimages need the longer dilation first');
  assert.ok(back.buy('dilateLong') && back.buy('dilateEcho'));
  const again = Progression.fromJSON(JSON.parse(JSON.stringify(back.toJSON())) as ProgressionJSON);
  assert.ok(again.powers.has('dilation') && again.level('dilateLong') === 1 && again.level('dilateEcho') === 1);
  const { dilationLevel } = await import('../src/game/combat.ts');
  assert.equal(dilationLevel(again.powers, (id) => again.level(id)), 3, 'dilation at full strength after the round trip');
  console.log('check-world: caverns -> peaks transition, save round trip (well, Time Dilation and their upgrades), distinct peak ids');
}
// The peaks' end descends into the core with all four earlier powers held; the save round-trips it.
{
  const p = new Progression();
  p.enterPeaks(); p.collect(80); p.upgrades.dilateLong = 1; p.checkpoint = 500;
  p.enterCore();
  assert.equal(p.biome, 'core'); assert.ok(['dash', 'arc', 'well', 'dilation'].every((k) => p.powers.has(k)), 'the core holds all four earlier powers');
  assert.equal(p.checkpoint, undefined, 'the core starts at its own start');
  p.checkpoint = 222;
  const back = Progression.fromJSON(JSON.parse(JSON.stringify(p.toJSON())) as ProgressionJSON);
  assert.equal(back.biome, 'core'); assert.equal(back.checkpoint, 222); assert.equal(back.level('dilateLong'), 1); assert.ok(back.powers.has('dilation'));
  console.log('check-world: peaks -> core transition, save round trip (dilation and its upgrade)');
}

// The forest's boulder dressing (reviews 36-37): over 200 seeds, every vertex of every boulder rock the level's own
// chunk build makes lies behind the blocks' front faces (nothing between the camera and the play plane), and none
// sits within 0.3 m of a ledge lip it reaches across (its chunk's or a neighbour's); on its host's own top, only
// above the face. Chunks are built exactly as the stream builds them (chunkBlocksGeometry, the boulders on).
{
  const { chunkBlocksGeometry, FRONT_Z, TOP_CLEAR } = await import('../src/world/level.ts');
  const { makeGround } = await import('../src/world/terrain.ts');
  const { LevelData: LD, LEVEL_CHUNKS: LC } = await import('../src/world/levelgen.ts');
  const { blockSeed } = await import('../src/world/stream.ts');
  let rocks = 0, verts = 0;
  for (let seed = 1; seed <= 200; seed++) {
    const lv = new LD(seed, 'forest'), g = makeGround(lv);
    for (let i = 0; i < LC; i++) {
      const c = lv.chunk(i), near = [i - 1, i, i + 1].filter((j) => j >= 0 && j < LC).flatMap((j) => lv.chunk(j).boxes);
      const built: [typeof c.boxes[number], THREE.BufferGeometry][] = [];
      const gen = chunkBlocksGeometry(c.boxes, (x, z) => g.groundY(x, z), blockSeed(seed, i), true, (b, geo) => built.push([b, geo]));
      for (let r = gen.next(); !r.done; r = gen.next());
      for (const [b, geo] of built) {
        rocks++;
        const p = geo.attributes.position as THREE.BufferAttribute;
        for (let v = 0; v < p.count; v++) {
          const x = p.getX(v), y = p.getY(v), z = p.getZ(v); verts++;
          assert.ok(z <= FRONT_Z + 1e-4, `seed ${seed} x ${x.toFixed(2)}: a boulder vertex at z ${z.toFixed(2)}, in front of the blocks' faces (${FRONT_Z})`);
          for (const o of near) {
            if (o.kind === 'ceiling' || o.kind === 'overhang' || x < o.cx - o.hx || x > o.cx + o.hx) continue;
            const lip = o.cy + o.hy;
            if (Math.abs(y - lip) >= 0.3) continue; // clear of the lip
            // Its own host: only hidden inside the block, or on its top behind the walkable edge (a slab sunk to its lip
            // near the front is caught).
            if (o === b && ((y < lip && z >= FRONT_Z - (b.kind === 'end' ? 6 : 2.8)) || z <= FRONT_Z - TOP_CLEAR)) continue;
            assert.fail(`seed ${seed}: a boulder vertex (${x.toFixed(2)}, ${y.toFixed(2)}) on the ledge lip at y ${lip.toFixed(2)} (x ${(o.cx - o.hx).toFixed(2)}..${(o.cx + o.hx).toFixed(2)})`);
          }
        }
      }
    }
  }
  assert.ok(rocks > 1000, `only ${rocks} boulder rocks over 200 seeds`);
  console.log(`  boulders: ${rocks} built rocks (${verts} vertices) over 200 forest seeds, all behind the play line and clear of every ledge lip`);
}
