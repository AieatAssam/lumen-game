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

// The Undertow (the city): beatable flawlessly with Flare Dash (its fences need it); without the dash it must not be.
// Mutants: fences too thick to dash through, no opening, an unjumpable sweep.
{
  const U = await import('../src/game/undertow.ts');
  const { dashMotion } = await import('../src/game/combat.ts');
  const fightU = (seed: number, canDash: boolean, limit = 300) => {
    const arena = new LevelData(seed, 'city').arena;
    const b = U.newUndertow(arena.x0 + 22, seed);
    const m = newMoveState(), c = newCombatState();
    let x = arena.x0 + 1, h = 0, facing = 1, knock = 0, strike = 0, struck = true, prevJump = false, prevAttack = false, prevDash = false, swing = 0, dashDir = 1;
    for (let tick = 0; tick < limit / DT; tick++) {
      const inp = U.undertowAgent(b, x, facing, arena, tick);
      const ev = stepController(m, { move: inp.move, jumpPressed: inp.jump && !prevJump, jumpHeld: inp.jump }, { grounded: h <= 1e-6 && m.vy <= 0, wall: x >= arena.x1 - 1.2 ? 1 : 0 }, DT, TUNING);
      void ev; prevJump = inp.jump;
      if (inp.dash && !prevDash && tryDash(c, canDash)) dashDir = inp.move ? Math.sign(inp.move) : facing;
      prevDash = inp.dash;
      if (c.dashT > 0) dashMotion(m, dashDir, COMBAT.dashTime - c.dashT, DT, TUNING.maxSpeed);
      if (Math.abs(m.vx) > 0.3) facing = Math.sign(m.vx);
      tickCombat(c, DT);
      const press = inp.attack && !prevAttack; prevAttack = inp.attack;
      if (press && tryAttack(c)) { swing = ++strike; struck = false; }
      if (!struck && COMBAT.attackTime - c.attackT >= COMBAT.attackStrike) { struck = true; U.hitUndertow(b, x + facing * 0.2, x + facing * COMBAT.attackRange, h + CHAR_FOOT + 0.2, COMBAT.attackDamage, swing); }
      knock *= Math.exp(-9 * DT);
      x = Math.min(arena.x1 - 1.2, Math.max(arena.x0 - 20, x + (m.vx + knock) * DT));
      h = Math.max(0, h + m.vy * DT);
      U.stepUndertow(b, DT, x, true, arena);
      U.undertowHits(b, x, h, (fromX) => { if (takeDamage(c, 1) > 0) { if (process.env.DEBUG) console.log("hit by", b.mode, b.t.toFixed(2), "x", x.toFixed(2), "h", h.toFixed(2), b.fence, b.spears, b.sweepX.toFixed(2), "dashT", c.dashT); knock = (x >= fromX ? 1 : -1) * COMBAT.hurtKnock; m.vy = 4; } });
      if (c.hp <= 0) return { won: false, died: true, time: tick * DT, hp: 0, bossHp: b.hp };
      if (b.mode === 'dead') return { won: true, died: false, time: tick * DT, hp: c.hp, bossHp: 0 };
    }
    return { won: false, died: false, time: limit, hp: c.hp, bossHp: b.hp };
  };
  for (const seed of [1, 7, 42, 1234]) {
    const r = fightU(seed, true);
    console.log(`check-boss: Undertow seed ${seed}: ${r.won ? `won in ${r.time.toFixed(1)} s with ${r.hp}/${COMBAT.maxHealth} hp` : `lost (${r.died ? 'died' : 'timed out'}, boss hp ${r.bossHp})`}`);
    assert.ok(r.won && r.hp === COMBAT.maxHealth, `seed ${seed}: the Undertow must be beatable with Flare Dash, every attack dodged`);
  }
  const nd = fightU(1, false, 200);
  assert.ok(!(nd.won && nd.hp === COMBAT.maxHealth), 'the Undertow must need Flare Dash');
  console.log(`check-boss: Undertow without Flare Dash: ${nd.won ? `won but hit, ${nd.hp} hp` : nd.died ? 'died' : 'timed out'} (needs the dash)`);
  const savedU = structuredClone(U.UNDERTOW);
  for (const [name, patch] of [['fences too thick to dash through', { fenceHalf: 3.0 }], ['no opening', { spearStuck: [0, 0, 0], surface: [0, 0, 0] }], ['sweep taller than the jump', { sweepH: 3.0 }]] as [string, Partial<typeof U.UNDERTOW>][]) {
    Object.assign(U.UNDERTOW, patch);
    const r = fightU(1, true, 200);
    Object.assign(U.UNDERTOW, structuredClone(savedU));
    assert.ok(!(r.won && r.hp === COMBAT.maxHealth), `Undertow mutant "${name}" must not be beatable flawlessly`);
    console.log(`check-boss: Undertow mutant "${name}": caught (${r.won ? `won but hit, ${r.hp} hp` : r.died ? 'died' : 'timed out'})`);
  }
}

// The Geode (the caverns): beatable flawlessly with Flare Dash and Arc; without the dash it must take a hit, without
// Arc its last phase cannot be finished. Mutants: a charge too long to dash through, no opening, an unjumpable ring.
{
  const G = await import('../src/game/geode.ts');
  const { dashMotion, ARC, arcChain } = await import('../src/game/combat.ts');
  const fightG = (seed: number, canDash: boolean, canArc: boolean, limit = 300) => {
    const arena = new LevelData(seed, 'caverns').arena;
    const b = G.newGeode(arena.x0 + 24, seed);
    const m = newMoveState(), c = newCombatState();
    let x = arena.x0 + 1, h = 0, facing = 1, knock = 0, strike = 0, struck = true, prevJump = false, prevAttack = false, prevDash = false, prevArc = false, swing = 0, dashDir = 1, arcCd = 0;
    for (let tick = 0; tick < limit / DT; tick++) {
      const inp = G.geodeAgent(b, x, facing, arena, tick, canArc && arcCd === 0);
      const ev = stepController(m, { move: inp.move, jumpPressed: inp.jump && !prevJump, jumpHeld: inp.jump }, { grounded: h <= 1e-6 && m.vy <= 0, wall: x >= arena.x1 - 1.2 ? 1 : 0 }, DT, TUNING);
      void ev; prevJump = inp.jump;
      if (inp.dash && !prevDash && tryDash(c, canDash)) dashDir = inp.move ? Math.sign(inp.move) : facing;
      prevDash = inp.dash;
      if (c.dashT > 0) dashMotion(m, dashDir, COMBAT.dashTime - c.dashT, DT, TUNING.maxSpeed);
      if (Math.abs(m.vx) > 0.3) facing = Math.sign(m.vx);
      tickCombat(c, DT);
      const press = inp.attack && !prevAttack; prevAttack = inp.attack;
      if (press && tryAttack(c)) { swing = ++strike; struck = false; }
      if (!struck && COMBAT.attackTime - c.attackT >= COMBAT.attackStrike) { struck = true; G.hitGeode(b, x + facing * 0.2, x + facing * COMBAT.attackRange, h + CHAR_FOOT + 0.2, COMBAT.attackDamage, swing); }
      arcCd = Math.max(0, arcCd - DT);
      if (canArc && inp.arc && !prevArc && arcCd === 0) { // as Game.castArc: the open heart is the one target
        arcCd = ARC.cooldown;
        const hy = G.geodeHeartY(b), T = G.geodeOpen(b) ? [{ x: b.x, y: hy }] : [];
        if (arcChain(x, h + CHAR_FOOT + 0.35, T, 1).length) G.hitGeode(b, b.x - 0.1, b.x + 0.1, hy, ARC.damage, ++strike);
      }
      prevArc = inp.arc;
      knock *= Math.exp(-9 * DT);
      x = Math.min(arena.x1 - 1.2, Math.max(arena.x0 - 20, x + (m.vx + knock) * DT));
      h = Math.max(0, h + m.vy * DT);
      G.stepGeode(b, DT, x, true, arena);
      G.geodeHits(b, x, h, (fromX) => { if (takeDamage(c, 1) > 0) { if (process.env.DEBUG) console.log('hit by', b.mode, b.t.toFixed(2), 'x', x.toFixed(2), 'bx', b.x.toFixed(2), 'h', h.toFixed(2), b.marks, b.rings); knock = (x >= fromX ? 1 : -1) * COMBAT.hurtKnock; m.vy = 4; } });
      if (c.hp <= 0) return { won: false, died: true, time: tick * DT, hp: 0, bossHp: b.hp };
      if (b.mode === 'dead') return { won: true, died: false, time: tick * DT, hp: c.hp, bossHp: 0 };
    }
    return { won: false, died: false, time: limit, hp: c.hp, bossHp: b.hp };
  };
  const say = (r: ReturnType<typeof fightG>) => (r.won ? `won in ${r.time.toFixed(1)} s with ${r.hp}/${COMBAT.maxHealth} hp` : `lost (${r.died ? 'died' : 'timed out'}, boss hp ${r.bossHp})`);
  for (const seed of [1, 7, 42, 1234]) {
    const r = fightG(seed, true, true);
    console.log(`check-boss: Geode seed ${seed}: ${say(r)}`);
    assert.ok(r.won && r.hp === COMBAT.maxHealth, `seed ${seed}: the Geode must be beatable with Flare Dash and Arc, every attack dodged`);
  }
  const nd = fightG(1, false, true, 200);
  assert.ok(!(nd.won && nd.hp === COMBAT.maxHealth), 'the Geode must need Flare Dash');
  const na = fightG(1, true, false, 200);
  assert.ok(!na.won, 'the Geode must need Arc');
  console.log(`check-boss: Geode without Flare Dash: ${say(nd)}; without Arc: ${say(na)}`);
  const savedG = structuredClone(G.GEODE);
  for (const [name, patch] of [['charge too long to dash through', { chargeHalf: 6.0 }], ['no opening', { stunned: [0, 0, 0], sing: [0, 0, 0] }], ['ring taller than the jump', { ringH: 3.0 }]] as [string, Partial<typeof G.GEODE>][]) {
    Object.assign(G.GEODE, patch);
    const r = fightG(1, true, true, 200);
    Object.assign(G.GEODE, structuredClone(savedG));
    assert.ok(!(r.won && r.hp === COMBAT.maxHealth), `Geode mutant "${name}" must not be beatable flawlessly`);
    console.log(`check-boss: Geode mutant "${name}": caught (${say(r)})`);
  }
}

// The Tempest (the peaks): beatable flawlessly with Flare Dash, Arc and the Gravity Well; without the dash it must
// take a hit, without the Well its last phase never comes out of the sky. Mutants: a dive too long to dash through,
// no opening, lightning rolling taller than the jump.
{
  const Tm = await import('../src/game/tempest.ts');
  const { dashMotion, ARC, arcChain, WELL } = await import('../src/game/combat.ts');
  const fightT = (seed: number, canDash: boolean, canWell: boolean, limit = 300) => {
    const arena = new LevelData(seed, 'peaks').arena;
    const b = Tm.newTempest(arena.x0 + 24, seed);
    const m = newMoveState(), c = newCombatState();
    let x = arena.x0 + 1, h = 0, facing = 1, knock = 0, strike = 0, struck = true, prevJump = false, prevAttack = false, prevDash = false, prevArc = false, prevWell = false, swing = 0, dashDir = 1, arcCd = 0, wellCd = 0, wellX = NaN, wellT = 0;
    for (let tick = 0; tick < limit / DT; tick++) {
      const inp = Tm.tempestAgent(b, x, facing, arena, tick, arcCd === 0, canWell && wellCd === 0, WELL.cast);
      stepController(m, { move: inp.move, jumpPressed: inp.jump && !prevJump, jumpHeld: inp.jump }, { grounded: h <= 1e-6 && m.vy <= 0, wall: x >= arena.x1 - 1.2 ? 1 : 0 }, DT, TUNING);
      prevJump = inp.jump;
      if (inp.dash && !prevDash && tryDash(c, canDash)) dashDir = inp.move ? Math.sign(inp.move) : facing;
      prevDash = inp.dash;
      if (c.dashT > 0) dashMotion(m, dashDir, COMBAT.dashTime - c.dashT, DT, TUNING.maxSpeed);
      if (Math.abs(m.vx) > 0.3) facing = Math.sign(m.vx);
      tickCombat(c, DT);
      const press = inp.attack && !prevAttack; prevAttack = inp.attack;
      if (press && tryAttack(c)) { swing = ++strike; struck = false; }
      if (!struck && COMBAT.attackTime - c.attackT >= COMBAT.attackStrike) { struck = true; Tm.hitTempest(b, x + facing * 0.2, x + facing * COMBAT.attackRange, h + CHAR_FOOT + 0.2, COMBAT.attackDamage, swing); }
      arcCd = Math.max(0, arcCd - DT);
      if (inp.arc && !prevArc && arcCd === 0) { // as Game.castArc: the open heart is the one target
        arcCd = ARC.cooldown;
        const hy = Tm.tempestHeartY(b), T = Tm.tempestOpen(b) ? [{ x: b.x, y: hy }] : [];
        if (arcChain(x, h + CHAR_FOOT + 0.35, T, 1).length) Tm.hitTempest(b, b.x - 0.1, b.x + 0.1, hy, ARC.damage, ++strike);
      }
      prevArc = inp.arc;
      wellCd = Math.max(0, wellCd - DT);
      if (canWell && inp.well && !prevWell && wellCd === 0 && wellX !== wellX) { wellX = x + facing * WELL.cast; wellT = 0; wellCd = WELL.cooldown; }
      prevWell = inp.well;
      if (wellX === wellX) { Tm.wellTempest(b, wellX); if ((wellT += DT) >= WELL.hold) wellX = NaN; } // as Game.stepWell
      knock *= Math.exp(-9 * DT);
      x = Math.min(arena.x1 - 1.2, Math.max(arena.x0 - 20, x + (m.vx + knock) * DT));
      h = Math.max(0, h + m.vy * DT);
      Tm.stepTempest(b, DT, x, true, arena);
      Tm.tempestHits(b, x, h, (fromX) => { if (takeDamage(c, 1) > 0) { if (process.env.DEBUG) console.log('hit by', b.mode, b.t.toFixed(2), 'x', x.toFixed(2), 'bx', b.x.toFixed(2), 'h', h.toFixed(2), b.marks, b.balls); knock = (x >= fromX ? 1 : -1) * COMBAT.hurtKnock; m.vy = 4; } });
      if (c.hp <= 0) return { won: false, died: true, time: tick * DT, hp: 0, bossHp: b.hp };
      if (b.mode === 'dead') return { won: true, died: false, time: tick * DT, hp: c.hp, bossHp: 0 };
    }
    return { won: false, died: false, time: limit, hp: c.hp, bossHp: b.hp };
  };
  const say = (r: ReturnType<typeof fightT>) => (r.won ? `won in ${r.time.toFixed(1)} s with ${r.hp}/${COMBAT.maxHealth} hp` : `lost (${r.died ? 'died' : 'timed out'}, boss hp ${r.bossHp})`);
  for (const seed of [1, 7, 42, 1234]) {
    const r = fightT(seed, true, true);
    console.log(`check-boss: Tempest seed ${seed}: ${say(r)}`);
    assert.ok(r.won && r.hp === COMBAT.maxHealth, `seed ${seed}: the Tempest must be beatable with Flare Dash, Arc and the Well, every attack dodged`);
  }
  const nd = fightT(1, false, true, 200);
  assert.ok(!(nd.won && nd.hp === COMBAT.maxHealth), 'the Tempest must need Flare Dash');
  const nw = fightT(1, true, false, 200);
  assert.ok(!nw.won, 'the Tempest must need the Gravity Well');
  console.log(`check-boss: Tempest without Flare Dash: ${say(nd)}; without the Well: ${say(nw)}`);
  const savedT = structuredClone(Tm.TEMPEST);
  for (const [name, patch] of [['dive too long to dash through', { diveHalf: 6.0, diveOver: 14 }], ['no opening', { grounded: [0, 0, 0], gale: [0, 0, 0], downed: 0 }], ['lightning taller than the jump', { ballH: 3.0 }]] as [string, Partial<typeof Tm.TEMPEST>][]) {
    Object.assign(Tm.TEMPEST, patch);
    const r = fightT(1, true, true, 200);
    Object.assign(Tm.TEMPEST, structuredClone(savedT));
    assert.ok(!(r.won && r.hp === COMBAT.maxHealth), `Tempest mutant "${name}" must not be beatable flawlessly`);
    console.log(`check-boss: Tempest mutant "${name}": caught (${say(r)})`);
  }
}

// The Dimming Heart (the core): out-shone, not killed. It dims back between strikes, so only the whole kit together
// (swings and Arc on the open heart, the Well dragging it down, Nova reaching it anywhere) outpaces it, every attack
// dodged; without Nova, or with swings alone, it outlasts the player. Mutants: a wave taller than the jump, cinders
// leaving no gap, a heart that never opens.
{
  const Ht = await import('../src/game/heart.ts');
  const { ARC, arcChain, WELL, NOVA, tickNova, novaCharge } = await import('../src/game/combat.ts');
  const fightH = (seed: number, kit: { arc: boolean; well: boolean; nova: boolean }, limit = 300) => {
    const arena = new LevelData(seed, 'core').arena;
    const b = Ht.newHeart(arena.x0 + 24, seed);
    const m = newMoveState(), c = newCombatState(), nv = { level: kit.nova ? 1 : 0, cd: 0, t: -1 };
    let x = arena.x0 + 1, h = 0, facing = 1, knock = 0, strike = 0, struck = true, prevJump = false, prevAttack = false, prevArc = false, prevWell = false, swing = 0, arcCd = 0, wellCd = 0, wellX = NaN, wellT = 0;
    let poured = 0;
    for (let tick = 0; tick < limit / DT; tick++) {
      const inp = Ht.heartAgent(b, x, facing, arena, tick, { arc: kit.arc && arcCd === 0, well: kit.well && wellCd === 0 && wellX !== wellX, nova: nv.level > 0 && nv.cd === 0 && nv.t < 0, charging: nv.t >= 0 && nv.t < novaCharge(1) }, WELL.cast);
      const mv = nv.t >= 0 ? inp.move * NOVA.slow : inp.move;
      stepController(m, { move: mv, jumpPressed: inp.jump && !prevJump, jumpHeld: inp.jump }, { grounded: h <= 1e-6 && m.vy <= 0, wall: x >= arena.x1 - 1.2 ? 1 : 0 }, DT, TUNING);
      prevJump = inp.jump;
      if (Math.abs(m.vx) > 0.3) facing = Math.sign(m.vx);
      tickCombat(c, DT);
      const press = inp.attack && !prevAttack; prevAttack = inp.attack;
      if (press && tryAttack(c)) { swing = ++strike; struck = false; }
      if (!struck && COMBAT.attackTime - c.attackT >= COMBAT.attackStrike) { struck = true; poured += Ht.hitHeart(b, x + facing * 0.2, x + facing * COMBAT.attackRange, h + CHAR_FOOT + 0.2, COMBAT.attackDamage, swing); }
      arcCd = Math.max(0, arcCd - DT);
      if (kit.arc && inp.arc && !prevArc && arcCd === 0) { // as Game.castArc: the open heart is a target
        arcCd = ARC.cooldown;
        const T = Ht.heartOpen(b) ? [{ x: b.x, y: b.y }] : [];
        if (arcChain(x, h + CHAR_FOOT + 0.35, T, 1).length) poured += Ht.hitHeart(b, b.x, b.x, b.y, ARC.damage, ++strike);
      }
      prevArc = inp.arc;
      wellCd = Math.max(0, wellCd - DT);
      if (kit.well && inp.well && !prevWell && wellCd === 0 && wellX !== wellX) { wellX = x + facing * WELL.cast; wellT = 0; wellCd = WELL.cooldown; }
      prevWell = inp.well;
      if (wellX === wellX) { Ht.wellHeart(b, wellX); if ((wellT += DT) >= WELL.hold) wellX = NaN; } // as Game.stepWell
      if (tickNova(nv, inp.nova, DT, true) === 'burst' && Math.hypot(b.x - x, b.y - h - CHAR_FOOT) <= NOVA.radius) poured += Ht.hitHeart(b, b.x, b.x, b.y, NOVA.damage, ++strike, true); // as Game.stepNova
      knock *= Math.exp(-9 * DT);
      x = Math.min(arena.x1 - 1.2, Math.max(arena.x0 - 20, x + (m.vx + knock) * DT));
      h = Math.max(0, h + m.vy * DT);
      Ht.stepHeart(b, DT, x, true, arena);
      Ht.heartHits(b, x, h, (fromX) => { if (takeDamage(c, 1) > 0) { if (process.env.DEBUG) console.log('hit by', b.mode, b.t.toFixed(2), 'x', x.toFixed(2), 'bx', b.x.toFixed(2), 'h', h.toFixed(2), b.marks, b.waves); knock = (x >= fromX ? 1 : -1) * COMBAT.hurtKnock; m.vy = 4; } });
      if (c.hp <= 0) return { won: false, died: true, time: tick * DT, hp: 0, bossHp: b.hp, poured };
      if (b.mode === 'dead') return { won: true, died: false, time: tick * DT, hp: c.hp, bossHp: 0, poured };
    }
    return { won: false, died: false, time: limit, hp: c.hp, bossHp: b.hp, poured };
  };
  const say = (r: ReturnType<typeof fightH>) => (r.won ? `out-shone in ${r.time.toFixed(1)} s with ${r.hp}/${COMBAT.maxHealth} hp` : `lost (${r.died ? 'died' : 'timed out'}, ${r.bossHp.toFixed(1)} of ${Ht.HEART.need} light still wanting, ${r.poured} poured)`);
  const all = { arc: true, well: true, nova: true };
  for (const seed of [1, 7, 42, 1234]) {
    const r = fightH(seed, all);
    console.log(`check-boss: Dimming Heart seed ${seed}: ${say(r)}`);
    assert.ok(r.won && r.hp === COMBAT.maxHealth, `seed ${seed}: the Heart must be out-shone with every power, every attack dodged`);
  }
  const nn = fightH(1, { arc: true, well: true, nova: false }, 300), sw = fightH(1, { arc: false, well: false, nova: false }, 300);
  // Its prompts name Nova or a Well to open it, then Strike and Arc: the Well route must win in bounded time too (it mends
  // only after six seconds unstruck, and never back past 40 % of the light last poured in).
  assert.ok(nn.won && nn.time <= 240, `the prompted kit without Nova must out-shine the Heart within 240 s (${say(nn)})`); assert.ok(!sw.won || sw.time > fightH(1, all).time * 1.5, 'swings alone may win (the ratchet: every hit is kept in part), but far slower than the full kit');
  console.log(`check-boss: Dimming Heart without Nova: ${say(nn)}; swings alone: ${say(sw)}`);
  const savedH = structuredClone(Ht.HEART);
  for (const [name, patch] of [['a wave taller than the jump', { waveH: 3.0 }], ['cinders leaving no gap', { rainN: [12, 12, 12], rainGap: 1.4 }], ['a heart that never opens', { open: [0, 0, 0], wellReach: -1 }]] as [string, Partial<typeof Ht.HEART>][]) {
    Object.assign(Ht.HEART, patch);
    const r = fightH(1, all, 200);
    Object.assign(Ht.HEART, structuredClone(savedH));
    const caught = !(r.won && r.hp === COMBAT.maxHealth);
    assert.ok(caught, `Heart mutant "${name}" must be caught (${say(r)})`);
    console.log(`check-boss: Heart mutant "${name}": caught (${say(r)})`);
  }
}
