// Review 6, C2: every boss hit lands on ground that was telegraphed continuously since its attack's windup began. The
// telegraph is the boss's zone list (live hitboxes and windup warnings, game/hazards.ts), the same list the renderer
// draws; this runs the pure boss rules with a wandering player across seeds and requires every damaging attack of
// every boss to land at least once, each one warned for its whole windup.
import assert from 'node:assert/strict';
import { bossHits, bossZones, hitBoss, newBoss, stepBoss } from '../src/game/boss.ts';
import { undertowHits, undertowZones, hitUndertow, newUndertow, stepUndertow } from '../src/game/undertow.ts';
import { geodeHits, geodeZones, hitGeode, newGeode, stepGeode } from '../src/game/geode.ts';
import { tempestHits, tempestZones, hitTempest, newTempest, stepTempest } from '../src/game/tempest.ts';
import { heartHits, heartZones, hitHeart, newHeart, stepHeart } from '../src/game/heart.ts';
import { LevelData } from '../src/world/levelgen.ts';
import { mulberry32 } from '../src/rng.ts';

const DT = 1 / 60;
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
const BOSSES: Record<string, { mk: Any; step: Any; hits: Any; zones: Any; hit: Any; label: (s: Any) => string; want: string[] }> = {
  forest: { mk: newBoss, step: stepBoss, hits: bossHits, zones: bossZones, hit: hitBoss, label: (s) => ['slam', 'sweep', 'rain'].includes(s.mode) ? s.mode : 'wave', want: ['slam', 'sweep', 'rain', 'wave'] },
  city: { mk: newUndertow, step: stepUndertow, hits: undertowHits, zones: undertowZones, hit: hitUndertow, label: (s) => s.mode, want: ['spear', 'sweep', 'fence'] },
  caverns: { mk: newGeode, step: stepGeode, hits: geodeHits, zones: geodeZones, hit: hitGeode, label: (s) => s.mode === 'stagger' ? 'sing' : s.mode, want: ['charge', 'fall', 'sing'] },
  peaks: { mk: newTempest, step: stepTempest, hits: tempestHits, zones: tempestZones, hit: hitTempest, label: (s) => s.mode === 'soarBolt' ? 'bolt' : s.mode === 'stagger' ? 'gale' : s.mode, want: ['dive', 'bolt', 'gale'] },
  core: { mk: newHeart, step: stepHeart, hits: heartHits, zones: heartZones, hit: hitHeart, label: (s) => s.mode, want: ['flare', 'rain'] },
};
for (const [biome, B] of Object.entries(BOSSES)) {
  const seen = new Map<string, number>();
  for (let seed = 1; seed <= 12; seed++) {
    const arena = { ...new LevelData(seed, biome as never).arena }, rnd = mulberry32(seed * 77);
    const s = B.mk(arena.x0 + 22, seed), cells = Math.ceil((arena.x1 - arena.x0 + 16) / 0.1) + 1, X0 = arena.x0 - 8; // across the arena and 8 m beyond each end
    const since = new Float64Array(cells).fill(Infinity); // when each 10 cm cell became (continuously) telegraphed
    let t = 0, px = arena.x0 + 6, target = px, h = 0, teleAt = 0, prev = s.mode, id = 1;
    for (let k = 0; k < 60 * 240; k++) {
      t += DT;
      if (rnd() < 0.01) target = arena.x0 - 4 + rnd() * (arena.x1 - arena.x0 + 8);
      px += Math.sign(target - px) * Math.min(Math.abs(target - px), 6 * DT);
      if (rnd() < 0.004) px = target = arena.x0 + 2 + rnd() * (arena.x1 - arena.x0 - 4); // a dash or knockback: anywhere at once
      h = rnd() < 0.002 ? 1.5 : Math.max(0, h - 4 * DT);
      B.step(s, DT, px, true, arena);
      if (s.mode !== prev) { if (/Tele$/.test(s.mode)) teleAt = t; prev = s.mode; }
      const zs = B.zones(s, arena);
      for (let c = 0; c < cells; c++) {
        const x = X0 + c * 0.1, on = zs.some((z: Any) => x >= z.x0 - 0.05 && x <= z.x1 + 0.05);
        if (!on) since[c] = Infinity; else if (since[c] === Infinity) since[c] = t;
      }
      // Property: every position any live hitbox covers (sampled across and beyond the arena) was inside drawn geometry
      // since the windup began.
      for (const z of zs) if (!z.warn) for (let x = Math.max(X0, z.x0 + 0.06); x < Math.min(X0 + cells * 0.1, z.x1 - 0.06); x += 0.25) {
        const c = Math.round((x - X0) / 0.1);
        assert.ok(since[c] <= teleAt + DT + 1e-9, `${biome} seed ${seed}: ${B.label(s)} can hit x ${x.toFixed(2)} (arena ${arena.x0}..${arena.x1}, t ${t.toFixed(2)}), drawn only since ${since[c].toFixed(2)}, windup ${teleAt.toFixed(2)}`);
      }
      B.hits(s, px, h, () => {
        const name = B.label(s), c = Math.round((px - X0) / 0.1);
        assert.ok(since[c] <= teleAt + DT + 1e-9, `${biome} seed ${seed}: ${name} hit at x ${px.toFixed(2)} (t ${t.toFixed(2)}) telegraphed only since ${since[c].toFixed(2)}, its windup began ${teleAt.toFixed(2)}`);
        seen.set(name, (seen.get(name) ?? 0) + 1);
      }, arena);
      if (s.landed && rnd() < 0.05) s.landed = false; // the next attack can land again (the game resets this per attack too)
      if (rnd() < 0.02) for (const y of [0.5, 1.5, 2.5, 3.5, 5]) B.hit(s, arena.x0, arena.x1, arena.floor + y, 1, id++); // wear it through its phases
      if (s.hp <= 1) s.hp = 2;
    }
  }
  const missing = B.want.filter((m) => !seen.has(m));
  assert.equal(missing.length, 0, `${biome}: attacks never landed: ${missing.join(',')} (landed ${JSON.stringify([...seen])})`);
  console.log(`check-telegraph-sim: ${biome} ${JSON.stringify(Object.fromEntries(seen))}: every hit warned for its whole windup`);
}
