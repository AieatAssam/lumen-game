// Synthesised generative ambient score (Web Audio API, no audio files).
// Drone and wind bed, sparse soft tones from D minor (A phrygian in the city, C lydian with cave resonance, drips and
// crystal tones in the caverns) through a generated reverb, voices added as Luminance rises.
// The AudioContext is created on the first user gesture (browsers block autoplay), see start().

export interface Settings { music: number; effects: number }
const SETTINGS_KEY = 'lumen.settings';

export function loadSettings(): Settings {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { music: clamp01(s.music ?? 0.6), effects: clamp01(s.effects ?? 0.6) };
  } catch { return { music: 0.6, effects: 0.6 }; }
}
export function saveSettings(s: Settings): void { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* full or blocked: the setting still applies in memory */ } }
const clamp01 = (v: number) => Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));

const D2 = 73.42;
/** D minor pentatonic-leaning set: D F G A C, plus Bb for colour. Semitones above D. */
const SCALE = [0, 3, 5, 7, 10, 12, 15, 17];
const CITY_SCALE = [-5, -4, 0, 2, 7, 8, 12]; // A phrygian over the A1 drone: colder, closer
const CORE_SCALE = [0, 2, 4, 7, 9, 12, 14, 16]; // D major pentatonic over a D1 hum: the warmest of the five, resolving
const PEAK_SCALE = [-5, -3, -2, 0, 2, 3, 7, 9]; // A aeolian over an A1 drone: open, cold, the ninth up top
const CAVE_SCALE = [-2, 0, 2, 4, 5, 9, 10, 14]; // C lydian over a C2 drone: suspended, glassy, the raised fourth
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
  /** The drowned city: a rain-and-water bed, a sodium hum, drips, and the score moved to its own key and modes. */
  constructor(private biome: 'forest' | 'city' | 'caverns' | 'peaks' | 'core' = 'forest') {}
  /** Bumped on every rebuild: the old bed's self-rescheduling loops (drips, pops, rings) see it and stop. */
  private gen = 0;
  private built = false;
  /** A biome change in the same document: the same AudioContext (and the activation that started it) carries on; the
   * old bed and score stop and the new biome's are built on it (at once if it runs, else when it starts running). */
  setBiome(b: 'forest' | 'city' | 'caverns' | 'peaks' | 'core'): void {
    if (b === this.biome) return;
    this.biome = b;
    if (!this.ctx || !this.built) return;
    this.gen++; window.clearTimeout(this.noteTimer);
    for (const n of this.live) { try { n.stop(); } catch { /* not started */ } }
    this.live.clear();
    this.voiceGains = []; this.heartHum = undefined; this.gale = undefined;
    this.built = false;
    if (this.ctx.state === 'running') this.build(this.ctx);
  }
  private get city(): boolean { return this.biome === 'city'; }
  private get caves(): boolean { return this.biome === 'caverns'; }
  private get peaks(): boolean { return this.biome === 'peaks'; }
  private get core(): boolean { return this.biome === 'core'; }
  private heartHum?: { o: OscillatorNode; g: GainNode };
  private verb?: AudioNode; // the music bus's send into the room
  private noise?: AudioBuffer;
  private gale?: { gain: GainNode; bp: BiquadFilterNode[] };

  /** The effects bus for one-shot sounds (sfx.ts), or null before the first user gesture. */
  // Null unless the clock runs: a one-shot made while suspended would wait and fire with every other on resume (a
  // backlog of hits at once), so it is dropped, as the score's scheduler skips notes then.
  effectsBus(): { ctx: AudioContext; out: AudioNode } | null { return this.ctx?.state === 'running' ? { ctx: this.ctx, out: this.fx } : null; }

  /** Call from a user gesture (pointer, key or touch). Idempotent. */
  start(): void {
    // A second try with no activation yet cannot succeed where the browser reports activation (it only logs a warning).
    if (this.ctx) { if (navigator.userActivation?.hasBeenActive !== false || this.ctx.state === 'running') void this.ctx.resume(); return; }
    const ctx = new AudioContext();
    this.ctx = ctx;
    void ctx.resume(); // created inside the gesture, but some browsers still start it suspended
    // Time Dilation pitches the world down: every oscillator and buffer source made on this context (bed, notes and
    // one-shots alike) is tracked while it plays, so setTimeScale reaches them all.
    // Every source on this context is made here and started through here: the one gate for the whole game's sound.
    // While the clock is stopped a start is dropped (not queued), so nothing piles up to fire at once on resume.
    const mkO = ctx.createOscillator.bind(ctx), mkB = ctx.createBufferSource.bind(ctx);
    const track = <T extends OscillatorNode | AudioBufferSourceNode>(n: T): T => {
      const st = n.start.bind(n), sp = n.stop.bind(n);
      n.start = (...a: Parameters<T['start']>) => { if (ctx.state !== 'running') return; this.live.add(n); n.addEventListener('ended', () => this.live.delete(n)); (st as (...x: unknown[]) => void)(...a); };
      n.stop = (...a: Parameters<T['stop']>) => { if (this.live.has(n)) (sp as (...x: unknown[]) => void)(...a); };
      if (this.cents) n.detune.value = this.cents;
      return n;
    };
    ctx.createOscillator = () => track(mkO());
    ctx.createBufferSource = () => track(mkB());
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
    verbSend.gain.value = 0.7 * Math.max(this.settings.music, this.settings.effects); // the room's tail goes silent with both buses
    this.verbOut = verbSend;
    this.musicBus.connect(verb);
    verb.connect(verbSend);
    verbSend.connect(this.master);

    // Every source that feeds the room goes through its bus's send, set to that bus's volume: at 0 % nothing reaches
    // the room (or the output) from that bus, wind, gale and thunder included.
    this.musicSend = ctx.createGain(); this.musicSend.gain.value = this.settings.music; this.musicSend.connect(verb);
    this.fxSend = ctx.createGain(); this.fxSend.gain.value = this.settings.effects; this.fxSend.connect(verb);
    this.verbNode = this.musicSend;
    // The bed and score are built only on a running clock (a bed started while suspended would be dropped by the gate).
    ctx.addEventListener('statechange', () => { if (ctx.state === 'running' && !this.built) this.build(ctx); });
    if (ctx.state === 'running') this.build(ctx);
  }

  private verbNode!: AudioNode;
  private musicSend!: GainNode; private fxSend!: GainNode; private verbOut!: GainNode;
  private build(ctx: AudioContext): void {
    this.built = true;
    this.buildBed(ctx, this.verbNode);
    this.scheduleNote();
    this.setLuminance(this.lum);
  }

  private buildBed(ctx: AudioContext, verb: AudioNode): void {
    const gen = this.gen; // a later rebuild retires this bed's loops
    // Drone: two detuned saws through a dark low-pass, with a very slow detune drift.
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass'; lp.frequency.value = 180; lp.Q.value = 0.7;
    lp.connect(this.musicBus);
    const drift = ctx.createOscillator(); drift.frequency.value = 0.031;
    const driftAmt = ctx.createGain(); driftAmt.gain.value = 9;
    drift.connect(driftAmt);
    const root = this.city ? D2 * 0.75 : this.caves ? D2 * Math.pow(2, -2 / 12) : this.peaks ? D2 * Math.pow(2, -5 / 12) : this.core ? D2 / 2 : D2; // the core an octave under (D1) // the peaks' a fourth under (A1) // the city's drone a fourth below (A1); the caverns' a tone below (C2)
    for (const [f, a] of [[root, 0.09], [root * 1.5, 0.05]] as const) {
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
    if (this.city) {
      // Rain: bright hiss on the roofs and a low wash of moving water, both from the same looped noise.
      const rain = ctx.createBufferSource(); rain.buffer = noiseBuf; rain.loop = true; rain.playbackRate.value = 1.37;
      const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 3200;
      const rg = ctx.createGain(); rg.gain.value = 0.035;
      rain.connect(hp); hp.connect(rg); rg.connect(this.musicBus);
      const wash = ctx.createBufferSource(); wash.buffer = noiseBuf; wash.loop = true; wash.playbackRate.value = 0.6;
      const lpw = ctx.createBiquadFilter(); lpw.type = 'lowpass'; lpw.frequency.value = 260;
      const wgw = ctx.createGain(); wgw.gain.value = 0.09;
      wash.connect(lpw); lpw.connect(wgw); wgw.connect(this.musicBus);
      rain.start(); wash.start();
      // Sodium lamps: a faint mains hum with its buzzing harmonic.
      for (const [f, a] of [[100, 0.006], [200, 0.003], [300, 0.0015]] as const) {
        const o = ctx.createOscillator(); o.frequency.value = f; const g = ctx.createGain(); g.gain.value = a;
        o.connect(g); g.connect(this.musicBus); o.start();
      }
      const drip = () => { // drips off ledges into puddles
        if (this.gen !== gen) return; if (ctx.state !== 'running') { window.setTimeout(drip, 1000); return; } // a suspended clock: schedule nothing against it
        if (!this.ctx || this.gen !== gen) return;
        const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.setValueAtTime(900 + Math.random() * 1400, t); o.frequency.exponentialRampToValueAtTime(300 + Math.random() * 300, t + 0.08);
        g.gain.setValueAtTime(0.02 + Math.random() * 0.03, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
        o.connect(g); g.connect(this.musicBus); g.connect(verb); o.start(t); o.stop(t + 0.16);
        window.setTimeout(drip, 120 + Math.random() * 1600);
      };
      drip();
    }

    this.verb = verb; this.noise = noiseBuf;
    if (this.peaks) {
      // The gale: the open-air wind louder and brighter, plus two whistling resonances (wind over rock and cable) that
      // wander in pitch; setGust swells the whole gale and pushes the whistles up when a gust blows.
      wg.gain.value = 0.08; bp.frequency.value = 650; lfoAmt.gain.value = 300;
      const howl = ctx.createGain(); howl.gain.value = 0.7; howl.connect(this.musicBus); howl.connect(verb);
      const bps: BiquadFilterNode[] = [];
      for (const [f, q, a, r] of [[740, 22, 0.35, 0.043], [1310, 30, 0.18, 0.061], [310, 9, 0.5, 0.027]] as const) {
        const b = ctx.createBiquadFilter(); b.type = 'bandpass'; b.frequency.value = f; b.Q.value = q;
        const m = ctx.createOscillator(); m.frequency.value = r; const ma = ctx.createGain(); ma.gain.value = f * 0.12;
        m.connect(ma); ma.connect(b.frequency); m.start();
        const g = ctx.createGain(); g.gain.value = a;
        wind.connect(b); b.connect(g); g.connect(howl); bps.push(b);
      }
      this.gale = { gain: howl, bp: bps };
    }
    if (this.core) {
      // The core: a deep hum (D1 and its octave, beating slowly against a detuned twin), a molten rumble that swells and
      // ebbs, and the pop of gas breaking through the lava.
      wg.gain.value = 0.02;
      for (const [f, a] of [[D2 / 2, 0.11], [D2 / 2 + 0.35, 0.08], [D2, 0.05]] as const) {
        const o = ctx.createOscillator(); o.frequency.value = f; const g = ctx.createGain(); g.gain.value = a;
        o.connect(g); g.connect(this.musicBus); o.start();
      }
      const rumble = ctx.createBufferSource(); rumble.buffer = noiseBuf; rumble.loop = true; rumble.playbackRate.value = 0.3;
      const lpr = ctx.createBiquadFilter(); lpr.type = 'lowpass'; lpr.frequency.value = 90;
      const rgn = ctx.createGain(); rgn.gain.value = 0.16;
      const sw = ctx.createOscillator(); sw.frequency.value = 0.09; const swa = ctx.createGain(); swa.gain.value = 0.08;
      sw.connect(swa); swa.connect(rgn.gain); sw.start();
      rumble.connect(lpr); lpr.connect(rgn); rgn.connect(this.musicBus); rumble.start();
      const pop = () => {
        if (this.gen !== gen) return; if (ctx.state !== 'running') { window.setTimeout(pop, 1000); return; } // a suspended clock: schedule nothing against it
        if (!this.ctx || this.gen !== gen) return;
        const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.setValueAtTime(60 + Math.random() * 90, t); o.frequency.exponentialRampToValueAtTime(30, t + 0.25);
        g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.06 + Math.random() * 0.06, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
        o.connect(g); g.connect(this.musicBus); g.connect(verb); o.start(t); o.stop(t + 0.32);
        window.setTimeout(pop, 300 + Math.random() * 2500);
      };
      pop();
      // The heart's own voice: silent until it wakes, rising with the light poured into it (setHeart).
      const ho = ctx.createOscillator(); ho.type = 'triangle'; ho.frequency.value = D2; const hg = ctx.createGain(); hg.gain.value = 0;
      ho.connect(hg); hg.connect(this.musicBus); hg.connect(verb); ho.start();
      this.heartHum = { o: ho, g: hg };
    }
    if (this.caves) {
      // Resonance: the wind through two narrow cave modes that wander slowly, and a deep rumble under everything.
      for (const [f, q, a, r] of [[112, 28, 0.5, 0.021], [237, 34, 0.35, 0.017], [530, 40, 0.18, 0.029]] as const) {
        const bpr = ctx.createBiquadFilter(); bpr.type = 'bandpass'; bpr.frequency.value = f; bpr.Q.value = q;
        const m = ctx.createOscillator(); m.frequency.value = r; const ma = ctx.createGain(); ma.gain.value = f * 0.06;
        m.connect(ma); ma.connect(bpr.frequency); m.start();
        const g = ctx.createGain(); g.gain.value = a;
        wind.connect(bpr); bpr.connect(g); g.connect(this.musicBus); g.connect(verb);
      }
      const rumble = ctx.createBufferSource(); rumble.buffer = noiseBuf; rumble.loop = true; rumble.playbackRate.value = 0.35;
      const lpr = ctx.createBiquadFilter(); lpr.type = 'lowpass'; lpr.frequency.value = 70;
      const rgn = ctx.createGain(); rgn.gain.value = 0.12;
      rumble.connect(lpr); lpr.connect(rgn); rgn.connect(this.musicBus); rumble.start();
      wg.gain.value = 0.025; // less open-air wind
      // Drips into still pools, far apart, each with a long tail in the vault.
      const drip = () => {
        if (this.gen !== gen) return; if (ctx.state !== 'running') { window.setTimeout(drip, 1000); return; } // a suspended clock: schedule nothing against it
        if (!this.ctx || this.gen !== gen) return;
        const t = ctx.currentTime, o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.setValueAtTime(1400 + Math.random() * 1800, t); o.frequency.exponentialRampToValueAtTime(500 + Math.random() * 400, t + 0.06);
        g.gain.setValueAtTime(0.015 + Math.random() * 0.03, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
        o.connect(g); g.connect(verb); g.connect(this.musicBus); o.start(t); o.stop(t + 0.13);
        window.setTimeout(drip, 500 + Math.random() * 3500);
      };
      drip();
      // Crystal tones: struck-glass partials (inharmonic), from the scale, more often as the caverns wake.
      const ring = () => {
        if (this.gen !== gen) return; if (ctx.state !== 'running') { window.setTimeout(ring, 1000); return; } // a suspended clock: schedule nothing against it
        if (!this.ctx || this.gen !== gen) return;
        const t = ctx.currentTime, f = midi(CAVE_SCALE[Math.floor(Math.random() * CAVE_SCALE.length)], 5 + Math.floor(Math.random() * 2));
        for (const [k, a, d] of [[1, 0.02, 4], [2.76, 0.008, 2.2], [5.4, 0.004, 1.1]] as const) {
          const o = ctx.createOscillator(); o.frequency.value = f * k; const g = ctx.createGain();
          g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(a * (0.5 + this.lum), t + 0.004); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
          o.connect(g); g.connect(verb); g.connect(this.musicBus); o.start(t); o.stop(t + d + 0.05);
        }
        window.setTimeout(ring, (2 + Math.random() * 6) * 1000 * (1.3 - 0.8 * this.lum));
      };
      window.setTimeout(ring, 1500);
    }

    // Voices added as Luminance rises: each fades in over its threshold band.
    const voice = (thr: number, type: OscillatorType, f: number, level: number) => {
      const g = ctx.createGain(); g.gain.value = 0;
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
      o.connect(g); g.connect(this.musicBus); g.connect(verb); o.start();
      this.voiceGains.push({ thr, gain: g, level });
    };
    if (this.core) { // the core's layers, the fullest: D major built up to a ninth chord with a shimmer above
      voice(0.1, 'sine', midi(0, 2), 0.06);      // D2
      voice(0.25, 'sine', midi(7, 2), 0.04);     // A2
      voice(0.4, 'triangle', midi(4, 3), 0.03);  // F#3, the major third
      voice(0.55, 'sine', midi(0, 4), 0.025);    // D4
      voice(0.7, 'triangle', midi(2, 4), 0.022); // E4, the ninth
      voice(0.82, 'sine', midi(9, 4), 0.02);     // B4, the sixth
      voice(0.92, 'sine', midi(4, 5), 0.014);    // F#5 shimmer
    } else if (this.peaks) { // the peaks' layers: open fifths over A, then the ninth and the minor seventh, a high glint
      voice(0.12, 'sine', midi(-5, 3), 0.05);    // A2
      voice(0.3, 'sine', midi(2, 3), 0.032);     // E3
      voice(0.5, 'triangle', midi(9, 3), 0.024); // B3, the ninth
      voice(0.7, 'sine', midi(5, 4), 0.02);      // G4, the minor seventh
      voice(0.88, 'sine', midi(2, 5), 0.013);    // E5 glint
    } else if (this.caves) { // the caverns' layers: a lydian chord built up as the crystals wake
      voice(0.15, 'sine', midi(-2, 3), 0.05);    // C3
      voice(0.3, 'sine', midi(5, 3), 0.03);      // G3
      voice(0.5, 'triangle', midi(2, 4), 0.025); // E4
      voice(0.7, 'sine', midi(4, 4), 0.022);     // F#4, the raised fourth
      voice(0.88, 'sine', midi(9, 5), 0.014);    // B5 glint
    } else {
      voice(0.2, 'sine', midi(0, 3), 0.05);   // D3 octave shimmer
      voice(0.2, 'sine', midi(7, 3), 0.03);   // A3
      voice(0.45, 'triangle', midi(3, 4), 0.03); // F4
      voice(0.7, 'sine', midi(10, 4), 0.025);  // C5 bright
    }
  }

  /** Scheduled soft tones: sparse, long, reverberant. Rarer when the world is dark. */
  private scheduleNote(): void {
    if (this.ctx && this.ctx.state !== 'running') { this.noteTimer = window.setTimeout(() => this.scheduleNote(), 1000); return; }
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const scale = this.city ? CITY_SCALE : this.caves ? CAVE_SCALE : this.peaks ? PEAK_SCALE : this.core ? CORE_SCALE : SCALE;
    const pick = scale[Math.floor(Math.random() * scale.length)];
    const oct = 3 + Math.floor(Math.random() * 2);
    const o = ctx.createOscillator();
    o.type = this.city ? (Math.random() < 0.7 ? 'sine' : 'square') : this.caves ? 'sine' : Math.random() < 0.5 ? 'sine' : 'triangle';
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

  /** The core's heart: its voice sounds while it is engaged and climbs an octave as it fills (0..1). */
  setHeart(on: boolean, fill: number): void {
    if (!this.ctx || !this.heartHum) return;
    const t = this.ctx.currentTime;
    this.heartHum.g.gain.setTargetAtTime(on ? 0.03 + 0.05 * fill : 0, t, 0.4);
    this.heartHum.o.frequency.setTargetAtTime(D2 * Math.pow(2, fill), t, 0.3);
  }

  /** The ending: a suspended chord over D that swells, then resolves to the major (4th to 3rd, 9th to the octave). */
  resolve(): void {
    if (!this.ctx) return;
    const ctx = this.ctx, t = ctx.currentTime;
    const play = (n: number, oct: number, a: number, t0: number, t1: number) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = midi(n, oct); const g = ctx.createGain();
      g.gain.setValueAtTime(0, t + t0); g.gain.linearRampToValueAtTime(a, t + t0 + 2); g.gain.setValueAtTime(a, t + t1 - 1.5); g.gain.linearRampToValueAtTime(0, t + t1);
      o.connect(g); g.connect(this.musicBus); if (this.verb) g.connect(this.verb); o.start(t + t0); o.stop(t + t1 + 0.1);
    };
    for (const [n, o] of [[0, 2], [7, 2], [0, 3], [7, 3]] as const) play(n, o, 0.06, 0, 22); // D and A throughout
    play(5, 3, 0.05, 0, 7); play(4, 3, 0.05, 6.5, 22);  // G to F#: the suspension resolves
    play(2, 5, 0.025, 0, 7); play(0, 5, 0.025, 6.5, 22); // E to D above
    play(4, 5, 0.018, 8, 22); play(9, 5, 0.012, 10, 22); // then F# and B shimmering over it
  }

  /** Storm peaks: the gale swells with a gust (0..1). */
  setGust(k: number): void {
    if (!this.ctx || !this.gale) return;
    const t = this.ctx.currentTime;
    this.gale.gain.gain.setTargetAtTime(0.7 + 1.6 * k, t, 0.25);
  }

  /** Thunder for a strike dist m away: it arrives dist/343 s after the flash (world seconds, so Time Dilation stretches
   * the wait too). A crack when close, then a long low roll; louder and brighter the nearer it is. */
  thunder(dist: number, bolt: boolean, worldScale = 1): void {
    if (!this.ctx || !this.noise || !this.verb) return;
    const ctx = this.ctx, delay = dist / 343 / Math.max(0.3, worldScale), near = Math.min(1, 120 / Math.max(30, dist));
    const t = ctx.currentTime + delay, dur = 3 + 4 * (1 - near) + Math.random() * 2;
    const roll = ctx.createBufferSource(); roll.buffer = this.noise; roll.loop = true; roll.playbackRate.value = 0.45 + Math.random() * 0.2;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(220 + 900 * near, t); lp.frequency.exponentialRampToValueAtTime(60, t + dur);
    const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t);
    const peak = (bolt ? 0.5 : 0.25) * (0.35 + 0.65 * near);
    g.gain.exponentialRampToValueAtTime(peak, t + 0.08 + 0.5 * (1 - near));
    for (let k = 1; k < 5; k++) g.gain.exponentialRampToValueAtTime(peak * (0.25 + 0.5 * Math.random()) * (1 - k / 6), t + (dur * k) / 5); // it rolls
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    roll.connect(lp); lp.connect(g); g.connect(this.musicBus); g.connect(this.verb);
    roll.start(t); roll.stop(t + dur + 0.1);
    if (near > 0.5 && bolt) { // the crack of a close strike
      const c = ctx.createBufferSource(); c.buffer = this.noise; const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 1800;
      const cg = ctx.createGain(); cg.gain.setValueAtTime(0.0001, t); cg.gain.exponentialRampToValueAtTime(0.4 * near, t + 0.005); cg.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
      c.connect(hp); hp.connect(cg); cg.connect(this.fx); cg.connect(this.fxSend); c.start(t); c.stop(t + 0.4);
    }
  }

  private readonly live = new Set<OscillatorNode | AudioBufferSourceNode>();
  private cents = 0;
  /** World time scale (Time Dilation): 0.3 pitches everything down by the same ratio. Detune on every live source. */
  setTimeScale(k: number): void {
    const c = 1200 * Math.log2(Math.max(0.05, k));
    if (Math.abs(c - this.cents) < 1 || !this.ctx) { this.cents = c; return; }
    this.cents = c;
    for (const n of this.live) n.detune.setTargetAtTime(c, this.ctx.currentTime, 0.04);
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
    this.musicSend.gain.setTargetAtTime(this.settings.music, t, 0.05); this.fxSend.gain.setTargetAtTime(this.settings.effects, t, 0.05);
    this.verbOut.gain.setTargetAtTime(0.7 * Math.max(this.settings.music, this.settings.effects), t, 0.05);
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
    if (!this.analyser) return 0;
    if (!this.ctx) return 0;
    const buf = new Float32Array(this.analyser.fftSize);
    this.analyser.getFloatTimeDomainData(buf);
    let s = 0;
    for (const v of buf) s += v * v;
    return Math.sqrt(s / buf.length);
  }
  get state(): string { return this.ctx?.state ?? 'none'; }
}
