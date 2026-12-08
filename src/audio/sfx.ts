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
