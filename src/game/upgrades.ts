// Shrine upgrades applied to the real gameplay values. Base values are captured once; every apply starts from them,
// so buying is idempotent and the check can reapply freely. Also the plain sentences that describe them, read from the
// same constants. Erasable TypeScript only.
import { COMBAT, ARC, DILATION, NOVA, WELL, LIGHT } from './combat.ts';
import { Progression, UPGRADES } from './progression.ts';
import type { GameAction } from './input.ts';

export const BASE = { attackDamage: COMBAT.attackDamage, dashDamage: COMBAT.dashDamage, maxHealth: COMBAT.maxHealth, attackCooldown: COMBAT.attackCooldown, dashCooldown: COMBAT.dashCooldown, attackTime: COMBAT.attackTime, dashTime: COMBAT.dashTime, dashChain: COMBAT.dashChain };

/** Light radius multiplier for the player light: +20 % per level. */
export const RADIUS_PER_LEVEL = 0.2;
/** Strike and dash cooldowns shrink by this fraction per level. */
export const COOLDOWN_PER_LEVEL = 0.15;
/** Flare Dash: the longer dash's time factor, and the chain's dash count. */
export const DASH_LONG = 1.4;
export const DASH_CHAIN = 3;

/** Writes every upgrade's effect into COMBAT and returns the light radius multiplier. */
export function applyUpgrades(p: Progression, overcharge = false): number {
  const lv = (id: string) => p.level(id);
  COMBAT.attackDamage = BASE.attackDamage + lv('damage');
  COMBAT.dashDamage = BASE.dashDamage + lv('damage');
  COMBAT.maxHealth = BASE.maxHealth + lv('energy');
  COMBAT.attackCooldown = BASE.attackCooldown * (1 - COOLDOWN_PER_LEVEL * lv('cooldown'));
  COMBAT.dashCooldown = BASE.dashCooldown * (1 - COOLDOWN_PER_LEVEL * lv('cooldown'));
  // The swing itself quickens with its cooldown (else its 0.3 s would gate every rank past the first to one cadence).
  COMBAT.attackTime = Math.min(BASE.attackTime, COMBAT.attackCooldown);
  COMBAT.dashTime = BASE.dashTime * (lv('dashLong') ? DASH_LONG : 1);
  COMBAT.dashChain = lv('dashChain') ? DASH_CHAIN : BASE.dashChain;
  if (overcharge) { COMBAT.attackDamage *= 2; COMBAT.dashDamage *= 2; }
  return (1 + RADIUS_PER_LEVEL * lv('radius')) * (overcharge ? 2 : 1);
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

/** One plain sentence: what upgrade `id` does once it is at level `L`. */
export function effectText(id: string, L: number): string {
  switch (id) {
    case 'damage': return `Strikes deal ${BASE.attackDamage + L} damage, dashes ${BASE.dashDamage + L}.`;
    case 'radius': return `Your light reaches ${pct(1 + RADIUS_PER_LEVEL * L)} of its radius.`;
    case 'energy': return `Health rises to ${BASE.maxHealth + L} pips.`;
    case 'cooldown': return `Strikes and dashes recover ${pct(COOLDOWN_PER_LEVEL * L)} faster: a strike every ${(BASE.attackCooldown * (1 - COOLDOWN_PER_LEVEL * L)).toFixed(2)} s.`;
    case 'dashLong': return `Flare Dash lasts ${(BASE.dashTime * DASH_LONG).toFixed(2)} s, not ${BASE.dashTime} s.`;
    case 'dashChain': return `Flare Dash chains ${DASH_CHAIN} times, and turns in the air.`;
    case 'arcChain': return `Arc leaps through ${ARC.hops[1]} foes, not ${ARC.hops[0]}.`;
    case 'arcFork': return 'Arc forks: each foe it strikes throws two more bolts.';
    case 'wellRadius': return `Gravity Well pulls from ${WELL.radius[1]} m, not ${WELL.radius[0]} m.`;
    case 'wellShield': return `Gravity Well shields you from debris for ${WELL.shieldTime} s.`;
    case 'dilateLong': return `Time Dilation lasts ${DILATION.time[1]} s, not ${DILATION.time[0]} s.`;
    case 'dilateEcho': return `Strikes during a dilation leave afterimages that hit for ${DILATION.echoDamage} each.`;
    case 'novaFast': return `Nova charges in ${NOVA.charge[1]} s, not ${NOVA.charge[0]} s.`;
    case 'novaBurn': return `Nova leaves a burning field for ${NOVA.burnTime} s, ${NOVA.burnDamage} damage every ${NOVA.burnTick} s.`;
  }
  return '';
}

/** A power's name, the sentence saying what it does, and the action that uses it. */
export interface PowerInfo { name: string; sentence: string; desc: string; light: number; action: GameAction }
export const POWER_INFO: Record<string, PowerInfo> = {
  dash: { name: 'Flare Dash', action: 'dash', light: 0, desc: 'Streak through anything, untouchable.', sentence: `Streak through anything, untouchable, for ${BASE.dashDamage} damage. Recharges in ${BASE.dashCooldown} s. Free: it takes no light.` },
  arc: { name: 'Arc', action: 'arc', light: LIGHT.cost.arc, desc: 'Lightning leaps from foe to foe.', sentence: `Lightning leaps from foe to foe, ${ARC.damage} damage a bolt. Recharges in ${ARC.cooldown} s. Costs ${LIGHT.cost.arc} light; motes and landed strikes refill it.` },
  well: { name: 'Gravity Well', action: 'well', light: LIGHT.cost.well, desc: 'Pulls foes in from ahead; then Arc them all.', sentence: `Pulls foes in from ${WELL.cast} m ahead, ${WELL.damage} damage. Recharges in ${WELL.cooldown} s. Costs ${LIGHT.cost.well} light.` },
  dilation: { name: 'Time Dilation', action: 'time', light: LIGHT.cost.dilation, desc: 'The storm slows; you do not.', sentence: `The storm slows to ${pct(DILATION.scale)} speed for ${DILATION.time[0]} s; you do not. Recharges in ${DILATION.cooldown} s. Costs ${LIGHT.cost.dilation} light.` },
  nova: { name: 'Nova', action: 'nova', light: LIGHT.cost.nova, desc: 'Hold to gather the core\x27s light; let go to burst.', sentence: `Hold to gather the core\x27s light, let go to burst for ${NOVA.damage} damage within ${NOVA.radius} m. Recharges in ${NOVA.cooldown} s. Costs ${LIGHT.cost.nova} light.` },
};

/** The card for a power just won: its name, what it does, its light cost (or that it is free), and the key that uses it.
 * No damage or recharge numbers: the Abilities page has those. */
export function powerCardLines(p: string, keys: string): { title: string; desc: string; cost: string; keys: string } | null {
  const info = POWER_INFO[p];
  if (!info) return null;
  return { title: info.name, desc: info.desc, cost: info.light > 0 ? `Costs ${info.light} light. Motes and landed strikes refill it.` : 'Free: it takes no light.', keys: `${keys}   use it` };
}

/** A shrine entry: the title (name, level, state) and the sentence beneath it. */
export interface ShrineRow { id: string; text: string; sub: string; buyable: boolean }
export function shrineRows(p: Progression): ShrineRow[] {
  return UPGRADES.map((u) => {
    const lvl = p.level(u.id), max = u.costs.length;
    const title = `${u.name}   ${lvl}/${max}`;
    const sub = effectText(u.id, lvl >= max ? max : lvl + 1); // the next level, or the last once owned
    if (lvl >= max) return { id: u.id, text: `${title}   owned`, sub: effectText(u.id, max), buyable: false };
    if (u.power && !p.powers.has(u.power)) return { id: u.id, text: `${title}   locked`, sub, buyable: false };
    if (u.requires && p.level(u.requires) < 1) return { id: u.id, text: `${title}   locked`, sub, buyable: false };
    const cost = u.costs[lvl];
    return { id: u.id, text: `${title}   ${cost} motes, ${p.canBuy(u.id) ? 'affordable' : 'too expensive'}`, sub, buyable: p.canBuy(u.id) };
  });
}

/** The Abilities page: every power held and every upgrade bought, with what it does now. */
export function abilityRows(p: Progression): { title: string; sub: string }[] {
  const out: { title: string; sub: string }[] = [];
  for (const [id, info] of Object.entries(POWER_INFO)) if (p.powers.has(id)) out.push({ title: info.name, sub: info.sentence });
  for (const u of UPGRADES) { const lvl = p.level(u.id); if (lvl > 0) out.push({ title: `${u.name}   ${lvl}/${u.costs.length}`, sub: effectText(u.id, lvl) }); }
  return out;
}
