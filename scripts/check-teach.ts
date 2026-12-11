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
// The review's instances.
// Review 27: terrain rising through a ledge's top (forest 1993950256, x 106.3) once split the walk there; the search
// stopped and the level lost every route lesson.
assert.ok(route(new LevelData(1993950256, 'forest')).some((k) => k.x0 > 100), 'forest 1993950256: the route continues past the ledge at x 106');
const c1 = route(new LevelData(1, 'caverns'));
assert.ok(!c1.some((k) => k.tech === 'jumpdash' && k.x0 < 100), `caverns 1: the crystal bridge near x 72 needs no jump-dash: ${JSON.stringify(c1.filter((k) => k.x0 < 100))}`);
assert.ok(c1.some((k) => k.tech === 'jumpdash' && k.x0 <= 655 && k.x1 >= 657), 'caverns 1: the chasm at 654-658 is a jump-dash');
const k1 = route(new LevelData(1, 'core')).find((k) => k.x0 < 82 && k.x1 > 70);
assert.equal(k1?.tech, 'lift', `core 1: the 8.25 m channel near x 73-81 is crossed on the lifts, said ${k1?.tech}`);
// Review 12's instances: seed 11's city flooded crossing (a long held jump) after a forest with none; seed 6's caverns
// chasm right after the Prism pickup.
{
  const learned = new Set<Tech>(); walk(11, 'forest', learned);
  const k = route(new LevelData(11, 'city')).find((c) => c.x0 < 209.75 && c.x1 > 206.5);
  assert.equal(k?.tech, 'hold', `city 11: the flooded crossing at 206.5-209.75 is a long held jump, said ${k?.tech}`);
  assert.ok(!learned.has('hold'), 'forest 11 makes no held-jump crossing');
  let at: string | undefined; walk(11, 'city', learned, (x, l) => { if (x === 206) at = l; });
  assert.equal(at, CROSS.hold('keyboard'), `city 11 x 206: the held-jump lesson is on screen (says ${at})`);
}
{
  const learned = new Set<Tech>(['jump', 'hold', 'walljump']); let at: string | undefined;
  assert.ok(new LevelData(6, 'caverns').powerUps().some((u) => u.kind === 'prism' && Math.abs(u.x - 342) < 1), 'caverns 6: Prism lies at 342');
  walk(6, 'caverns', learned, (x, l) => { if (x === 362) at = l; });
  assert.equal(at, CROSS.jumpdash('keyboard'), `caverns 6 x 362: the jump-dash lesson, not Prism (says ${at})`);
}
console.log(`check-teach: ${SEEDS} seeds played forest to core through the HUD's own pick, power-ups and all: ${taught} first crossings of a technique, each taught on screen before it; city 11 hold, caverns 6 jump-dash after Prism; caverns 72 bridge no jump-dash, 654 jump-dash; core 73 lift`);
