// One-shot effects, synthesised with Web Audio and routed through the effects gain. No audio files.
// Each function takes the bus from Music.effectsBus(). Quiet by design: the score stays under them.
export interface Bus { ctx: AudioContext; out: AudioNode }

const noise = (ctx: AudioContext, sec: number): AudioBuffer => {
  const b = ctx.createBuffer(1, Math.max(1, Math.round(ctx.sampleRate * sec)), ctx.sampleRate);
  const d = b.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return b;
};

/** Gain envelope: fast attack, exponential decay to silence over `dur` seconds. */
function env(o: Bus, t: number, peak: number, dur: number): GainNode {
  const g = o.ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  g.connect(o.out);
  return g;
}

/** Sweeping filtered noise: the swing of a light pulse. */
export function sfxAttack(o: Bus, t = o.ctx.currentTime): void {
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.2);
  const bp = o.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.4;
  bp.frequency.setValueAtTime(1400, t); bp.frequency.exponentialRampToValueAtTime(380, t + 0.16);
  src.connect(bp); bp.connect(env(o, t, 0.5, 0.18));
  src.start(t); src.stop(t + 0.2);
}

/** Short low thump with a click: the blow landing. */
export function sfxHit(o: Bus, t = o.ctx.currentTime): void {
  const osc = o.ctx.createOscillator(); osc.type = 'sine';
  osc.frequency.setValueAtTime(170, t); osc.frequency.exponentialRampToValueAtTime(55, t + 0.12);
  osc.connect(env(o, t, 0.8, 0.16)); osc.start(t); osc.stop(t + 0.17);
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.03);
  const hp = o.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2000;
  src.connect(hp); hp.connect(env(o, t, 0.4, 0.03)); src.start(t); src.stop(t + 0.03);
}

/** Crumbling noise and a falling sparkle: a crawler breaking into ash. */
export function sfxEnemyDeath(o: Bus, t = o.ctx.currentTime): void {
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.7);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(900, t);
  lp.frequency.exponentialRampToValueAtTime(120, t + 0.6);
  src.connect(lp); lp.connect(env(o, t, 0.6, 0.65)); src.start(t); src.stop(t + 0.7);
  const osc = o.ctx.createOscillator(); osc.type = 'triangle';
  osc.frequency.setValueAtTime(1500, t); osc.frequency.exponentialRampToValueAtTime(320, t + 0.5);
  osc.connect(env(o, t, 0.15, 0.55)); osc.start(t); osc.stop(t + 0.56);
}

/** Low, falling saw with a dark filter: the figure is struck. */
export function sfxPlayerHurt(o: Bus, t = o.ctx.currentTime): void {
  const osc = o.ctx.createOscillator(); osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(240, t); osc.frequency.exponentialRampToValueAtTime(90, t + 0.35);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 700;
  osc.connect(lp); lp.connect(env(o, t, 0.4, 0.4)); osc.start(t); osc.stop(t + 0.42);
}

/** Rising air rush: the dash streak. */
export function sfxDash(o: Bus, t = o.ctx.currentTime): void {
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.4);
  const bp = o.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
  bp.frequency.setValueAtTime(200, t); bp.frequency.exponentialRampToValueAtTime(2200, t + 0.3);
  src.connect(bp); bp.connect(env(o, t, 0.45, 0.38)); src.start(t); src.stop(t + 0.4);
}

/** Soft two-note chime: a light mote collected. */
export function sfxMote(o: Bus, t = o.ctx.currentTime): void {
  for (const [f, dt] of [[1318.5, 0], [1975.5, 0.07]] as const) {
    const osc = o.ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = f;
    osc.connect(env(o, t + dt, 0.12, 0.5)); osc.start(t + dt); osc.stop(t + dt + 0.55);
  }
}

/** Arc: a crackling high-passed noise burst over a falling buzz, one crack per bolt (n). */
export function sfxArc(o: Bus, n: number, t = o.ctx.currentTime): void {
  const osc = o.ctx.createOscillator(); osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(420, t); osc.frequency.exponentialRampToValueAtTime(60, t + 0.3);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2400;
  osc.connect(lp); lp.connect(env(o, t, 0.22, 0.32)); osc.start(t); osc.stop(t + 0.33);
  for (let i = 0; i < Math.min(6, n); i++) {
    const ti = t + i * 0.028 + Math.random() * 0.012;
    const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.06);
    const hp = o.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2600 + Math.random() * 2000;
    src.connect(hp); hp.connect(env(o, ti, 0.5, 0.05 + Math.random() * 0.04)); src.start(ti); src.stop(ti + 0.1);
  }
}

/** Gravity Well opening: a sub tone sinking while reversed noise rushes inward over the hold. */
export function sfxWellCast(o: Bus, hold: number, t = o.ctx.currentTime): void {
  const osc = o.ctx.createOscillator(); osc.type = 'sine';
  osc.frequency.setValueAtTime(110, t); osc.frequency.exponentialRampToValueAtTime(38, t + hold);
  const g = o.ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + hold * 0.8); g.gain.exponentialRampToValueAtTime(0.0001, t + hold + 0.05);
  osc.connect(g); g.connect(o.out); osc.start(t); osc.stop(t + hold + 0.1);
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, hold);
  const bp = o.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 2;
  bp.frequency.setValueAtTime(4000, t); bp.frequency.exponentialRampToValueAtTime(220, t + hold);
  const gn = o.ctx.createGain(); gn.gain.setValueAtTime(0.0001, t); gn.gain.exponentialRampToValueAtTime(0.18, t + hold * 0.9); gn.gain.exponentialRampToValueAtTime(0.0001, t + hold);
  src.connect(bp); bp.connect(gn); gn.connect(o.out); src.start(t); src.stop(t + hold);
}

/** Gravity Well detonation: a low boom, a noise crack, and a scatter of crystal tones. */
export function sfxWellBoom(o: Bus, t = o.ctx.currentTime): void {
  const osc = o.ctx.createOscillator(); osc.type = 'sine';
  osc.frequency.setValueAtTime(90, t); osc.frequency.exponentialRampToValueAtTime(28, t + 0.9);
  osc.connect(env(o, t, 0.7, 1.0)); osc.start(t); osc.stop(t + 1.0);
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.5);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(6000, t); lp.frequency.exponentialRampToValueAtTime(300, t + 0.5);
  src.connect(lp); lp.connect(env(o, t, 0.4, 0.5)); src.start(t); src.stop(t + 0.5);
  for (let i = 0; i < 7; i++) {
    const ti = t + 0.03 + i * 0.045 + Math.random() * 0.03, c = o.ctx.createOscillator(); c.type = 'triangle';
    c.frequency.value = [1568, 1760, 2093, 2349, 2637, 3136, 3520][i] * (1 + (Math.random() - 0.5) * 0.01);
    c.connect(env(o, ti, 0.05, 0.9 + Math.random() * 0.8)); c.start(ti); c.stop(ti + 1.8);
  }
}

/** Time Dilation: onset, a tape-stop fall (a tone and a noise sweep sliding down, a deep heartbeat thud); release, the
 * same rising back. */
export function sfxDilate(o: Bus, start: boolean, t = o.ctx.currentTime): void {
  const [f0, f1, d] = start ? [520, 70, 0.55] : [90, 420, 0.35];
  const osc = o.ctx.createOscillator(); osc.type = 'triangle';
  osc.frequency.setValueAtTime(f0, t); osc.frequency.exponentialRampToValueAtTime(f1, t + d);
  osc.connect(env(o, t, 0.25, d + 0.1)); osc.start(t); osc.stop(t + d + 0.15);
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, d);
  const bp = o.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 3;
  bp.frequency.setValueAtTime(f0 * 8, t); bp.frequency.exponentialRampToValueAtTime(f1 * 8, t + d);
  src.connect(bp); bp.connect(env(o, t, 0.2, d)); src.start(t); src.stop(t + d);
  if (start) { const k = o.ctx.createOscillator(); k.type = 'sine'; k.frequency.setValueAtTime(60, t + 0.05); k.frequency.exponentialRampToValueAtTime(32, t + 0.4); k.connect(env(o, t + 0.05, 0.5, 0.4)); k.start(t + 0.05); k.stop(t + 0.5); }
}

/** Nova: the gather, a rising shimmer over the charge time (returns a stop for a release short of full); the burst, a
 * sub-bass drop under a white noise blast and a bright major chord ringing out. */
export function sfxNovaCharge(o: Bus, dur: number, t = o.ctx.currentTime): () => void {
  const osc = o.ctx.createOscillator(); osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(110, t); osc.frequency.exponentialRampToValueAtTime(880, t + dur);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(300, t); lp.frequency.exponentialRampToValueAtTime(5000, t + dur);
  const g = o.ctx.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(0.12, t + dur);
  osc.connect(lp); lp.connect(g); g.connect(o.out); osc.start(t); osc.stop(t + dur + 4);
  return () => { const n = o.ctx.currentTime; g.gain.cancelScheduledValues(n); g.gain.setValueAtTime(g.gain.value, n); g.gain.linearRampToValueAtTime(0, n + 0.08); osc.stop(n + 0.1); };
}
export function sfxNova(o: Bus, t = o.ctx.currentTime): void {
  const sub = o.ctx.createOscillator(); sub.type = 'sine';
  sub.frequency.setValueAtTime(70, t); sub.frequency.exponentialRampToValueAtTime(22, t + 1.6);
  sub.connect(env(o, t, 0.9, 1.6)); sub.start(t); sub.stop(t + 1.7);
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 1.2);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(12000, t); lp.frequency.exponentialRampToValueAtTime(200, t + 1.2);
  src.connect(lp); lp.connect(env(o, t, 0.5, 1.2)); src.start(t); src.stop(t + 1.2);
  for (const [i, f] of [440, 554.4, 659.3, 880, 1108.7, 1318.5].entries()) {
    const c = o.ctx.createOscillator(); c.type = 'triangle'; c.frequency.value = f;
    c.connect(env(o, t + i * 0.02, 0.07, 2.5)); c.start(t + i * 0.02); c.stop(t + 2.6);
  }
}

/** The Heart's flare: a roaring swell of filtered noise and a falling growl as the walls of fire roll out. */
export function sfxFlare(o: Bus, t = o.ctx.currentTime): void {
  const src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 1.6);
  const bp = o.ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.2; bp.frequency.setValueAtTime(300, t); bp.frequency.exponentialRampToValueAtTime(1800, t + 0.3); bp.frequency.exponentialRampToValueAtTime(200, t + 1.6);
  src.connect(bp); bp.connect(env(o, t, 0.5, 1.6)); src.start(t); src.stop(t + 1.6);
  const g = o.ctx.createOscillator(); g.type = 'sawtooth'; g.frequency.setValueAtTime(110, t); g.frequency.exponentialRampToValueAtTime(40, t + 1.2);
  const lp = o.ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400;
  g.connect(lp); lp.connect(env(o, t, 0.25, 1.2)); g.start(t); g.stop(t + 1.3);
}
/** Cinders striking the floor: a hiss and crackle per mark. */
export function sfxCinders(o: Bus, n: number, t = o.ctx.currentTime): void {
  for (let i = 0; i < n; i++) {
    const ti = t + i * 0.04, src = o.ctx.createBufferSource(); src.buffer = noise(o.ctx, 0.5);
    const hp = o.ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500 + i * 400;
    src.connect(hp); hp.connect(env(o, ti, 0.18, 0.5)); src.start(ti); src.stop(ti + 0.5);
  }
}
/** Light poured into the Heart: a bell that climbs with how full it is. */
export function sfxPour(o: Bus, fill: number, t = o.ctx.currentTime): void {
  const f = 294 * Math.pow(2, fill * 2);
  for (const [k, a] of [[1, 0.12], [2, 0.05], [3.01, 0.03]] as const) { const c = o.ctx.createOscillator(); c.frequency.value = f * k; c.connect(env(o, t, a, 1.2)); c.start(t); c.stop(t + 1.3); }
}
