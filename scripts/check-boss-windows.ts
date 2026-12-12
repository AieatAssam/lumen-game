// Boss openings: every opening is its own damage budget. A first strike at the same moment of each opening (0.1 s to
// 1 s in, then every 0.25 s) must land in every one, and the boss must die in bounded time. Run via `npm run check`.
import assert from 'node:assert/strict';
import * as B from '../src/game/boss.ts';
import * as U from '../src/game/undertow.ts';
import * as G from '../src/game/geode.ts';
import * as Tm from '../src/game/tempest.ts';
import * as Ht from '../src/game/heart.ts';
import { LevelData } from '../src/world/levelgen.ts';
import { OPENING_SHARE } from '../src/game/hazards.ts';
import type { Biome } from '../src/world/levelgen.ts';

const DT = 1 / 60;
interface S { mode: string; t: number; hp: number; win?: number; x: number }
interface Boss { biome: Biome; name: string; make(x: number, seed: number): S; step(s: S, px: number, a: LevelData['arena']): void; open(s: S): boolean; hit(s: S, dmg: number, id: number): number; aid?(s: S): void }
const BOSSES: Boss[] = [
  { biome: 'forest', name: 'Warden', make: B.newBoss as never, step: (s, px, a) => B.stepBoss(s as never, DT, px, true, a), open: (s) => B.coreOpen(s as never), hit: (s, d, id) => B.hitBoss(s as never, -1e4, 1e4, B.BOSS.coreLow, d, id) },
  { biome: 'city', name: 'Undertow', make: U.newUndertow as never, step: (s, px, a) => U.stepUndertow(s as never, DT, px, true, a), open: (s) => U.undertowOpen(s as never), hit: (s, d, id) => U.hitUndertow(s as never, -1e4, 1e4, U.UNDERTOW.coreLow, d, id) },
  { biome: 'caverns', name: 'Geode', make: G.newGeode as never, step: (s, px, a) => G.stepGeode(s as never, DT, px, true, a), open: (s) => G.geodeOpen(s as never), hit: (s, d, id) => G.hitGeode(s as never, -1e4, 1e4, G.geodeHeartY(s as never), d, id) },
  { biome: 'peaks', name: 'Tempest', make: Tm.newTempest as never, step: (s, px, a) => Tm.stepTempest(s as never, DT, px, true, a), open: (s) => Tm.tempestOpen(s as never), hit: (s, d, id) => Tm.hitTempest(s as never, -1e4, 1e4, Tm.tempestHeartY(s as never), d, id), aid: (s) => Tm.wellTempest(s as never, s.x) },
  { biome: 'core', name: 'Heart', make: Ht.newHeart as never, step: (s, px, a) => Ht.stepHeart(s as never, DT, px, true, a), open: (s) => Ht.heartOpen(s as never), hit: (s, d, id) => Ht.hitHeart(s as never, -1e4, 1e4, (s as unknown as { y: number }).y, d, id), aid: (s) => Ht.wellHeart(s as never, s.x) },
];

// Burst cap: one huge strike in an opening takes the boss's opening share (or what is left), never more.
for (const b of BOSSES) {
  const a = new LevelData(1, b.biome).arena, s = b.make(a.x0 + 24, 1), px = a.x0 + 20;
  for (let t = 0; t < 120 && !b.open(s); t += DT) { b.step(s, px, a); if (b.aid && Math.floor(t / DT) % 240 === 0) b.aid(s); }
  assert.ok(b.open(s), `${b.name}: never opened`);
  const whole = s.hp, d = b.hit(s, 1e6, 1), again = b.hit(s, 1e6, 2);
  assert.ok(Math.abs(d - Math.min(whole, whole * OPENING_SHARE)) < 1e-6 && again === 0, `${b.name}: a burst took ${d} then ${again} (cap ${whole * OPENING_SHARE})`);
}

for (const b of BOSSES) for (const off of [0.1, 0.3, 0.5, 0.75, 1.0]) for (const dmg of [1, 3]) {
  const a = new LevelData(1, b.biome).arena, s = b.make(a.x0 + 24, 1), px = a.x0 + 20;
  let id = 1, win = -1, next = 0, struck = false, windows = 0, missed = 0, short = 0, t = 0;
  for (; t < 600 && s.mode !== 'dead'; t += DT) {
    b.step(s, px, a);
    if (b.open(s)) {
      if (s.win !== win) { if (windows > 0 && !struck) short++; win = s.win!; struck = false; windows++; next = off; } // an opening over before its strike: short
      // From `off` into the opening, a strike every 0.25 s; the first one must land (a fresh budget).
      if (s.t >= next) { next += 0.25; const d = b.hit(s, dmg, id++); if (!struck && d <= 0 && b.open(s)) missed++; struck = true; }
    } else if (b.aid && Math.floor(t / DT) % 240 === 0) b.aid(s); // a Well now and then: some openings need one
  }
  // Every opening must outlast every offset: one that ends before its strike fails the boss.
  assert.equal(short, 0, `${b.name}: ${short} of ${windows} openings ended before a strike ${off} s in (every opening must last that long)`);
  assert.equal(missed, 0, `${b.name}: ${missed} of ${windows} openings (${short} too short for the strike) refused a ${dmg}-damage strike ${off} s in`);
  assert.equal(s.mode, 'dead', `${b.name}: alive after ${t.toFixed(0)} s (${windows} openings, strikes ${off} s in, hp ${s.hp})`);
}
// The Heart's ratchet (review 33): slow play that pours in any light each opening must still win in bounded time;
// play that pours in none must not. Policies are hits per opening (Strike 1, Arc 2), first one 0.3 s in.
{
  const H = BOSSES.find((b) => b.name === 'Heart')!;
  const fight = (dmgs: number[], every = 1): { won: boolean; t: number; windows: number } => {
    const a = new LevelData(1, 'core').arena, s = H.make(a.x0 + 24, 1), px = a.x0 + 20;
    let id = 1, win = -1, n = 0, k = 0, t = 0;
    for (; t < 1200 && s.mode !== 'dead'; t += DT) {
      H.step(s, px, a);
      if (H.open(s)) {
        if (s.win !== win) { win = s.win!; n++; k = 0; }
        if (n % every === 0 && k < dmgs.length && s.t >= 0.3 + 0.4 * k) H.hit(s, dmgs[k++], id++);
      }
    }
    return { won: s.mode === 'dead', t, windows: n };
  };
  const strike = fight([1]), strikeArc = fight([1, 2]), half = fight([1, 2], 2), none = fight([]);
  console.log(`check-boss-windows: Heart, one Strike an opening ${strike.t.toFixed(0)} s; Strike and Arc ${strikeArc.t.toFixed(0)} s; Strike and Arc every second opening ${half.t.toFixed(0)} s; no hits: ${none.won ? 'won' : 'never'}`);
  assert.ok(strike.won && strike.t < 900, `one Strike an opening must win (${strike.t.toFixed(0)} s, ${strike.windows} openings)`);
  assert.ok(strikeArc.won && strikeArc.t < 480, `Strike and Arc an opening must win within 8 min (${strikeArc.t.toFixed(0)} s)`);
  assert.ok(half.won && half.t < 900, `hitting every second opening must win (${half.t.toFixed(0)} s)`);
  assert.ok(!none.won, 'an opening with no light poured in changes nothing: no hits never wins');
}
// The mend line (review 35): only while a Well can act on it (drift), and once up, held at least 2.5 s. Strike-and-Arc
// play: every mend's line must wait for a drift and then qualify for 2.5 s straight.
{
  const { bossNeed } = await import('../src/game/needs.ts');
  const H = BOSSES.find((b) => b.name === 'Heart')!, a = new LevelData(1, 'core').arena, s = H.make(a.x0 + 24, 1), px = a.x0 + 20;
  let id = 1, win = -1, k = 0, run = 0, runs = 0, badMode = '';
  for (let t = 0; t < 600 && s.mode !== 'dead'; t += DT) {
    H.step(s, px, a);
    if (H.open(s)) { if (s.win !== win) { win = s.win!; k = 0; } if (k < 2 && s.t >= 0.3 + 0.4 * k) H.hit(s, k++ ? 2 : 1, id++); }
    const n = bossNeed('core', s as never, false);
    if (n?.id === 'heart-mend') { if (run === 0 && s.mode !== 'drift') badMode = s.mode; run += DT; }
    else if (run > 0) { assert.ok(run >= 2.5 - 1e-6, `the mend line lasted ${run.toFixed(2)} s (at least 2.5)`); runs++; run = 0; }
  }
  assert.equal(badMode, '', `the mend line first showed in ${badMode}, not drift (the Well only acts in drift)`);
  assert.ok(runs >= 3, `the mend line showed ${runs} times`);
}
console.log('check-boss-windows: every opening of all five bosses takes a strike at a fixed moment; each dies in time');
