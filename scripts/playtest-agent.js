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

  const fresh = () => ({ jit: 0, retry: 0, dashPit: false, lastX: -1e9, bestX: -1e9, stallT: 0, jumpT: 0, atkT: 0, menuT: 0, shrineDone: new Set(), phase: 0, pauseT: 0, ticks: 0 });
  let A = fresh(), follow = null; // the game's own route planner and follower (src/world/plan.ts), once fetched
  // The pace of a level: seconds to the arena, and the longest stretch with no jump, blow, mote, foe or landmark.
  function pace(pt, g, lv, fighting) {
    const P = A.pace ??= { biome: pt.biome, t0: g.simTime, arena: 0, quiet: 0, at: 0, now: 0, met: 0, things: Array.from({ length: 28 }, (_, i) => lv.chunk(i)).flatMap((c) => [...c.motes, ...c.foes, ...c.landmarks].map((m) => m.x).concat(c.crawlers, c.flyers, c.shards, c.striders, c.swarm)).sort((a, b) => a - b) };
    if (P.arena) return;
    if (g.x > pt.arena.x0 - 1) { P.arena = +(g.simTime - P.t0).toFixed(1); return; }
    P.now += 1 / 60; if (!g.move.grounded || fighting) P.now = 0;
    while (P.met < P.things.length && P.things[P.met] < g.x + 2) { P.met++; P.now = 0; }
    const line = pt.promptText; if (line !== P.line) { P.line = line; if (/^(Space|Press Jump)/.test(line)) P.jumps = (P.jumps ?? 0) + 1; } // the plain jump lesson, each time it comes up
    // Ground walked again after a death has lost its motes and foes: its quiet is kept apart from the level's own.
    const again = g.x < (P.far ?? -1e9) - 0.5; if (again !== P.again) { P.again = again; P.now = 0; } P.far = Math.max(P.far ?? -1e9, g.x);
    if (again) P.back = Math.max(P.back ?? 0, P.now); else if (P.now > P.quiet) { P.quiet = P.now; P.at = g.x; }
  }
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
    // A quit asked for stays asked until the main menu is reached (play ticks before the pause menu shows never erase
    // it); back in play after the menu, it counts. A pause that did not take is pressed again.
    if (A.ticks > 30 && sessionStorage.getItem('pt.quitMenu')) {
      sessionStorage.setItem('pt.quitsDone', String(Number(sessionStorage.getItem('pt.quitsDone') || 0) + 1));
      sessionStorage.removeItem('pt.quit'); sessionStorage.removeItem('pt.quitMenu');
    } else if (A.ticks > 120 && sessionStorage.getItem('pt.quit') && !sessionStorage.getItem('pt.quitMenu')) { A.ticks = 0; tap(K.pause); }
    if (A.quiet > 0) { A.quiet--; for (const c of [...held]) key(c, false); return; } // let go after a menu: the resume gate waits for it
    // Stall bookkeeping: progress is the furthest x.
    const deaths = pt.events.filter((e) => e.type === 'respawn').length;
    if (deaths !== A.deaths) {
      const d = pt.events.filter((e) => e.type === 'death').at(-1);
      A.retry = d && Math.abs(d.x - (A.lastDeathX ?? -1e9)) < 3 ? (A.retry || 0) + 1 : 0; A.lastDeathX = d?.x;
      A.jit = A.retry ? (rnd() - 0.6) * 0.9 : 0; // another try: take off somewhere else
      A.w = null; A.deaths = deaths; A.bestX = x; A.stallT = 0; } // a respawn restarts the progress mark
    if (x > A.bestX + 0.3) { A.bestX = x; A.stallT = 0; } else A.stallT += 1 / 60;
    if (A.retry && x > (A.lastDeathX ?? 0) + 6) A.retry = 0; // past it: the style's own play comes back
    window.__lumen.ptAgent = { stallT: A.stallT, bestX: A.bestX, style, pace: A.pace && { arena: A.pace.arena, quiet: +A.pace.quiet.toFixed(1), at: Math.round(A.pace.at), jumps: A.pace.jumps ?? 0, back: +(A.pace.back ?? 0).toFixed(1) } };
    if (!follow) return; // still being fetched
    const arena = pt.arena, inArena = x > arena.x0 - 1 && pt.boss.s.mode !== 'dead' && !pt.progression.bossDown;
    const o = { left: false, right: false, jump: false, attack: false, dash: false, arc: false, well: false, time: false, nova: false };
    // QUITS=1: every ~75 s of play outside a fight, Quit to menu and Continue (the save must carry everything).
    if (cfg.quits && !inArena && mv.grounded && g.simTime > (A.nextQuit ??= g.simTime + 75)) { A.nextQuit = g.simTime + 75; sessionStorage.setItem('pt.quit', '1'); sessionStorage.setItem('pt.quitsAsked', String(Number(sessionStorage.getItem('pt.quitsAsked') || 0) + 1)); A.ticks = 0; tap(K.pause); out(o); return; }
    if (inArena && style === 'naive') { naiveFight(pt, g, o); out(o); return; }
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
    // The route, through the game's own planner; a fight on firm ground, clear of every edge, comes first.
    A.plan ??= follow.makePlan(lv, g.dashUnlocked); A.w ??= follow.newWalker();
    const firm = mv.grounded && Math.abs(g.y - 0.62 - lv.height(x)) < 0.15 && ![-2.5, 0, 2.5].some((d) => lv.pitAt(x + d));
    // Enemies ahead: face and strike.
    const foes = [...pt.crawlers.list, ...pt.flyers.list].filter((c) => c.active && c.deathT === 0 && Math.abs(c.x - x) < 6 && Math.abs(c.y - g.y) < 3);
    const near = foes.sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0];
    if (near && style !== 'rusher') {
      const d = near.x - x;
      if (Math.abs(d) < 2.2) { if (firm) { A.fight = 20; o.right = d > 0.3; o.left = d < -0.3; } if (++A.atkT % 9 === 0) tap(K.attack); }
      if (g.arcLevel > 0 && g.arcCd === 0 && Math.abs(d) < 5 && rnd() < 0.05) tap(K.arc);
    } else if (near && Math.abs(near.x - x) < 2) { if (++A.atkT % 9 === 0) tap(K.attack); }
    A.foeT = near && near === A.foe ? A.foeT + 1 : 0; A.foe = near; // ten seconds on one foe is enough: it may be out of reach
    if (A.fight > 0 && firm && near && style !== 'rusher' && A.foeT < 600) A.fight--;
    else { A.fight = 0; const p = follow.follow(A.plan, g, lv, A.w); o.right = p.move > 0; o.left = p.move < 0; o.jump = p.jump; if (p.dash) tap(K.dash); if (p.attack && ++A.atkT % 9 === 0) tap(K.attack); }
    pace(pt, g, lv, !!near && Math.abs(near.x - x) < 2.5);
    const steady = A.retry >= 3; // dying again and again in one place: the style's noise drops until past it
    if (g.dashUnlocked && style === 'rusher' && !steady && firm && o.right && rnd() < 0.02) tap(K.dash); // a rusher dashes along the flat
    // Clumsy: late reactions and random noise.
    if (style === 'clumsy' && !steady) { // a wrong thumb for a fifth of a second, every two seconds or so
      if (!(A.slip > 0) && rnd() < 0.008) { A.slip = 12; A.slipJump = rnd() < 0.6; A.slipLeft = rnd() < 0.5; }
      if (A.slip > 0) { A.slip--; if (A.slipJump) o.jump = !o.jump; else { o.right = false; o.left = A.slipLeft; } } }
    // Masher: everything, all the time, and pauses at awkward moments.
    if (style === 'masher' && !steady) { // dying again and again in one place: it calms down until past it, as the clumsy player does
      for (const a of ['attack', 'dash', 'arc', 'well', 'time', 'nova']) if (rnd() < (a === 'dash' ? 0.004 : 0.06)) tap(K[a]);
      if (rnd() < 0.001 || (pt.leaving && pt.veil > 0.2 && rnd() < 0.05) || (g.combat.hp <= 0 && rnd() < 0.2)) { tap(K.pause); A.pauseT = performance.now() + 500 + rnd() * 2000; } // 0.5-2.5 s of wall time, whatever the frame rate
    }
    out(o);
  }
  // Naive: in a fight it knows only generic moves (walk up, strike when close, jump what glows underfoot) and does what
  // the fight's prompt has told it (an action is learned once its prompt has been on screen).
  function naiveFight(pt, g, o) {
    if (pt.prompt) (A.taught ||= new Set()).add(pt.prompt);
    const n = pt.need && A.taught?.has(pt.need.id) ? pt.need : null, does = (a) => n && (n.act === a || n.also === a);
    const s = pt.boss.s, x = g.x, bx = s.x, face = Math.sign(bx - x) || 1;
    const zs = pt.boss.zones(), under = zs.some((z) => x > z.x0 - 0.6 && x < z.x1 + 0.6), live = zs.some((z) => !z.warn && x > z.x0 - 1.5 && x < z.x1 + 1.5);
    let goal = bx - face * 1.2;
    if (does('arc')) goal = Math.abs(bx - x) < 5.5 ? x : bx - face * 3;
    if (Math.abs(goal - x) > 0.3) { o.right = goal > x; o.left = goal < x; } else if (Math.sign(g.facing) !== face) { o.right = face > 0; o.left = face < 0; }
    if (live && mvGrounded(g) && !does("dash")) o.jump = true;
    if (does('dash') && under) { o.right = face > 0; o.left = face < 0; tap(K.dash); }
    if (Math.abs(bx - x) < 2.5 && ++A.atkT % 9 === 0) tap(K.attack);
    if (does('arc') && Math.abs(bx - x) < 6 && rnd() < 0.1) tap(K.arc);
    if (does('well') && g.wellCd === 0 && Math.abs(bx - x) < 6) tap(K.well); // the game aims it
    if (does('nova')) o.nova = g.nova.t < (g.novaLevel >= 2 ? 0.85 : 1.45); // hold to full (stock 1.4 s, faster charge 0.8 s), then let go
  }
  const mvGrounded = (g) => g.move.grounded;
  const fromRaw = (r) => ({ left: r.move < 0, right: r.move > 0, jump: !!r.jump, attack: !!r.attack, dash: !!r.dash, arc: !!r.arc, well: !!r.well, time: !!r.time, nova: !!r.nova });

  // Frame-rate menu loop (menus do not tick the game): drive the main menu, pause, shrine.
  function frame() {
    requestAnimationFrame(frame);
    const pt = window.__lumen?.pt; if (!pt || !window.__lumen.ready) return;
    if (!pt.game.__ptHooked) { pt.game.__ptHooked = true; for (const c of [...held]) key(c, false); /* a key held through the handoff is unknown to the new build */ A = fresh(); pt.setTick(tick); pt.plan().then((m) => { follow = m; }); } // a new biome build: a new run of the route
    const s = window.__lumen.screen();
    for (const c of taps) key(c, false); taps = [];
    if (!s) return;
    A.quiet = 8;
    if (++A.menuT % 8) return; // menu moves a few times a second
    for (const c of [...held]) if (![K.up, K.down, K.enter].includes(c)) key(c, false);
    if (s === 'main' && sessionStorage.getItem('pt.quit')) sessionStorage.setItem('pt.quitMenu', '1');
    if (s === 'main') menuStep(pt, pt.menu.items.some((i) => i.text().startsWith('New Game Plus')) ? ['New Game Plus'] : cfg.continue || sessionStorage.getItem('pt.quit') ? ['Continue'] : ['New Game']);
    else if (s === 'pause' && sessionStorage.getItem('pt.quit')) menuStep(pt, ['Quit']);
    else if (s === 'pause') { if (performance.now() >= A.pauseT) menuStep(pt, ['Resume']); }
    else if (s === 'shrine') {
      const m = pt.menu, items = m.items.map((i) => i.text());
      const can = items.findIndex((t) => /motes/.test(t) && !/locked/.test(t) && (() => { const n = Number(t.match(/(\d+) motes/)?.[1]); return n <= pt.progression.motes; })());
      if (style === 'collector' && can >= 0 && A.shrine !== can) { if (m.sel !== can) tap(m.sel < can ? K.down : K.up); else { tap(K.enter); A.shrine = can; } }
      else { A.shrine = -1; tap(K.pause); }
    } else tap(K.pause);
  }
  requestAnimationFrame(frame);
})();
