// Reviews 10 and 11: lessons come from the level's route (src/world/route.ts, the verifier's own search), each crossing
// tagged with the simplest technique that makes it. Walking the route in every biome and many seeds: before every
// crossing whose technique the run has not yet used, the prompt names that technique; no prompt names a technique on
// a crossing that needs another one. And the review's instances, positive and negative.
import assert from 'node:assert/strict';
import { LevelData, START_X } from '../src/world/levelgen.ts';
import { route, aheadTech, nearTech, PAST, type Tech } from '../src/world/route.ts';
import { TUNING } from '../src/game/controller.ts';
import { CROSS, firstActive, NEAR_CROSS, type PromptCtx } from '../src/ui/promptRules.ts';

// Review 12: the check runs the HUD's own pick (promptRules.firstActive), not aheadTech alone, with the run's real
// state: each seed is played as a campaign, forest to core, and a technique counts as learned only once a crossing
// was made with it (nothing is assumed per biome). Power-ups are picked up where the level places them and announced
// for 7 s of walking (deferred while a crossing's lesson outranks them, as in main.ts).
const BIOMES = ['forest', 'city', 'caverns', 'peaks', 'core'] as const;
const BASIC = ['move', 'jump', 'shortHop', 'wallSlide', 'wallJump', 'ledge', 'attack', 'dash', 'mote', 'shrine', 'upgrade', 'relight'];
const dt = 0.5 / TUNING.maxSpeed;
export function walk(seed: number, biome: typeof BIOMES[number], learned: Set<Tech>, on?: (x: number, line: string | undefined) => void): number {
  const lv = new LevelData(seed, biome), cs = route(lv), ups = lv.powerUps();
  assert.ok(cs.length > 0 || biome === 'peaks', `${biome} ${seed}: no route`);
  const seen = new Set<string>(BASIC); let boon: string | null = null, boonT = 0, taught = 0;
  for (let x = START_X; x < lv.arena.x1 - 4; x += 0.5) {
    const up = ups.find((u) => u.x > x - 0.5 && u.x <= x); if (up && !seen.has(`up-${up.kind}`)) { boon = up.kind; boonT = 0; }
    const knows = (t: Tech) => learned.has(t), dashUnlocked = biome !== 'forest';
    const ahead = aheadTech(cs, x, knows), aheadNear = nearTech(cs, x, knows, NEAR_CROSS);
    const c: PromptCtx = { x, vx: TUNING.maxSpeed, grounded: true, y: 0, device: 'keyboard', seen, ledgeTop: 0, nearMote: false, nearShrine: false, affordable: false, dashUnlocked, boon: boonT < 7 ? boon : null, ahead, aheadNear, threat: Infinity };
    const line = firstActive(c)?.text('keyboard', c); on?.(x, line);
    if (boon && !(aheadNear && (aheadNear !== 'jumpdash' || dashUnlocked)) && (boonT += dt) >= 7) { seen.add(`up-${boon}`); boon = null; }
    // Before every unlearned crossing (from 6 m out to its start), the line on screen is its own technique's lesson.
    const next = cs.find((k) => k.x1 > x + PAST && k.tech !== 'walk' && !knows(k.tech));
    if (next && next.x0 - x <= 6 && next.x0 >= x && (next.tech !== 'jumpdash' || dashUnlocked)) assert.equal(line, CROSS[next.tech]('keyboard'), `${biome} ${seed}: ${next.tech} at ${next.x0.toFixed(2)}-${next.x1.toFixed(2)} untaught at x ${x} (on screen: ${line})`);
    // A crossing lesson on screen names the crossing in front (never another crossing's technique).
    const shown = (Object.keys(CROSS) as Tech[]).find((t) => t !== 'walk' && CROSS[t]('keyboard') === line);
    if (shown) assert.equal(shown, cs.find((k) => k.x1 > x + PAST && k.x0 - x < 14 && !knows(k.tech) && k.tech !== 'walk')?.tech, `${biome} ${seed} x ${x}: the lesson on screen names another crossing's technique`);
    for (const k of cs) if (x > k.x1 && x - 0.5 <= k.x1 && k.tech !== 'walk' && (k.tech !== 'jumpdash' || dashUnlocked)) { if (!learned.has(k.tech)) taught++; learned.add(k.tech); } // crossed it that way
  }
  return taught;
}

const SEEDS = Number(process.env.TEACH_SEEDS ?? 12);
let taught = 0;
for (let seed = 1; seed <= SEEDS; seed++) { const learned = new Set<Tech>(); for (const b of BIOMES) taught += walk(seed, b, learned); }
// Each area's own crossings, as the route sees them over the first seeds: dash chasms ask for the jump-dash, the core's
// channels for the lifts, the crystal platforms for neither, and no forest crossing needs a dash.
const techs = (b: typeof BIOMES[number], section: string, seeds = 6): Set<Tech> => {
  const out = new Set<Tech>();
  for (let s = 1; s <= seeds; s++) { const lv = new LevelData(s, b); for (const k of route(lv)) if (lv.chunk(LevelData.indexAt((k.x0 + k.x1) / 2)).section === section) out.add(k.tech); }
  return out;
};
for (const b of ['city', 'caverns', 'peaks', 'core'] as const) assert.ok(techs(b, 'chasm').has('jumpdash'), `${b}: no chasm is crossed by a jump-dash`);
assert.ok(techs('core', 'channel').has('lift') && !techs('core', 'channel').has('jumpdash'), `core: the channels are crossed on their lifts (${[...techs('core', 'channel')].join(', ')})`);
assert.ok(!techs('caverns', 'lumes').has('jumpdash'), 'caverns: the lit platforms need no jump-dash');
for (let s = 1; s <= 6; s++) assert.ok(!route(new LevelData(s, 'forest')).some((k) => k.tech === 'jumpdash'), `forest ${s}: a crossing needs the dash`);
// Review 27: the route runs the whole level, whatever the terrain does under a ledge.
for (const s of [1993950256, 1, 2, 3]) assert.ok(route(new LevelData(s, 'forest')).some((k) => k.x0 > 600), `forest ${s}: the route stops early`);
// Review 12: a crossing's lesson outranks a pickup's announcement. Seed and place are found, not fixed.
{
  let found = 0;
  for (let s = 1; s <= 60 && !found; s++) {
    const lv = new LevelData(s, 'caverns'), k = route(lv).find((q) => q.tech === 'jumpdash'); if (!k) continue;
    const up = lv.powerUps().find((u) => u.x < k.x0 - 6 && u.x > k.x0 - 30); if (!up) continue;
    let at: string | undefined; walk(s, 'caverns', new Set<Tech>(['jump', 'hold', 'walljump']), (x, l) => { if (x <= k.x0 - 2) at = l; });
    assert.equal(at, CROSS.jumpdash('keyboard'), `caverns ${s}: after a ${up.kind} at ${up.x.toFixed(0)}, the jump-dash lesson before x ${k.x0.toFixed(0)} (says ${at})`); found = s;
  }
  assert.ok(found, 'no caverns seed has a pickup just before a chasm');
}
console.log(`check-teach: ${SEEDS} seeds played forest to core through the HUD's own pick, power-ups and all: ${taught} first crossings of a technique, each taught on screen before it; chasms teach the jump-dash, channels the lifts`);
