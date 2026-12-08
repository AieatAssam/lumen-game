// Synthesised generative ambient score (Web Audio API, no audio files).
// Drone and wind bed, sparse soft tones from D minor through a generated reverb, voices added as Luminance rises.
// The AudioContext is created on the first user gesture (browsers block autoplay), see start().

export interface Settings { music: number; effects: number }
const SETTINGS_KEY = 'lumen.settings';

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { music: clamp01(s.music ?? 0.6), effects: clamp01(s.effects ?? 0.6) };
  } catch { return { music: 0.6, effects: 0.6 }; }
}
export function saveSettings(s: Settings): void { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); }
const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

const D2 = 73.42;
/** D minor pentatonic-leaning set: D F G A C, plus Bb for colour. Semitones above D. */
const SCALE = [0, 3, 5, 7, 10, 12, 15, 17];
const midi = (semi: number, octave: number) => D2 * Math.pow(2, (octave - 2) + semi / 12);

export class Music {
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private musicBus!: GainNode;
  private fx!: GainNode;
  private voiceGains: { thr: number; gain: GainNode; level: number }[] = [];
  private analyser!: AnalyserNode;
  private noteTimer = 0;
  private lum = 0;
  private settings: Settings = loadSettings();

  /** The effects bus for one-shot sounds (sfx.ts), or null before the first user gesture. */
  effectsBus(): { ctx: AudioContext; out: AudioNode } | null { return this.ctx ? { ctx: this.ctx, out: this.fx } : null; }

  /** Call from a user gesture (pointer, key or touch). Idempotent. */
  start(): void {
    if (this.ctx) { void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    this.analyser = ctx.createAnalyser();
    this.analyser.fftSize = 2048;
    this.master.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this.musicBus = ctx.createGain();
    this.musicBus.gain.value = this.settings.music;
    this.musicBus.connect(this.master);
    this.fx = ctx.createGain();
    this.fx.gain.value = this.settings.effects;
    this.fx.connect(this.master);

    // Generated room: decaying stereo noise, independent per channel.
    const ir = ctx.createBuffer(2, Math.round(ctx.sampleRate * 7), ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, 3.2);
    }
    const verb = ctx.createConvolver();
    verb.buffer = ir;
    const verbSend = ctx.createGain();
    verbSend.gain.value = 0.7;
    this.musicBus.connect(verb);
    verb.connect(verbSend);
    verbSend.connect(this.master);

    this.buildBed(ctx, verb);
    this.scheduleNote();
    this.setLuminance(this.lum);
  }

  private buildBed(ctx: AudioContext, verb: ConvolverNode): void {
    // Drone: two detuned saws through a dark low-pass, with a very slow detune drift.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 180; lp.Q.value = 0.7;
    lp.connect(this.musicBus);
    const drift = ctx.createOscillator(); drift.frequency.value = 0.031;
    const driftAmt = ctx.createGain(); driftAmt.gain.value = 9;
    drift.connect(driftAmt);
    for (const [f, a] of [[D2, 0.09], [D2 * 1.5, 0.05]] as const) {
      const o = ctx.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f;
      driftAmt.connect(o.detune);
      const g = ctx.createGain(); g.gain.value = a;
      o.connect(g); g.connect(lp); o.start();
    }
    drift.start();

    // Wind: looped noise through a band-pass whose centre breathes slowly.
    const noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 4, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < nd.length; i++) nd[i] = Math.random() * 2 - 1;
    const wind = ctx.createBufferSource(); wind.buffer = noiseBuf; wind.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 420; bp.Q.value = 0.9;
    const lfo = ctx.createOscillator(); lfo.frequency.value = 0.067;
    const lfoAmt = ctx.createGain(); lfoAmt.gain.value = 160;
    lfo.connect(lfoAmt); lfoAmt.connect(bp.frequency);
    const wg = ctx.createGain(); wg.gain.value = 0.05;
    wind.connect(bp); bp.connect(wg); wg.connect(this.musicBus); wg.connect(verb);
    wind.start(); lfo.start();

    // Voices added as Luminance rises: each fades in over its threshold band.
    const voice = (thr: number, type: OscillatorType, f: number, level: number) => {
      const g = ctx.createGain(); g.gain.value = 0;
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      o.connect(g); g.connect(this.musicBus); g.connect(verb); o.start();
      this.voiceGains.push({ thr, gain: g, level });
    };
    voice(0.2, 'sine', midi(0, 3), 0.05);   // D3 octave shimmer
    voice(0.2, 'sine', midi(7, 3), 0.03);   // A3
    voice(0.45, 'triangle', midi(3, 4), 0.03); // F4
    voice(0.7, 'sine', midi(10, 4), 0.025);  // C5 bright
  }

  /** Scheduled soft tones: sparse, long, reverberant. Rarer when the world is dark. */
  private scheduleNote(): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const pick = SCALE[Math.floor(Math.random() * SCALE.length)];
    const oct = 3 + Math.floor(Math.random() * 2);
    const o = ctx.createOscillator();
    o.type = Math.random() < 0.5 ? 'sine' : 'triangle';
    o.frequency.value = midi(pick, oct);
    const g = ctx.createGain();
    const peak = 0.035 + 0.03 * this.lum;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 2.5);
    g.gain.setTargetAtTime(0, t + 2.5, 3.5);
    o.connect(g); g.connect(this.musicBus);
    o.start(t); o.stop(t + 12);
    // Next note: 3 to 7 seconds, longer as Luminance rises the world is no less quiet, just less empty.
    this.noteTimer = window.setTimeout(() => this.scheduleNote(), (3 + Math.random() * 4) * 1000);
  }

  /** Luminance 0..1 adds voices and brightens the tones. */
  setLuminance(l: number): void {
    this.lum = clamp01(l);
    if (!this.ctx) return;
    for (const v of this.voiceGains) {
      const on = clamp01((this.lum - v.thr) / 0.2);
      v.gain.gain.setTargetAtTime(on * v.level, this.ctx.currentTime, 1.2);
    }
  }

  setSettings(s: Settings): void {
    this.settings = { music: clamp01(s.music), effects: clamp01(s.effects) };
    saveSettings(this.settings);
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.musicBus.gain.setTargetAtTime(this.settings.music, t, 0.05);
    this.fx.gain.setTargetAtTime(this.settings.effects, t, 0.05);
  }
  getSettings(): Settings { return { ...this.settings }; }

  /** Short soft blip through the effects bus (menu focus and select). */
  tick(): void {
    if (!this.ctx || this.settings.effects <= 0) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(midi(7, 5), t); o.frequency.exponentialRampToValueAtTime(midi(7, 4), t + 0.08);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.005); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
    o.connect(g); g.connect(this.fx); o.start(t); o.stop(t + 0.15);
  }

  /** Output level for checks: RMS of the master bus over the last ~46 ms. 0 when not started. */
  rms(): number {
    if (!this.ctx) return 0;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let s = 0;
    for (const v of buf) s += v * v;
    return Math.sqrt(s / buf.length);
  }
  get state(): string { return this.ctx?.state ?? 'none'; }
}
