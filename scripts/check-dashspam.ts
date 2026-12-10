// Review 16: no upgrade combination crosses a lift section by dashing alone. With every dash upgrade (Longer Dash,
// Chain of 3, Quick Recovery III), from the lip, jump and press dash every tick toward the far side; air physics only
// (no ceilings: generous). Over every lift section that no single jump-dash crosses, the spam must not cross either.
import assert from 'node:assert/strict';
import { LevelData } from '../src/world/levelgen.ts';
import { route } from '../src/world/route.ts';
import { newMoveState, stepController, TUNING, CHAR_FOOT } from '../src/game/controller.ts';
import { COMBAT, dashMotion, newCombatState, tickCombat, tryDash } from '../src/game/combat.ts';
import { applyUpgrades } from '../src/game/upgrades.ts';
import { Progression } from '../src/game/progression.ts';

const p = new Progression(); p.powers.add('dash'); for (const id of ['dashLong', 'dashChain']) p.upgrades[id] = 1; p.upgrades.cooldown = 3;
applyUpgrades(p);
assert.ok(COMBAT.dashChain === 3 && COMBAT.dashTime > 0.39, 'max dash upgrades applied');
const DT = 1 / 60;
let n = 0, maxAir = 0;
for (const biome of ['forest', 'city', 'caverns', 'peaks', 'core'] as const) for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]) {
  const lv = new LevelData(seed, biome);
  for (const k of route(lv)) if (k.tech === 'lift') {
    const x0 = k.x0 - 0.3, lip = lv.height(x0);
    // reach: farthest x before the body falls 1.5 m below the lip. spam: dash pressed every tick; else one dash at tick d.
    const reach = (spam: boolean, d: number) => {
      const m = newMoveState(), c = newCombatState(); let x = x0, y = lip + CHAR_FOOT, dashAge = -1, far = x0;
      for (let t = 0; t < 600; t++) {
        tickCombat(c, DT);
        if (((spam && t >= d) || t === d) && tryDash(c, true, t === 0)) { dashAge = 0; maxAir = Math.max(maxAir, c.airDashes); }
        if (c.dashT > 0) { dashMotion(m, 1, dashAge, DT, TUNING.maxSpeed, c.dashFall ? TUNING.gravity * TUNING.fallMul : 0, c.dashLen); dashAge += DT; }
        else stepController(m, { move: 1, jumpPressed: t === 0, jumpHeld: t < 30 }, { grounded: t === 0, wall: 0 }, DT);
        x += m.vx * DT; y += m.vy * DT; far = Math.max(far, x);
        if (y - CHAR_FOOT < lip - 1.5) break;
      }
      return far;
    };
    let best = 0; for (let d = 0; d < 60; d++) best = Math.max(best, reach(false, d));
    if (best >= k.x1) continue; // one jump-dash crosses it: not a lift-only section
    n++;
    let far = 0; for (const d of [0, 6, 12, 18, 24]) far = Math.max(far, reach(true, d)); // spam from the lip, or from a jump
    assert.ok(far < k.x1, `${biome} ${seed}: dash spam crossed the lift section ${k.x0.toFixed(1)}-${k.x1.toFixed(1)} (reached ${far.toFixed(1)}; one jump-dash ${best.toFixed(1)})`);
  }
}
assert.ok(maxAir === 3, `the spam chained three dashes in one airtime (${maxAir})`);
assert.ok(n >= 10, `lift sections found: ${n}`);
console.log(`check-dashspam: max-upgrade dash spam crosses none of ${n} lift sections`);
