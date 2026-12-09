// Regression checks for the review's findings that need the live Game (Rapier, controller, combat). Run via `npm run check`.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { initRapier } from '../src/game/physics.ts';
import { makeGround } from '../src/world/terrain.ts';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { Game } from '../src/game/game.ts';
import { COMBAT, NOVA, novaCharge } from '../src/game/combat.ts';
import type { RawInput } from '../src/game/input.ts';
import { LevelStream } from '../src/world/stream.ts';
import { forestDressing, type StreamAssets } from '../src/world/forestDressing.ts';

await initRapier();
const stub = new Proxy({}, { get: (t: Record<string, unknown>, k: string) => k in t ? t[k] : () => {}, set: (t: Record<string, unknown>, k: string, v) => { t[k] = v; return true; } });
const make = () => {
  const level = new LevelData(1), ground = makeGround(level);
  const g = new Game(ground, stub as never, new THREE.PerspectiveCamera(), START_X);
  const gm = new THREE.BoxGeometry(1, 1, 1), m = new THREE.MeshBasicMaterial();
  const a: StreamAssets = { ash: m, bark: m, rock: m, blockRock: m, trees: [gm, gm, gm, gm], rocks: [gm], stump: gm, emberTree: gm, brazier: gm, lamp: gm };
  const stream = new LevelStream(level, ground, g.phys, forestDressing(a));
  stream.update(START_X); stream.flush();
  for (let i = 0; i < 60; i++) g.step({ move: 0, jumpPressed: false, jumpHeld: false }); // settle on the ground
  return g;
};
const N: RawInput = { move: 0, jump: false, attack: false, dash: false };
const run = (g: Game, n: number, inp: Partial<RawInput> = {}) => { for (let i = 0; i < n; i++) g.advance(1 / 60, () => ({ ...N, ...inp })); };

// 7: a swing coiled at death does not strike at the checkpoint; a full Nova charge does not burst there; Phoenix saves pit deaths.
{
  const g = make();
  let strikes = 0; const hit0 = g.drainImpacts.bind(g);
  run(g, 1, { attack: true });
  let deaths = 0; g.onRespawn = () => deaths++;
  g.combat.invuln = 0; g.damagePlayer(99, g.x - 1); // dies during the wind-up
  assert.equal(deaths, 1, 'died'); assert.equal(g.combat.hp, COMBAT.maxHealth, 'respawned');
  const swing = (g as unknown as { struck: boolean }).struck;
  assert.equal(swing, true, 'the coiled swing ended at death');
  void hit0; void strikes;
}
{
  const g = make();
  g.novaLevel = 1;
  run(g, Math.ceil(novaCharge(1) * 60) + 5, { nova: true });
  assert.ok(g.novaT >= novaCharge(1), 'fully charged ' + g.novaT + ' ' + g.simTime);
  let burst = false; g.onNova = (e) => { if (e === 'burst') burst = true; };
  g.combat.invuln = 0; g.damagePlayer(99, g.x - 1);
  run(g, 10);
  assert.equal(burst, false, 'no Nova burst at the checkpoint from a charge gathered before death');
  assert.ok(g.novaT < 0);
  void NOVA;
}
{
  const g = make();
  g.ups.add('phoenix');
  const x0 = g.x;
  g.die(); // as a pit would
  assert.ok(!g.ups.has('phoenix'), 'Phoenix spent on a pit death');
  assert.ok(Math.abs(g.x - x0) < 0.5, 'revived on the ground it last stood on');
}

// 8: a jump pressed during hit-stop is not lost: it jumps when motion resumes.
{
  const g = make();
  g.hitStop = 0.1;
  run(g, 1, { jump: true }); // tapped and released inside the hit-stop
  run(g, 12);
  assert.ok(!g.grounded || g.move.vy > 0, 'the jump pressed during hit-stop happened');
}
// 19: every kill pays even when more than the FX pool fall in one tick; Overcharge doubles power damage; Swarm draws.
{
  const g = make();
  const hit = (g as unknown as { onEnemyHit: (h: { x: number; y: number; killed: boolean }) => void }).onEnemyHit;
  for (let i = 0; i < 12; i++) hit({ x: i, y: 0, killed: true });
  let n = 0; g.drainKills(() => n++);
  assert.equal(n, 12, 'twelve kills in one tick, twelve rewards');
  assert.equal(g.dmgK, 1); g.ups.add('overcharge'); assert.equal(g.dmgK, 2, 'Overcharge doubles every strike');
}
{
  const { Motes } = await import('../src/render/motes.ts');
  const m = new Motes(stub as never, new THREE.Scene());
  let over = 0; for (let i = 0; i < 40; i++) over += m.spawnDrop(0, 0, 1);
  assert.ok(over > 0, 'the pool fills'); 
  assert.equal(m.despawnFar(500, 60) + over, 40, 'drops left behind are banked, none lost');
}
console.log('check-review-game: 19 kills, Overcharge, drops banked; 7 respawn clears swing/Nova, Phoenix on pits; 8 presses survive hit-stop');

// Review 2, A19: Overcharge doubles the Heart's direct Nova; Prism splits the dash into three heights.
{
  const g = make(); g.novaLevel = 1; g.ups.add('overcharge');
  const dmg: number[] = [];
  g.boss = new Proxy({ nova: (_x: number, _y: number, _r: number, d: number) => { dmg.push(d); }, strike: () => 0, s: { mode: 'fight', hp: 99, x: 0 } } as Record<string, unknown>, { get: (t, k: string) => k in t ? t[k] : () => 0 }) as never;
  run(g, Math.ceil(novaCharge(1) * 60) + 5, { nova: true }); run(g, 3);
  assert.ok(dmg.length === 1 && dmg[0] === NOVA.damage * 2, `Overcharge doubles the Heart's Nova: ${dmg}`);
}
{
  const g = make(); g.dashUnlocked = true; g.ups.add('prism');
  const ys = new Set<number>();
  g.enemies = new Proxy({ strike: (_a: number, _b: number, y: number) => { ys.add(+y.toFixed(2)); return 0; }, list: [] } as Record<string, unknown>, { get: (t, k: string) => k in t ? t[k] : () => 0 }) as never;
  run(g, 1, { dash: true }); run(g, 20);
  assert.ok(ys.size >= 3, `Prism splits the dash into three heights: ${[...ys]}`);
}
console.log('check-review-game: Overcharge on the Heart, Prism on the dash');

// Review 2, minor 7: a respawn leaves nothing of the death's moment: no Well, burn, shield, Dilation, afterimages, or
// wall contact from where the body fell.
{
  const g = make();
  g.well = { x: g.x, y: g.y, t: 0.1, r: 3 }; g.burn = { x: g.x, y: g.y, t: 0, next: 0 }; g.shield = 2; g.shieldT = 1;
  g.dilateLevel = 3; run(g, 1, { time: true }); run(g, 30);
  assert.ok(g.worldScale < 1 && g.echoes.length > 0, 'Dilation running with afterimages before the death');
  g.phys.contacts = { grounded: false, wall: 1 };
  g.die(); // as a pit would (a hit would meet the shield first)
  assert.ok(!g.well && !g.burn && g.shield === 0 && g.echoes.length === 0 && g.phys.contacts.wall === 0, 'transients cleared ' + JSON.stringify([!!g.well, !!g.burn, g.shield, g.echoes.length, g.phys.contacts, g.combat.hp]));
  run(g, 20); assert.ok(g.worldScale > 0.99, `the world runs at full speed after the respawn: ${g.worldScale}`);
  console.log('check-review-game: a respawn clears Well, burn, shield, Dilation and wall contact');
}

// Review 2, minors 8 and 9: a menu opening lets a full Nova charge go without a burst and drops buffered presses.
{
  const g = make(); g.novaLevel = 1;
  run(g, Math.ceil(novaCharge(1) * 60) + 5, { nova: true });
  let burst = false; g.onNova = (e) => { if (e === 'burst') burst = true; };
  (g as unknown as { held: { dash: boolean } }).held.dash = true;
  g.interrupt();
  run(g, 10); // Resume: the gate feeds nova: false (a release)
  assert.ok(!burst && !(g as unknown as { held: { dash: boolean } }).held.dash, 'no burst and no buffered dash after a menu');
  console.log('check-review-game: a menu cancels a held Nova and buffered presses');
}

// Review 3, A7: a lethal enemy hit ends the tick: onTick does not run at the respawn point that tick.
{
  const g = make(); let ticks = 0; g.onTick = () => ticks++;
  g.combat.hp = 1; g.combat.invuln = 0; g.shield = 0;
  const real = g.enemies; let hit = false;
  (g as unknown as { enemies: unknown }).enemies = { step: (_dt: number, _x: number, _y: number, _a: boolean, hurt: (n: number, x: number) => void) => { if (!hit) { hit = true; hurt(99, g.x - 1); } }, strike: () => {} };
  const r0 = g.respawns; g.step({ move: 0, jump: false, attack: false } as never);
  assert.ok(g.respawns > r0 && ticks === 0, `the dying tick ends without onTick: respawns ${g.respawns - r0}, ticks ${ticks}`);
  (g as unknown as { enemies: unknown }).enemies = real;
  console.log('check-review-game: a lethal hit ends the tick');
}

// Review 3, A8: a release and re-press between two samples (the level never reads false) is a second press.
{
  const g = make(); run(g, 30);
  let jumps = 0; const vy0 = () => g.move.vy;
  run(g, 1, { jump: true }); if (vy0() > 5) jumps++;
  run(g, 50, { jump: true }); // held: lands again, still held
  run(g, 1, { jump: true, again: { jump: true } }); if (g.move.vy > 5) jumps++;
  assert.equal(jumps, 2, 'the re-press between ticks jumps again');
  // A9: a jump buffered in the air does not survive a menu.
  run(g, 50); run(g, 1, { jump: true }); run(g, 20); run(g, 1, { jump: true }); g.interrupt();
  assert.equal(g.move.buffer, 0, 'a menu clears the controller jump buffer');
  console.log('check-review-game: a re-press between ticks counts; a menu clears the jump buffer');
}

// Review 3, A20: with motes in hand by a shrine never opened, an open exit still shows its clue, not Kindle.
{
  const { firstActive } = await import('../src/ui/prompts.ts');
  const seen = new Set(['move', 'jump', 'attack', 'shortHop', 'wallSlide', 'wallJump', 'ledge', 'mote', 'dash']);
  const c = { x: 1260, vx: 0, grounded: true, y: 0, device: 'keyboard', seen, exitOpen: true, ledgeTop: 0, nearShrine: true, nearMote: true, affordable: true, dashUnlocked: true } as never;
  const p = firstActive(c);
  assert.equal(p?.id, 'exit', `the exit clue, not ${p?.id}`);
  console.log('check-review-game: the exit clue outranks Kindle after a boss');
}
