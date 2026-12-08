// Boss fight check: a rule-based agent on the pure controller and the pure boss rules (the same hitboxes the game
// uses) must beat the Cinder Warden with run, jump and the basic attack only, never dashing, without dying. Mutant
// bosses that break the rule (an unjumpable sweep, no opening, a slam covering the arena) must land a hit on the agent, so the
// check fails if the fight stops being fair. Run via `npm run check`.
import assert from 'node:assert/strict';
import { BOSS, bossHits, hitBoss, newBoss, stepBoss, type BossState } from '../src/game/boss.ts';
import { newMoveState, stepController, TUNING, CHAR_FOOT } from '../src/game/controller.ts';
import { COMBAT, newCombatState, takeDamage, tickCombat, tryAttack, tryDash } from '../src/game/combat.ts';
import { bossAgent } from '../src/game/bossAgent.ts';
import { Progression } from '../src/game/progression.ts';
import { LevelData } from '../src/world/levelgen.ts';

const DT = 1 / 60;

/** Fights one boss; returns the outcome. The arena is a flat floor from x0 with the end wall at x1. */
function fight(seed: number, limit = 300): { won: boolean; died: boolean; time: number; hp: number; bossHp: number } {
  const arena = new LevelData(seed).arena;
  const b: BossState = newBoss(arena.x0 + 32, seed);
  const m = newMoveState(), c = newCombatState();
  let x = arena.x0 + 1, h = 0, facing = 1, knock = 0, strike = 0, struck = true, prevJump = false, prevAttack = false, swing = 0;
  for (let tick = 0; tick < limit / DT; tick++) {
    const { move, jump, attack } = bossAgent(b, x, facing, arena, tick);
    // Player: the pure controller on a flat floor, wall at the arena end; never dashes (it is still locked).
    assert.equal(tryDash(c, new Progression().powers.has('dash')), false, 'dash is locked during the fight');
    const ev = stepController(m, { move, jumpPressed: jump && !prevJump, jumpHeld: jump }, { grounded: h <= 1e-6 && m.vy <= 0, wall: x >= arena.x1 - 1.2 ? 1 : 0 }, DT, TUNING);
    void ev; prevJump = jump;
    if (Math.abs(m.vx) > 0.3) facing = Math.sign(m.vx); // as the figure turns (Player.tick)
    tickCombat(c, DT);
    const press = attack && !prevAttack; prevAttack = attack; // edge-triggered, as in Game.advance
    if (press && tryAttack(c)) { swing = ++strike; struck = false; }
    if (!struck && COMBAT.attackTime - c.attackT >= COMBAT.attackStrike) {
      struck = true;
      hitBoss(b, x + facing * 0.2, x + facing * COMBAT.attackRange, h + CHAR_FOOT + 0.2, COMBAT.attackDamage, swing);
    }
    knock *= Math.exp(-9 * DT);
    x = Math.min(arena.x1 - 1.2, Math.max(arena.x0 - 20, x + (m.vx + knock) * DT));
    h = Math.max(0, h + m.vy * DT);
    stepBoss(b, DT, x, true, arena);
    bossHits(b, x, h, (fromX) => { if (takeDamage(c, 1) > 0) { knock = (x >= fromX ? 1 : -1) * COMBAT.hurtKnock; m.vy = 4; } });
    if (c.hp <= 0) return { won: false, died: true, time: tick * DT, hp: 0, bossHp: b.hp };
    if (b.mode === 'dead') return { won: true, died: false, time: tick * DT, hp: c.hp, bossHp: 0 };
  }
  return { won: false, died: false, time: limit, hp: c.hp, bossHp: b.hp };
}

// The boss is beatable without the dash on several seeds, without dying.
for (const seed of [1, 7, 42, 1234]) {
  const r = fight(seed);
  console.log(`check-boss: seed ${seed}: ${r.won ? `won in ${r.time.toFixed(1)} s with ${r.hp}/${COMBAT.maxHealth} hp` : `lost (${r.died ? 'died' : 'timed out'}, boss hp ${r.bossHp})`}`);
  // Flawless: every attack is avoidable on foot (a hit taken means some attack needed something the agent lacks).
  assert.ok(r.won && r.hp === COMBAT.maxHealth, `seed ${seed}: the boss must be beatable with run, jump and attack, every attack dodged`);
}
assert.ok(!new Progression().powers.has('dash'), 'Flare Dash starts locked');

// Mutants that break the rule must beat the agent, or the check would not notice the rule broken.
const mutants: [string, Partial<typeof BOSS>][] = [
  ['sweep taller than the held jump apex', { sweepH: 3.0 }],
  ['no opening after a slam', { slamRecover: [0, 0, 0] }],
  ['slam covers the whole arena', { slamR: 80 }],
  ['shockwaves taller than the jump', { waveH: 3.0 }],
];
const saved = structuredClone(BOSS);
for (const [name, patch] of mutants) {
  Object.assign(BOSS, patch);
  const r = fight(1, 200);
  Object.assign(BOSS, structuredClone(saved));
  assert.ok(!(r.won && r.hp === COMBAT.maxHealth), `mutant "${name}" must not be beatable flawlessly`);
  console.log(`check-boss: mutant "${name}": caught (${r.won ? `won but hit, ${r.hp} hp` : r.died ? 'died' : 'timed out'})`);
}
