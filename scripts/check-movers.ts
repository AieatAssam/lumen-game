// The level's moving solids (game/movers.ts), and the one thing Rapier does to them: a body standing on a kinematic
// platform that is still or sinking used to freeze in place, unable to walk.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { LIFT_THICK, MOVER, TIDE, tideAt, LevelData, LEVEL_CHUNKS, type Lift } from '../src/world/levelgen.ts';
import { AWAY, newMover, stepMover, strikeKeys, type MoverEvent } from '../src/game/movers.ts';
import { initRapier } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { Game } from '../src/game/game.ts';
import { CHAR_FOOT } from '../src/game/controller.ts';

const DT = 1 / 60, of = (kind: Lift['kind']): Lift => ({ cx: 0, hx: 1, y0: 1, y1: 2, period: 4, phase: 0, kind });
const seen = (m: ReturnType<typeof newMover>, ticks: number, weighed: (t: number) => boolean, blocked = false, lit = 0) => {
  const out: [number, MoverEvent][] = []; for (let i = 0; i < ticks; i++) { const e = stepMover(m, i * DT, DT, weighed(i * DT), blocked, lit); if (e) out.push([i * DT, e]); } return out;
};
// A bough holds for MOVER.hold after one touch, is gone for MOVER.gone, and never regrows through a body.
{
  const b = newMover(of('bough')), ev = seen(b, 60 * 5, (t) => t < 0.05);
  assert.deepEqual(ev.map((e) => e[1]), ['crack', 'crumble', 'regrow']);
  assert.ok(Math.abs(ev[1][0] - MOVER.hold) < 0.05 && Math.abs(ev[2][0] - MOVER.hold - MOVER.gone) < 0.05, `bough times ${JSON.stringify(ev)}`);
  const c = newMover(of('bough')); assert.deepEqual(seen(c, 600, () => true, true).map((e) => e[1]), ['crack', 'crumble'], 'a bough regrew through a body'); assert.equal(c.top, AWAY);
  assert.equal(seen(newMover(of('bough')), 600, () => false).length, 0, 'an untouched bough crumbled');
}
// Debris sinks under weight and comes back up; a crystal's platforms hold only while it is lit.
{
  const d = newMover(of('debris')); seen(d, 60, () => true); assert.ok(Math.abs(d.t - MOVER.sink) < 0.03); seen(d, 60 * 3, () => false); assert.equal(d.t, 0);
  const l = newMover(of('lume')); assert.equal(l.top, AWAY); assert.equal(stepMover(l, 0, DT, false, false, 5), 'lit'); assert.equal(l.top, 2); assert.equal(stepMover(l, 0, DT, true, false, 0), 'dim'); assert.equal(l.top, AWAY);
  const keys = [{ k: { x: 5, y: 0, group: 1 }, lit: 0 }, { k: { x: 9, y: 0, group: 2 }, lit: 0 }];
  assert.equal(strikeKeys(keys, 4, 5.5, 1).length, 1); assert.ok(keys[0].lit === MOVER.lit && keys[1].lit === 0); assert.equal(strikeKeys(keys, 4, 5.5, 5).length, 0, 'a blow 5 m up lit a crystal');
  assert.ok(tideAt(0) === 0 && Math.abs(tideAt(TIDE.period / 2) - 1) < 1e-9);
}
// Walking on a solid that stands still, sinks or rises: the real Game on the core's and the city's movers.
await initRapier();
const stub = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => k in t ? t[k] : () => {}, set: (t: Record<string, unknown>, k: string, v) => { t[k] = v; return true; } });
for (const [biome, kind] of [['core', 'lift'], ['city', 'raft'], ['city', 'debris'], ['forest', 'bough']] as const) {
  const lv = new LevelData(1, biome), g = new Game(makeGround(lv), stub as never, new THREE.PerspectiveCamera(), 0);
  let n = 0;
  for (let i = 0; i < LEVEL_CHUNKS && n < 1; i++) for (const L of g.lifts) if (n < 1 && (L.l.kind ?? 'lift') === kind && LevelData.indexAt(L.l.cx) === i) {
    n++;
    for (const wait of kind === 'bough' ? [0] : [0, 1.2, 2.4, 3.6, 5, 6.5]) { // at six phases of its travel; a bough only once
      for (let t = 0; t < wait * 60; t++) g.step({ move: 0, jumpPressed: false, jumpHeld: false, attack: false });
      const x0 = L.l.cx - L.l.hx + 0.35, y = L.top + CHAR_FOOT + 0.03; g.x = x0; g.phys.teleport(x0, y); g.y = y; g.move.vx = 0; g.move.vy = 0;
      for (let t = 0; t < 22; t++) g.step({ move: 1, jumpPressed: false, jumpHeld: false, attack: false });
      assert.ok(g.x - x0 > 0.7, `${biome}: a body on a ${kind} (phase ${wait} s) walked ${(g.x - x0).toFixed(2)} m in 22 ticks`);
    }
  }
  assert.equal(n, 1, `${biome}: no ${kind}`);
}
// A jump into a platform's underside comes back down, even while it pushes along it: the body used to hang there.
for (const [biome, kind] of [['caverns', 'lume'], ['city', 'debris'], ['forest', 'bough']] as const) {
  const g = new Game(makeGround(new LevelData(1, biome)), stub as never, new THREE.PerspectiveCamera(), 0), L = g.lifts.find((q) => q.l.kind === kind)!;
  for (const q of g.keys) q.lit = 99;
  g.step({ move: 0, jumpPressed: false, jumpHeld: false, attack: false });
  let hung = 0;
  for (let dx = -0.45; dx < 0.5; dx += 0.05) for (const vy of [3, 5, 7, 9]) { // met anywhere about its near edge, at any pace
    for (const q of g.keys) q.lit = 99;
    const under = L.top - LIFT_THICK - CHAR_FOOT; g.x = L.l.cx - L.l.hx + dx; g.y = under - 0.25; g.phys.teleport(g.x, g.y); g.move.vx = 5; g.move.vy = vy;
    let n = 0; for (let t = 0; t < 40; t++) { const x = g.x, y = g.y; g.step({ move: 1, jumpPressed: false, jumpHeld: true, attack: false }); if (!g.move.grounded && Math.abs(g.x - x) < 1e-3 && Math.abs(g.y - y) < 1e-3) n++; }
    hung = Math.max(hung, n);
  }
  assert.ok(hung < 12, `${biome}: a head against a ${kind} hung there for ${hung} ticks`);
}
console.log('check-movers: boughs hold, crumble and regrow on time; debris sinks and rises; crystals light their own platforms; a body walks freely on every mover at six phases and never hangs from one');
