// Assert-based check for combat rules. Run via `npm run check`.
import assert from 'node:assert/strict';
import { COMBAT, newCombatState, resetCombat, takeDamage, tickCombat, tryAttack, tryDash } from '../src/game/combat.ts';

// Damage and invulnerability window.
{
  const s = newCombatState();
  assert.equal(takeDamage(s, 2), 2);
  assert.equal(s.hp, COMBAT.maxHealth - 2);
  assert.equal(takeDamage(s, 2), 0, 'hit during invulnerability is ignored');
  tickCombat(s, COMBAT.invulnTime + 0.01);
  assert.equal(takeDamage(s, 1), 1, 'hit lands after invulnerability ends');
  tickCombat(s, COMBAT.invulnTime + 0.01);
  assert.equal(takeDamage(s, 99), COMBAT.maxHealth - 3, 'damage is capped at remaining hp');
  assert.equal(s.hp, 0);
  tickCombat(s, 5);
  assert.equal(takeDamage(s, 1), 0, 'dead player takes no damage');
}

// Attack cooldown and duration.
{
  const s = newCombatState();
  assert.equal(tryAttack(s), true);
  assert.equal(tryAttack(s), false, 'no re-attack while attacking');
  tickCombat(s, COMBAT.attackTime + 0.01);
  assert.equal(tryAttack(s), false, 'still on cooldown');
  tickCombat(s, COMBAT.attackCooldown);
  assert.equal(tryAttack(s), true, 'attack again after cooldown');
}

// Dash: locked by default, gives invulnerability, has cooldown.
{
  const s = newCombatState();
  assert.equal(tryDash(s, false), false, 'dash locked behind the flag');
  assert.equal(tryDash(s, true), true);
  assert.ok(s.invuln >= COMBAT.dashTime, 'invulnerable during dash');
  assert.equal(takeDamage(s, 1), 0, 'dash blocks damage');
  assert.equal(tryDash(s, true), false, 'no dash while dashing or on cooldown');
  tickCombat(s, COMBAT.dashTime + 0.01);
  assert.equal(s.dashT, 0, 'dash ends');
  assert.equal(tryDash(s, true), false, 'dash still on cooldown');
  tickCombat(s, COMBAT.dashCooldown);
  assert.equal(tryDash(s, true), true);
}

// Timers never go negative; reset restores full health.
{
  const s = newCombatState();
  tickCombat(s, 10);
  assert.equal(s.invuln, 0); assert.equal(s.attackCd, 0); assert.equal(s.dashCd, 0);
  takeDamage(s, 3);
  resetCombat(s);
  assert.equal(s.hp, COMBAT.maxHealth);
  assert.equal(s.invuln, 0);
}

console.log('combat: ok');
