// Shrine upgrades applied to the real gameplay values. Base values are captured once; every apply starts from them,
// so buying is idempotent and the check can reapply freely. Erasable TypeScript only.
import { COMBAT } from './combat.ts';
import { Progression, UPGRADES } from './progression.ts';

const BASE = { attackDamage: COMBAT.attackDamage, dashDamage: COMBAT.dashDamage, maxHealth: COMBAT.maxHealth, attackCooldown: COMBAT.attackCooldown, dashCooldown: COMBAT.dashCooldown, attackTime: COMBAT.attackTime, dashTime: COMBAT.dashTime, dashChain: COMBAT.dashChain };

/** Light radius multiplier for the player light: +20 % per level. */
export const RADIUS_PER_LEVEL = 0.2;

/** Writes every upgrade's effect into COMBAT and returns the light radius multiplier. */
export function applyUpgrades(p: Progression, overcharge = false): number {
  const lv = (id: string) => p.level(id);
  COMBAT.attackDamage = BASE.attackDamage + lv('damage');
  COMBAT.dashDamage = BASE.dashDamage + lv('damage');
  COMBAT.maxHealth = BASE.maxHealth + lv('energy');
  COMBAT.attackCooldown = BASE.attackCooldown * (1 - 0.15 * lv('cooldown'));
  COMBAT.dashCooldown = BASE.dashCooldown * (1 - 0.15 * lv('cooldown'));
  // The swing itself quickens with its cooldown (else its 0.3 s would gate every rank past the first to one cadence).
  COMBAT.attackTime = Math.min(BASE.attackTime, COMBAT.attackCooldown);
  COMBAT.dashTime = BASE.dashTime * (lv('dashLong') ? 1.4 : 1);
  COMBAT.dashChain = lv('dashChain') ? 3 : BASE.dashChain;
  if (overcharge) { COMBAT.attackDamage *= 2; COMBAT.dashDamage *= 2; }
  return (1 + RADIUS_PER_LEVEL * lv('radius')) * (overcharge ? 2 : 1);
}

/** Rows for the shrine menu: the state of each upgrade, from the progression alone. */
export interface ShrineRow { id: string; text: string; buyable: boolean }
export function shrineRows(p: Progression): ShrineRow[] {
  return UPGRADES.map((u) => {
    const lvl = p.level(u.id), max = u.costs.length;
    const name = `${u.name}   ${lvl}/${max}`;
    if (lvl >= max) return { id: u.id, text: `${name}   owned`, buyable: false };
    if (u.power && !p.powers.has(u.power)) return { id: u.id, text: `${name}   locked`, buyable: false };
    if (u.requires && p.level(u.requires) < 1) return { id: u.id, text: `${name}   locked`, buyable: false };
    return { id: u.id, text: `${name}   ${u.costs[lvl]} motes`, buyable: p.canBuy(u.id) };
  });
}
