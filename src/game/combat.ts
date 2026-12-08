// Pure combat rules: health, invulnerability, cooldowns, dash state. No Rapier, no three.
// Units: seconds and hit points. Erasable TypeScript only, so scripts/check-combat.ts runs under Node's type stripping.

/** Flip to true when Milestone 4 unlocks Flare Dash (after the first boss). */
export const DASH_UNLOCKED = false;

export const COMBAT = {
  maxHealth: 5,
  invulnTime: 1.0,
  hurtKnock: 5.5,
  attackCooldown: 0.35,
  attackTime: 0.22,
  attackDamage: 1,
  dashCooldown: 0.6,
  dashTime: 0.28,
  dashSpeed: 14,
};

export interface CombatState {
  hp: number;
  invuln: number;   // seconds of invulnerability left
  attackCd: number; // seconds until the next attack
  attackT: number;  // seconds left in the current attack (0 = idle)
  dashCd: number;
  dashT: number;    // seconds left in the current dash (0 = not dashing)
}

export function newCombatState(): CombatState {
  return { hp: COMBAT.maxHealth, invuln: 0, attackCd: 0, attackT: 0, dashCd: 0, dashT: 0 };
}

export function resetCombat(s: CombatState): void {
  Object.assign(s, newCombatState());
}

/** Advances timers by dt seconds. Never negative. */
export function tickCombat(s: CombatState, dt: number): void {
  s.invuln = Math.max(0, s.invuln - dt);
  s.attackCd = Math.max(0, s.attackCd - dt);
  s.attackT = Math.max(0, s.attackT - dt);
  s.dashCd = Math.max(0, s.dashCd - dt);
  s.dashT = Math.max(0, s.dashT - dt);
}

/** Starts an attack if off cooldown and not already attacking. Returns true when it started. */
export function tryAttack(s: CombatState): boolean {
  if (s.attackCd > 0 || s.attackT > 0) return false;
  s.attackT = COMBAT.attackTime;
  s.attackCd = COMBAT.attackCooldown;
  return true;
}

/** Starts a dash if unlocked, off cooldown and not already dashing. Invulnerable while dashing. */
export function tryDash(s: CombatState, unlocked = DASH_UNLOCKED): boolean {
  if (!unlocked || s.dashCd > 0 || s.dashT > 0) return false;
  s.dashT = COMBAT.dashTime;
  s.dashCd = COMBAT.dashCooldown;
  s.invuln = Math.max(s.invuln, COMBAT.dashTime);
  return true;
}

/**
 * Applies damage. Ignored while invulnerable or dead. Returns the damage dealt (0 if ignored).
 * A hit grants the invulnerability window.
 */
export function takeDamage(s: CombatState, amount: number): number {
  if (s.invuln > 0 || s.hp <= 0 || amount <= 0) return 0;
  const dealt = Math.min(amount, s.hp);
  s.hp -= dealt;
  s.invuln = COMBAT.invulnTime;
  return dealt;
}
