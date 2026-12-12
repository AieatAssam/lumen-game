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
// The mend statement (review 36): every fight that mends shows it once, for at least 2.5 s straight, never during an
// opening and never asking for a Well, unless the fight ends within 3 s of the first mend. Several paces of play.
{
  const { bossNeed, wellWanted } = await import('../src/game/needs.ts');
  const H = BOSSES.find((b) => b.name === 'Heart')!, a = new LevelData(1, 'core').arena;
  let fights = 0, aimed = 0;
  for (const seed of [1, 2, 3, 4]) for (const per of [1, 2, 3]) {
    const s = H.make(a.x0 + 24, seed), px = a.x0 + 20;
    let id = 1, win = -1, k = 0, run = 0, best = 0, shows = 0, mendAt = -1, t = 0;
    for (; t < 600 && s.mode !== 'dead'; t += DT) {
      H.step(s, px, a);
      if (H.open(s)) { if (s.win !== win) { win = s.win!; k = 0; } if (k < per && s.t >= 0.3 + 0.4 * k) { k++; H.hit(s, 1 + seed % 2, id++); } }
      if (mendAt < 0 && (s as unknown as { mendNote?: string }).mendNote) mendAt = t;
      const n = bossNeed('core', s as never, true);
      const on = n?.id === 'heart-mend';
      if (on) { assert.ok(!H.open(s), 'the mend line covered an opening'); assert.ok(!/Well|\{key/.test(n!.say), `the mend line is an instruction: ${n!.say}`); if (!run) shows++; run += DT; best = Math.max(best, run); if (s.mode === 'drift') { assert.ok(wellWanted('core', s as never), 'the Well auto-aim is off while the mend statement shows over a drift'); aimed++; } }
      else run = 0;
    }
    if (mendAt < 0 || t - mendAt < 3) continue;
    fights++;
    assert.ok(best >= 2.5 - 1e-6, `seed ${seed}, ${per}/opening: the mend line held ${best.toFixed(2)} s (at least 2.5)`);
    assert.ok(shows >= 1, `seed ${seed}, ${per}/opening: mended but never said`);
  }
  assert.ok(fights >= 6, `only ${fights} fights mended`);
  assert.ok(aimed > 0, 'the mend statement never showed over a drift');
  // Interrupted by a Well's early opening, it returns at the full 2.5 s (review 38).
  {
    const s = H.make(a.x0 + 24, 1) as unknown as Ht.HeartState, px = a.x0 + 20;
    for (let t = 0; t < 120 && s.mendNote !== 'say'; t += DT) { H.step(s as never, px, a); if (H.open(s as never) && s.t > 0.3 && s.t < 0.32) H.hit(s as never, 2, 9000 + Math.floor(t)); }
    assert.equal(s.mendNote, 'say', 'the mend statement never came');
    for (let k = 0; k < 24; k++) H.step(s as never, px, a); // 0.4 s of it
    while (s.mode !== 'drift') H.step(s as never, px, a);
    assert.ok(Ht.wellHeart(s, s.x), 'the Well could not open it');
    while (s.mode === 'open') H.step(s as never, px, a);
    assert.ok(Math.abs((s.mendSay ?? 0) - 2.5) < DT + 1e-6, `after the opening it returned with ${s.mendSay?.toFixed(2)} s, not 2.5`);
  }
}
// Falling strikes (review 38): damage lands only once the drawn shard or cinders are on the floor (within 0.5 m).
// A player stands on a mark through every shard fall and cinder rain of a long fight.
{
  const a = new LevelData(1, 'caverns').arena, g = G.newGeode(a.x0 + 24, 1);
  let falls = 0, prevShard = false;
  for (let t = 0; t < 240 && falls < 12; t += DT) {
    const px = g.marks[0] ?? a.x0 + 20;
    G.stepGeode(g, DT, px, true, a);
    G.geodeHits(g, px, 0, () => {
      if (g.mode !== 'fall') return;
      const d = G.shardDrop(g, prevShard)! - G.SHARD_REST; falls++;
      assert.ok(d <= 0.5, `Geode: a shard hurt while drawn ${d.toFixed(2)} m above the floor`);
    }, a);
    prevShard = g.mode === 'fall' || (prevShard && g.mode === 'stalk');
    if (g.mode === 'stunned' || g.mode === 'stagger') g.hp = Math.max(1, g.hp);
  }
  assert.ok(falls > 0, 'Geode: no shard fall landed on a player under its mark');
  const ha = new LevelData(1, 'core').arena, h = Ht.newHeart(ha.x0 + 24, 1);
  let rains = 0;
  for (let t = 0; t < 240 && rains < 12; t += DT) {
    const px = h.mode.startsWith('rain') ? h.marks[0] : ha.x0 + 20;
    Ht.stepHeart(h, DT, px, true, ha);
    Ht.heartHits(h, px, 0, () => {
      if (h.mode !== 'rain') return;
      const y = Ht.cinderY(h); rains++;
      assert.ok(y !== undefined && y <= 0.5, `Heart: cinders hurt while drawn ${y?.toFixed(2)} m above the floor`);
    }, ha);
  }
  assert.ok(rains > 0, 'Heart: no cinder rain landed on a player under its mark');
}
console.log('check-boss-windows: every opening of all five bosses takes a strike at a fixed moment; each dies in time');
