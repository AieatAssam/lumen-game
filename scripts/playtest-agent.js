// In-page playtest agent (installed by scripts/playtest.mjs with addInitScript, so it survives every reload).
// It plays through the real input layer: synthetic KeyboardEvents on window, decided once per simulation tick just
// before input is sampled. Run state (style, counters, findings) lives in sessionStorage across biome reloads.
(() => {
  if (!new URLSearchParams(location.search).has('playtest')) return;
  const cfg = JSON.parse(sessionStorage.getItem('pt.cfg') || '{}');
  const style = cfg.style || 'careful';
  let rs = 1 + (cfg.rng || 1) * 7919 + Number(sessionStorage.getItem('pt.loads') || 0) * 104729;
  sessionStorage.setItem('pt.loads', String(Number(sessionStorage.getItem('pt.loads') || 0) + 1));
  const rnd = () => ((rs = (Math.imul(rs, 1103515245) + 12345) >>> 0) / 4294967296);
  const K = { left: 'ArrowLeft', right: 'ArrowRight', jump: 'KeyZ', attack: 'KeyX', dash: 'KeyC', arc: 'KeyQ', well: 'KeyF', time: 'KeyT', nova: 'KeyR', interact: 'KeyE', pause: 'Escape', up: 'ArrowUp', down: 'ArrowDown', enter: 'Enter' };
  const held = new Set();
  const key = (code, down) => {
    if (down === held.has(code)) return;
    if (down) held.add(code); else held.delete(code);
    window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, key: code, bubbles: true }));
  };
  const tap = (code) => { key(code, false); key(code, true); taps.push(code); };
  let taps = [];
  const out = (o) => { for (const [a, c] of Object.entries(K)) if (a in o) key(c, !!o[a]); };

  const A = { jit: 0, retry: 0, dashPit: false, lastX: -1e9, bestX: -1e9, stallT: 0, jumpT: 0, atkT: 0, menuT: 0, shrineDone: new Set(), phase: 0, pauseT: 0, ticks: 0 };
  const log = (m) => { const l = JSON.parse(sessionStorage.getItem('pt.notes') || '[]'); l.push(m); sessionStorage.setItem('pt.notes', JSON.stringify(l.slice(-50))); };

  // Menu driver: move the selection to the wanted item, confirm.
  function menuStep(pt, want) {
    const m = pt.menu, items = m.items.map((i) => i.text());
    const i = items.findIndex((t) => want.some((w) => t.startsWith(w)));
    if (i < 0) return false;
    if (m.sel !== i) tap(m.sel < i ? K.down : K.up); else tap(K.enter);
    return true;
  }

  function tick(t) {
    for (const c of taps) key(c, false); // taps last one tick
    taps = [];
    const pt = window.__lumen?.pt; if (!pt) return;
    const g = pt.game, lv = pt.level, x = g.x, mv = g.move;
    A.ticks++;
    if (A.quiet > 0) { A.quiet--; for (const c of [...held]) key(c, false); return; } // let go after a menu: the resume gate waits for it
    // Stall bookkeeping: progress is the furthest x.
    const deaths = pt.events.filter((e) => e.type === 'respawn').length;
    if (deaths !== A.deaths) {
      const d = pt.events.filter((e) => e.type === 'death').at(-1);
      A.retry = d && Math.abs(d.x - (A.lastDeathX ?? -1e9)) < 3 ? (A.retry || 0) + 1 : 0; A.lastDeathX = d?.x;
      A.jit = A.retry ? (rnd() - 0.6) * 0.9 : 0; // another try: take off somewhere else
      A.deaths = deaths; A.bestX = x; A.stallT = 0; } // a respawn restarts the progress mark
    if (x > A.bestX + 0.3) { A.bestX = x; A.stallT = 0; } else A.stallT += 1 / 60;
    window.__lumen.ptAgent = { stallT: A.stallT, bestX: A.bestX, style };
    const arena = pt.arena, inArena = x > arena.x0 - 1 && pt.boss.s.mode !== 'dead' && !pt.progression.bossDown;
    const o = { left: false, right: false, jump: false, attack: false, dash: false, arc: false, well: false, time: false, nova: false };
    if (inArena) {
      Object.assign(o, fromRaw(pt.bossInput(t)));
      out(o); return;
    }
    // Shrine: collectors and careful players spend motes, rushers skip.
    const sh = pt.shrines.find((s) => s.g.visible && Math.abs(s.x - x) < 1.2);
    if (sh && style !== 'rusher' && !A.shrineDone.has(sh.x) && mv.grounded) {
      A.shrineDone.add(sh.x); tap(K.interact); out(o); return;
    }
    // Nova orb (core): jump over it at the apex sometimes (finding 10), else walk through.
    o.right = true;
    // Enemies ahead: face and strike.
    const foes = [...pt.crawlers.list, ...pt.flyers.list].filter((c) => c.active && c.deathT === 0 && Math.abs(c.x - x) < 6 && Math.abs(c.y - g.y) < 3);
    const near = foes.sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
    if (near && style !== 'rusher') {
      const d = near.x - x;
      if (Math.abs(d) < 2.2) { o.right = d > 0.3; o.left = d < -0.3; if (++A.atkT % 9 === 0) tap(K.attack); }
      if (g.arcLevel > 0 && g.arcCd === 0 && Math.abs(d) < 5 && rnd() < 0.05) tap(K.arc);
    } else if (near && Math.abs(near.x - x) < 2) { if (++A.atkT % 9 === 0) tap(K.attack); }
    // Terrain ahead: walls, steps and pits (from the level data).
    const c = lv.chunk(Math.max(0, Math.min(lv.constructor.indexAt ? lv.constructor.indexAt(x + 2) : 0, 999)));
    const feet = g.y - 0.9;
    let jumpNeed = false, longJ = false;
    for (const ch of [lv.chunk(lv.constructor.indexAt(x)), c]) {
      for (const b of ch.boxes) if (b.cx - b.hx > x && b.cx - b.hx - x < 1.4 && b.cy + b.hy > feet + 0.25 && b.cy - b.hy < feet + 1.6) jumpNeed = true;
      // Pits: take off near the rim; under a low ceiling (a short flat hop) right at it.
      const low = ch.boxes.some((b) => b.kind === 'ceiling' && Math.abs(b.cx - x) < b.hx + 1 && b.cy - b.hy - feet < 3.2);
      for (const p of ch.pits) if (!p.shallow && p.x0 > x && p.x0 - x < (low ? 0.35 : 1.2) + A.jit) { jumpNeed = true; longJ = true; if (A.retry > 1) A.dashPit = true; }
    }
    if (lv.height(x + 0.9) > feet + 0.35) jumpNeed = true;
    // Stall ladder: back off and long-jump, then dash-jump, then wall-jump rhythm.
    if (A.stallT > 1.5) { jumpNeed = true; longJ = true; }
    if (A.stallT > 3 && A.stallT < 3.4) { o.right = false; o.left = true; }
    if (A.stallT > 5 && g.dashUnlocked && mv.vy > 0 && rnd() < 0.2) tap(K.dash);
    if (mv.wall !== 0 && !mv.grounded) jumpNeed = true; // climb: press again on every wall
    // Jump: press, hold for a long one.
    if (jumpNeed && A.jumpT <= 0 && (mv.grounded || mv.wall !== 0 || mv.coyote > 0)) A.jumpT = longJ || A.stallT > 1.5 ? 22 : 12;
    if (A.jumpT > 0) { o.jump = A.jumpT > 1; A.jumpT--; }
    if (A.dashPit && g.dashUnlocked && !mv.grounded && mv.vy < 1) { tap(K.dash); A.dashPit = false; } // a dash across what jumping missed
    // Dash over pits once owned (careful players use it only when stuck).
    if (longJ && g.dashUnlocked && style === 'rusher' && mv.vy < 0 && !mv.grounded && rnd() < 0.3) tap(K.dash);
    // Clumsy: late reactions and random noise.
    if (style === 'clumsy') { if (rnd() < 0.08) o.jump = !o.jump; if (rnd() < 0.05) { o.right = false; o.left = rnd() < 0.5; } }
    // Masher: everything, all the time, and pauses at awkward moments.
    if (style === 'masher') {
      for (const a of ['attack', 'dash', 'arc', 'well', 'time', 'nova']) if (rnd() < 0.06) tap(K[a]);
      if (rnd() < 0.004 || (pt.veil > 0.2 && rnd() < 0.05) || (g.combat.hp <= 0 && rnd() < 0.2)) { tap(K.pause); A.pauseT = 30 + Math.floor(rnd() * 120); }
    }
    out(o);
  }
  const fromRaw = (r) => ({ left: r.move < 0, right: r.move > 0, jump: !!r.jump, attack: !!r.attack, dash: !!r.dash, arc: !!r.arc, well: !!r.well, time: !!r.time, nova: !!r.nova });

  // Frame-rate menu loop (menus do not tick the game): drive the main menu, pause, shrine.
  function frame() {
    requestAnimationFrame(frame);
    const pt = window.__lumen?.pt; if (!pt || !window.__lumen.ready) return;
    if (!pt.game.__ptHooked) { pt.game.__ptHooked = true; pt.setTick(tick); }
    const s = window.__lumen.screen();
    for (const c of taps) key(c, false); taps = [];
    if (!s) return;
    A.quiet = 8;
    if (++A.menuT % 8) return; // menu moves a few times a second
    for (const c of [...held]) if (![K.up, K.down, K.enter].includes(c)) key(c, false);
    if (s === 'main') menuStep(pt, cfg.ngPlus && pt.menu.items.some((i) => i.text().startsWith('New Game Plus')) ? ['New Game Plus'] : cfg.continue ? ['Continue'] : ['New Game']);
    else if (s === 'pause') { if (A.pauseT-- <= 0) menuStep(pt, ['Resume']); }
    else if (s === 'shrine') {
      const m = pt.menu, items = m.items.map((i) => i.text());
      const can = items.findIndex((t) => /motes/.test(t) && !/locked/.test(t) && (() => { const n = Number(t.match(/(\d+) motes/)?.[1]); return n <= pt.progression.motes; })());
      if (style === 'collector' && can >= 0 && A.shrine !== can) { if (m.sel !== can) tap(m.sel < can ? K.down : K.up); else { tap(K.enter); A.shrine = can; } }
      else { A.shrine = -1; tap(K.pause); }
    } else tap(K.pause);
  }
  requestAnimationFrame(frame);
})();
