import * as THREE from 'three';
import { ashForestFx, buildAshForest, CAMERA_DISTANCE, followMoon, streamLevel, type AshForest, type World } from './world/ashForest';
import { buildCity, cityFx, setCityRenderer, type City } from './world/city';
import { buildCaverns, cavernFx, type Caverns } from './world/caverns';
import { buildPeaks, peaksFx, type Peaks } from './world/peaks';
import { buildCore, coreFx, type Core } from './world/core';
import { textBiome } from './ui/fireText';
import { WaterPass, waterQuality, setWaterSSR, waterMatCount } from './render/water';
import { QUALITY, DynamicResolution, TARGET_MS, autoTier, setAutoTier, tierSetting, runtime, TIERS } from './render/quality';
import { route, aheadTech, nearTech, type Crossing, type Tech } from './world/route';
import { ENVELOPE } from './world/envelope';
import { MoverView } from './render/moverView';
import { mechNear } from './ui/promptRules';
import { LevelData, TIDE, normalizeSeed, START_X, LEVEL_CHUNKS, LEVEL_X1, resumeInLevel, RESUME_MIN, RESUME_MAX, type Biome } from './world/levelgen';
import { fatal, probeCaps } from './render/caps';
import { TouchControls } from './ui/touch';
import { logEvent, playtest } from './playtest';
import { Particles, spawnParams, TIER_CAPACITY, type Tier } from './render/particles';
import { worldUniforms } from './render/materials';
import { VolumetricPass } from './render/volumetric';
import { createPost, setEyeKey } from './render/post';
import { mulberry32 } from './rng';
import { DEMOS, LiveInput, activePad, demoInput, type RawInput } from './game/input';
import { DT, Game, standable } from './game/game';
import { CHAR_FOOT, initRapier } from './game/physics';
import { LEVEL } from './world/terrain';
import { FireLabel, FireText, styleForLuminance } from './ui/fireText';
import { Menu, actionKeys } from './ui/menu';
import { CROSS, fitLabel, NEAR_CROSS, PromptHUD, PROMPTS } from './ui/prompts';
import { Music } from './audio/music';
import { sfxArc, sfxAttack, sfxDash, sfxEnemyDeath, sfxHit, sfxMote, sfxPlayerHurt, sfxWellBoom, sfxWellCast, sfxDilate, sfxNova, sfxNovaCharge, sfxFlare, sfxCinders, sfxPour } from './audio/sfx';
import { WellFx } from './render/well';
import { Progression, SAVE_KEY, type ProgressionJSON } from './game/progression';
import { Motes } from './render/motes';
import { abilityRows, applyUpgrades, POWER_INFO, powerCardLines, shrineRows } from './game/upgrades';
import { UPGRADES } from './game/progression';
import { buildShrine } from './render/shrine';
import { MoteCounter } from './ui/moteCounter';
import { HealthHUD } from './ui/health';
import { PowerCard } from './ui/powerCard';
import { COMBAT } from './game/combat';
import { footing } from './world/level';
import { Crawlers } from './game/crawler';
import { Flyers } from './game/flyer';
import { relightNear, RELIGHT_MOTES } from './game/relight';
import { BossActor } from './game/bossActor';
import { UndertowActor } from './game/undertowActor';
import { GeodeActor } from './game/geodeActor';
import { geodeAgent, type GeodeState } from './game/geode';
import { TempestActor } from './game/tempestActor';
import { HeartActor } from './game/heartActor';
import { HEART, heartAgent, type HeartState } from './game/heart';
import { tempestAgent, type TempestState } from './game/tempest';
import { undertowAgent, type UndertowState } from './game/undertow';
import type { BossState } from './game/boss';
import { ArcBolts } from './render/arc';
import { KILL_MOTES, LIGHT, BOON, type PowerUp, arcLevel, DILATION, dilationLevel, novaCharge, novaLevel, WELL, wellLevel, wellRadius } from './game/combat';
import { bossAgent } from './game/bossAgent';
import { RelightFx, firePoint } from './render/relight';

import { disposeBiome, releasePrograms, releaseShadowPrograms, trackShadowMaterials } from './render/dispose';
import { Telegraphs } from './render/telegraph';
import { resetBiomeGlobals } from './render/biomeGlobals';
import { wellWanted, bossNeed, MISS, NeedTimer, type Need } from './game/needs';
import type { GameAction } from './game/input';
// toNonIndexed on a geometry already non-indexed returns a copy, without three's warning (some merges pass both).
{ const P = THREE.BufferGeometry.prototype, f = P.toNonIndexed; P.toNonIndexed = function (this: THREE.BufferGeometry) { return this.index ? f.call(this) : this.clone(); }; }

declare global { interface Window { __lumen: { seed: number; ready: boolean; benchMeshes?: () => { label: string; ms: number }[]; bench?: (fight: boolean, quick?: boolean) => Promise<{ frame: number; p50: number; p90: number; cost: Record<string, number> }>; frameMs: number; fxMs: { sim: number; draw: number }; time: number; target: number; px: number; py: number; programs: number; draws: number; audio: () => { state: string; rms: number }; fx: () => { live: number[]; resting: number[]; vy: number[]; y: number[] }; screen: () => string | null; state?: () => Record<string, unknown> } } }

// The shell: made once per document and kept across biome changes (a biome change rebuilds the world in place, no
// navigation): the renderer and canvas, Rapier, the score (its AudioContext and the activation that started it), input.
await initRapier();
let renderer: THREE.WebGLRenderer;
trackShadowMaterials(); // before the renderer makes its shadow map
try { renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false }); }
catch { fatal('Lumen needs WebGL 2, which this browser or device does not offer. Try a current Chrome, Firefox or Safari.'); }
runtime.caps = probeCaps(renderer.getContext() as WebGL2RenderingContext);
const caps = runtime.caps;
renderer.domElement.dataset.shell = "1"; document.body.appendChild(renderer.domElement);
const music = new Music('forest');
const live = new LiveInput();
const touch = new TouchControls();
live.touch = touch;
if (touch.active) live.device = 'touch'; // a phone: touch names and layout until a key or pad says otherwise
let current: (() => void) | null = null, switching = false;
/** Every way on (a biome exit, Quit, New Game, NG+, credits, a context restore, a tier pick): the URL is replaced (a
 * reload lands on the same place) and the biome is torn down and built again in this document. */
function go(url: string): void {
  if (switching) return;
  switching = true;
  queueMicrotask(async () => {
    try { try { current?.(); } catch (e) { console.error('dispose', e); } current = null; history.replaceState(null, '', url); } finally { switching = false; }
    build();
  });
}
// The context the shell sees (a biome's own handlers come and go with it). A build waits for a live context; a build
// that fails (the context lost mid-way, anything else) shows the notice and is tried again on the next restore.
let glLost = false, building = false, failed = false;
/** The page's own Math.random: a build seeds it for the world's generation; restored after every build, thrown or not. */
const nativeRandom = Math.random;
/** The tab was hidden during a biome swap (its exit fade, the wait for a context, the build): the next biome opens paused. */
let hidDuringSwap = false;
document.addEventListener('visibilitychange', () => { if (document.hidden && (building || glLost)) hidDuringSwap = true; });
const shellNote = Object.assign(document.createElement('div'), { textContent: 'The graphics device was reset. Waiting for it to return…', style: 'position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:#07080a;color:#f3c58a;font:20px Georgia,serif;text-align:center;padding:2em;z-index:11' });
shellNote.dataset.shell = '1'; document.body.append(shellNote);
renderer.domElement.addEventListener('webglcontextlost', (e) => { e.preventDefault(); glLost = true; });
renderer.domElement.addEventListener('webglcontextrestored', () => { glLost = false; if (!current && !building) build(); });
async function build(): Promise<void> {
  if (current || building) return;
  if (glLost || renderer.getContext().isContextLost()) { shellNote.style.display = 'flex'; return; } // on restore
  building = true;
  try { current = await runBiome(); shellNote.style.display = 'none'; failed = false; }
  catch (e) {
    shell.abort?.();
    console.warn('Lumen: the biome could not be built; trying again when the graphics device returns', e);
    failed = true; shellNote.style.display = 'flex';
    if (!glLost && !renderer.getContext().isContextLost()) setTimeout(() => { building = false; void build(); }, 1000); // not a lost context: try again shortly
  } finally { building = false; Math.random = nativeRandom; }
}
// Back/forward cache: a page restored from it comes back as it was left (a veil up, mid-transition): load it afresh.
addEventListener('pageshow', (e) => { if (e.persisted) { shell.bfcache++; go(location.href); } });
/** For checks: the shell's identity across biome changes. */
const shell = { regs: () => ({ water: waterMatCount() }), go, bfcache: 0, failed: () => failed, abort: null as null | (() => void), builds: 0, audioCtx: () => (music as unknown as { ctx: AudioContext | null }).ctx };
(window as unknown as { __shell: typeof shell }).__shell = shell;

async function runBiome(): Promise<() => void> {
  shell.builds++;
  resetBiomeGlobals(); music.setTimeScale(1); // every biome starts from a fresh document's shared state
  playtest.events = []; playtest.tick = null; playtest.load = performance.timeOrigin + shell.builds; // one record per biome build
  // Everything this biome adds to the page is recorded and removed by its dispose.
  let alive = true;
  const offs: (() => void)[] = [], timers: number[] = [];
  const on = <T extends EventTarget>(t: T | null | undefined, ev: string, fn: (e: KeyboardEvent & Event) => void, opt?: AddEventListenerOptions): void => {
    if (!t) return; const f = fn as EventListener; t.addEventListener(ev, f, opt); offs.push(() => t.removeEventListener(ev, f, opt));
  };
  const later = (fn: () => void, ms?: number): number => { const id = window.setTimeout(() => { if (alive) fn(); }, ms); timers.push(id); return id; };
  const bodyBefore = new Set(document.body.children);
  // A build that throws part-way takes back what it had added (listeners, timers, page nodes) before it is retried.
  // A build that throws part way: whatever of the biome exists by then is freed (a binding not reached yet is skipped).
  const got = <T,>(f: () => T): T | undefined => { try { return f(); } catch { return undefined; } };
  shell.abort = () => {
    const sc = [got(() => scene), got(() => ft.scene)].filter((x): x is THREE.Scene => !!x);
    disposeBiome({ gpu: !renderer.getContext().isContextLost(), scenes: sc, composer: got(() => post.composer), phys: got(() => game.phys), holders: [got(() => post), got(() => fx), got(() => volumetric), got(() => world), got(() => stream), got(() => relightFx), got(() => motes), got(() => crawlers), got(() => flyers), got(() => ft)].filter(Boolean) });
    alive = false; for (const f of offs) f(); for (const t of timers) clearTimeout(t); for (const el of [...document.body.children]) if (!bodyBefore.has(el) && !(el as HTMLElement).dataset.shell) el.remove(); };
  // URL: ?seed=<int>&luminance=<0..1>&still=1 (still freezes shader time), ?demo=run-jump|wall|ledge (scripted input,
  // skips the menu), ?tier=high|medium|low (particle capacity), ?fx=sparks|embers|smoke|shockwave|all|stress (scripted effects,
  // skips the menu), ?menu=0 (start playing), ?screen=main|pause|controls|settings (open a menu for capture), ?overlay=1 (F3 debug overlay),
  // ?at=<metres> (start that far along the level from the usual start, on the nearest safe ground; for screenshots),
  // ?glide=<m/s> (the camera travels along the level at that speed, the player left behind: streaming checks),
  // ?motes=<n> (start with n motes), ?relit=all (every landmark already relit: before/after captures), ?bench=stream (with glide: per-frame cost while chunks stream, against the same frames standing still).
  const q = new URLSearchParams(location.search);
  const urlSeed = normalizeSeed(Number.parseInt(q.get('seed') ?? '1', 10)); // a new run's seed; a saved run keeps its own
  // ?luminance=<0..1> is a debug override (no easing). Otherwise Luminance eases toward the progression's value.
  const lumOverride = q.get('luminance') !== null ? THREE.MathUtils.clamp(Number.parseFloat(q.get('luminance') ?? '') || 0, 0, 1) : null;
  let luminance = lumOverride ?? 0;
  const still = q.get('still') === '1';
  const off = new Set((q.get('off') ?? '').split(','));
  const demo = q.get('demo') && DEMOS[q.get('demo')!] ? q.get('demo')! : null;
  const screenParam = q.get('screen');
  // Tier: ?tier= wins, then the player's choice in settings, then the load benchmark's earlier pick on this device; with
  // none of those, start on high and let the load benchmark (below) decide. Captures and benches never auto-pick.
  const urlTier = q.get('tier') !== null && q.get('tier')! in TIER_CAPACITY ? q.get('tier') as Tier : null;
  const setTier = tierSetting();
  const tier: Tier = urlTier ?? (setTier !== 'auto' ? setTier : autoTier() ?? 'high');
  const quality = { ...QUALITY[tier] }; // the live tier's settings: one object, read each frame, changed in place by stepTier
  runtime.tier = tier;
  let tierFrom = urlTier ? 'url' : setTier !== 'auto' ? 'settings' : autoTier() ? 'auto' : 'auto, testing';
  waterQuality.ssr = quality.ssr;
  const fxMode = q.get('fx');
  // The run: a saved one (localStorage) if there is one, else a fresh forest run. ?biome=city starts a fresh run in the
  // drowned city with Flare Dash held (as if the forest had just been finished).
  // A run handed over in the URL hash (#run=) wins: a biome transition puts it there when storage refuses the write, so
  // the next biome still loads instead of the old save or a fresh forest.
  // Of the two, the higher revision wins: a stale fragment never undoes a newer save made after storage recovered.
  const parseRun = (j: string | null | undefined): Progression | null => { try { return j ? Progression.fromJSON(JSON.parse(j) as ProgressionJSON, urlSeed) : null; } catch { return null; } };
  const storedRun = (): Progression | null => { try { return parseRun(localStorage.getItem(SAVE_KEY)); } catch { return null; } };
  function loadSave(): Progression | null {
    const h = /#run=(.+)$/.exec(location.hash)?.[1];
    let a: ReturnType<typeof parseRun> = null; try { a = h ? parseRun(decodeURIComponent(h)) : null; } catch { /* a damaged fragment: the stored save */ }
    const b = storedRun();
    return a && (!b || a.rev > b.rev) ? a : b;
  }
  // ?fresh=1: a New Game. The old run stays stored until this one's first save replaces it (a reload before then can still
  // Continue it); the flag leaves the URL at once so a later reload loads the new run.
  const fresh = q.get('fresh') === '1';
  if (fresh) { const u = new URL(location.href); u.searchParams.delete('fresh'); history.replaceState(null, '', u); }
  const saved = q.get('biome') || fresh ? null : loadSave();
  const progression = saved ?? new Progression(); // motes, upgrades and powers: see the motes section below
  if (!saved) { progression.seed = urlSeed; progression.rev = storedRun()?.rev ?? 0; } // revisions only rise, across runs too
  const titleRev = saved?.rev ?? progression.rev; // the stored revision the title menu was built from
  const seed = progression.seed;
  if (q.get('biome') === 'city') progression.enterCity();
  if (q.get('biome') === 'caverns') { progression.enterCity(); progression.enterCaverns(); }
  if (q.get('biome') === 'peaks') progression.enterPeaks();
  if (q.get('biome') === 'core') progression.enterCore();
  const biome: Biome = progression.biome;
  music.setBiome(biome);
  /** Writes the run; false when storage refuses (blocked, quota): play goes on unsaved. */
  // Never over a newer revision (another tab played on, or this tab is stale): the newer run is kept, this write dropped.
  let pendingDrops = (): number => 0;
  /** The run as saved: drops still in flight are banked, as if arrived. */
  const runJSON = (): string => { const j = progression.toJSON(), n = pendingDrops(); j.motes += n; j.total += n; return JSON.stringify(j); };
  let menuWasOpen = false;
  let staleRun = false, autoSaveT = 0, autoSig = '';
  let syncRun = (): void => {}; // the live game's state the run keeps (set once the game exists)
  // The one writer of the stored run (review 24): it refuses when the stored revision is newer than the one this page
  // builds on, so no stale page (a title open in another tab, a run left behind) ever writes over a newer save.
  const writeRun = (base: number, make: (rev: number) => string): 'ok' | 'stale' | 'failed' => {
    const on = storedRun();
    if (on && on.rev > base) { logEvent('staleSave', { mine: base, stored: on.rev }); return 'stale'; }
    const json = make(base + 1);
    try { localStorage.setItem(SAVE_KEY, json); return 'ok'; } catch { return 'failed'; }
  };
  const save = (): boolean => {
    if (staleRun) return true;
    syncRun();
    const r = writeRun(progression.rev, (rev) => { progression.rev = rev; return runJSON(); }); // the revision stands even if the write fails
    if (r === 'stale') { staleRun = true; return true; }
    if (r === 'ok') logEvent('save', { biome: progression.biome, checkpoint: progression.checkpoint, rev: progression.rev }); else logEvent('saveFailed');
    return r === 'ok';
  };


  // ?step=1: the simulation only advances to window.__lumen.target (set by capture scripts), so frame strips
  // sample exact, consecutive simulation times regardless of how slowly the headless browser renders.
  const stepMode = q.get('step') === '1';
  /** Playtest parameters ride along on the game's own navigations (biome changes, quit, New Game). */
  const carry = ['playtest', 'speed', 'tier', 'agent'].filter((k) => q.has(k)).map((k) => `${k}=${q.get(k)}&`).join('');
  /** ?speed=N (playtests): the whole game runs N times faster, every tick still stepped. */
  const speed = Math.max(1, Math.min(16, Number(q.get('speed')) || 1));
  window.__lumen = { seed, ready: false, programs: 0, draws: 0, frameMs: 0, fxMs: { sim: 0, draw: 0 }, time: 0, target: 0, px: 0.5, py: 0.5, audio: () => ({ state: music.state, rms: music.rms() }), fx: () => fx.debugCounts(), screen: () => menu.screen };


  // Context lost (GPU reset, a phone reclaiming memory): play stops behind the pause menu; restored, the run is saved
  // and the page rebuilds itself, back at the last checkpoint with everything earned.
  let contextLost = false;
  // The canvas cannot draw while the context is gone (the pause menu is drawn on it): a DOM notice stands in, and the
  // restore reloads with the run saved, or handed over in the URL when storage refuses.
  const lostNote = Object.assign(document.createElement('div'), { textContent: 'The graphics device was reset. Waiting for it to return…', style: 'position:fixed;inset:0;display:none;align-items:center;justify-content:center;background:#07080a;color:#f3c58a;font:20px Georgia,serif;text-align:center;padding:2em;z-index:10' });
  document.body.append(lostNote);
  on(renderer.domElement, 'webglcontextlost', (e) => { e.preventDefault(); contextLost = true; live.clear(); lostNote.style.display = 'flex'; logEvent('contextLost'); if (started && !menu.open && !leaving) menu.show('pause'); });
  /** Where a handoff under way is going (with its #run= when storage refused): a restore mid-fade goes there too. */
  let leaveTo = '';
  on(renderer.domElement, 'webglcontextrestored', () => {
    if (leaveTo) { go(leaveTo); return; }
    const ok = !started || leaving || save();
    const url = `${location.pathname}${location.search.replace(/([?&])rev=\d+&?/, '$1')}${location.search ? '&' : '?'}rev=${progression.rev}`;
    if (ok) go(location.href); else go(`${url}#run=${encodeURIComponent(runJSON())}`);
  });
  renderer.setPixelRatio(1);
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.enabled = quality.moonShadow > 0; // low tier: blob shadows instead
  renderer.info.autoReset = false;

  if (biome === 'city') setCityRenderer(renderer);
  const world: World = biome === 'city' ? buildCity(seed) : biome === 'caverns' ? buildCaverns(seed, renderer) : biome === 'peaks' ? buildPeaks(seed) : biome === 'core' ? buildCore(seed) : buildAshForest(seed, biome, tier === 'low');
  if (biome === 'peaks') textBiome.style = 'lightning';
  if (biome === 'core') textBiome.style = 'radiance';
  world.player.setLuminance(luminance);
  if (quality.moonShadow) world.moon.shadow.mapSize.set(quality.moonShadow, quality.moonShadow);
  world.player.light.castShadow = quality.playerShadow;
  world.player.leak.castShadow = quality.playerShadow;
  worldUniforms.uGlow.value = 0.6 + 1.2 * luminance; // embers and cracks flare as the world relights
  const { camera, scene } = world;

  const FOG = biome === 'city' ? { ground: 0.011, haze: 0.0013 } : biome === 'caverns' ? { ground: 0.012, haze: 0.0016, farMoon: 0.03 } : biome === 'peaks' ? { ground: 0.005, haze: 0.0005 } : biome === 'core' ? { ground: 0.005, haze: 0.00018 } : { ground: 0.008, haze: 0.0009 };
  const fogAmbient = biome === 'peaks' ? new THREE.Color(0.0014, 0.0017, 0.0024) : null, fogAmbient0 = fogAmbient?.clone();
  const volumetric = new VolumetricPass(camera, world.moon, world.player.light, world.player.leak, {
    ...FOG, ambient: fogAmbient ?? (biome === 'city' ? new THREE.Color(0.0011, 0.0019, 0.002) : biome === 'caverns' ? new THREE.Color(0.0012, 0.0008, 0.0024) : biome === 'core' ? new THREE.Color(0.0008, 0.00055, 0.0004) : new THREE.Color(0.0016, 0.0016, 0.002)), marchDist: 140, moonScatter: biome === 'city' ? 1.6 : biome === 'caverns' ? 3 : biome === 'peaks' ? 0.7 : biome === 'core' ? 1.2 : 4,
  }, worldUniforms.uSeedOffset.value, worldUniforms.uTime, quality.vol, quality.playerShadow);
  // SSAOEffect fills its noise texture with Math.random; seed it so the same seed gives the same frame.
  const mathRandom = Math.random;
  Math.random = mulberry32(seed ^ 0x55a0);
  const fx = new Particles(renderer, { tier, seed, camera, playerLight: world.player.light, moon: world.moon, fog: FOG, focus: CAMERA_DISTANCE });
  // Auto exposure keys on each biome's own mean scene luminance (measured on high), so its tuned look holds on average
  // and the eye moves only with real swings inside it: caves, lightning, the ending's flood. ?eye=0 holds it still.
  setEyeKey(q.get('eye') === '0' ? 0 : ({ forest: 0.108, city: 0.022, caverns: 0.016, peaks: 0.024, core: 0.015 } as const)[biome]);
  const post = createPost(renderer, scene, camera, volumetric, fx, CAMERA_DISTANCE, 1.0, Number(q.get('dirt') ?? (biome === 'forest' ? 0.2 : 0.07)),
    0.8 + 0.55 * luminance, // luminance brings colour back into the world
    biome, quality, biome === 'city' ? new WaterPass(scene, camera, (world as City).water) : biome === 'caverns' ? new WaterPass(scene, camera, [(world as Caverns).crystals]) : undefined);
  Math.random = mathRandom;
  const fw = window as unknown as { __failBuild?: number }; if (fw.__failBuild) { fw.__failBuild--; throw new Error('test: a build failing part way'); } // checks only
  post.bloom.intensity = 0.7 + 0.9 * luminance;
  // Debug: ?off=ssao,vol,dof,bloom,grade disables passes; ?volonly=1 shows only fog in-scatter.
  for (const k of Object.keys(post.passes) as (keyof typeof post.passes)[]) if (off.has(k)) post.passes[k].enabled = false;
  volumetric.volumeOnly = q.get('volonly') === '1';
  if (off.has('materials')) scene.overrideMaterial = new THREE.MeshStandardMaterial();
  if (off.has('moonshadow')) world.moon.shadow.autoUpdate = false;
  if (off.has('shadowupdate')) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; }

  // Debug: ?zoom=<n> narrows the lens to inspect the figure up close (camera distance unchanged).
  const baseFov = camera.fov = 18 / Math.max(1, Number(q.get('zoom') ?? 1) || 1);
  const startX = demo && q.get('at') === null ? DEMOS[demo].startX : q.get('at') === null && saved?.checkpoint !== undefined ? resumeX(saved.checkpoint) : safeStart(START_X + (Number(q.get('at')) || 0));
  // A quit on a bridge or platform kept the surface: resume on it exactly when it is still standable (the same rule
  // the quit used); otherwise the x-only path.
  const startOn = q.get('at') === null && !demo && saved?.checkpoint !== undefined && saved.checkpointY !== undefined && standable(world.level, saved.checkpoint, saved.checkpointY);
  const game = startOn ? new Game(world.ground, world.player, camera, saved!.checkpoint!, saved!.checkpointY) : new Game(world.ground, world.player, camera, startX);
  live.clear(); // a tap left queued from before (the ending, a menu) never reaches this game
  live.onBlur = () => game.cancelNova();
  game.speed = speed;
  playtest.clock = () => game.simTime;
  if (tier === 'low') world.dressing.boulders = false; // Low: no boulder heaps on the forest's blocks (chunk build time)
  const stream = streamLevel(world, game.phys, startX);
  // Respawn far away: the light goes out at once, the checkpoint's chunks build behind the dark in larger slices, and
  // the light comes back when they are done, so the build never shows as a stall.
  const veil = Object.assign(document.createElement('div'), { id: 'veil', style: 'position:fixed;inset:0;background:radial-gradient(circle at 50% 58%, #1a0c04 0%, #000 55%);opacity:0;pointer-events:none;transition:opacity 0.6s ease-out' });
  document.body.appendChild(veil);
  // A death is a beat, never a cut: every respawn holds the dark at least veilHold ms, then the light kindles back
  // (a warm centre lifting last). A far one also waits for its chunks.
  let veiled = false, veilUntil = 0;
  const veilOpacity = () => +getComputedStyle(veil).opacity;
  /** A respawn's dark: every input (moves, actions, Kindle) is consumed and dropped until the veil is visibly lifting. */
  const inDark = () => veiled || veilOpacity() >= 0.99;
  const veilHold = 350;
  game.onTeleport = (x) => {
    stream.update(x);
    if (stepMode) { stream.flush(); return; }
    if (glide >= 0) return; // the camera is gliding, not following the body: nothing to hide
    veiled = true; veilUntil = performance.now() + veilHold; veil.style.transition = 'none'; veil.style.opacity = '1';
  };
  // Crawlers: every crawler of the level (they wake only inside the streamed window); demos place their own.
  const levelCrawlers: number[] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) levelCrawlers.push(...world.level.chunk(i).crawlers);
  // The level's route and how each crossing on it is made (the verifier's own search: world/route.ts). A technique is
  // learned when the player makes such a crossing that way; until then, the next crossing needing it is taught.
  const crossings = demo ? [] : route(world.level);
  const crossing = new Map<Crossing, { used: boolean; takeoff: number }>();
  // New Game Plus: denser packs, one more crawler (and flyer) beside every one for each round.
  const dense = (xs: number[], dx: number) => { const n = xs.length; for (let r = 1; r < progression.density; r++) for (let i = 0; i < n; i++) xs.push(xs[i] + dx * r); return xs; };
  dense(levelCrawlers, 1.3);
  const levelChunks = (f: (c: ReturnType<typeof world.level.chunk>) => number[]) => { const o: number[] = []; for (let i = 0; i < LEVEL_CHUNKS; i++) o.push(...f(world.level.chunk(i))); return o; };
  const levelShards: number[] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) levelShards.push(...world.level.chunk(i).shards);
  const crawlers = new Crawlers(scene, game.phys, world.ground, fx, demo ? DEMOS[demo].crawlers ?? [] : q.get('pack') ? q.get('pack')!.split(',').map((v) => START_X + Number(v)) : fxMode ? [] : levelCrawlers, // ?pack=: crawlers at these x for captures
    demo || fxMode ? [] : q.get('shard') ? [START_X + Number(q.get('at') || 0) + 4] : levelShards,
    demo || fxMode ? [] : q.get('strider') ? [START_X + Number(q.get('at') || 0) + Number(q.get('strider'))] : levelChunks((c) => c.striders), // ?strider=dx for captures
    demo || fxMode ? [] : q.get('swarm') ? Array.from({ length: 22 }, (_, i) => START_X + Number(q.get('at') || 0) + Number(q.get('swarm')) + i * 0.8) : levelChunks((c) => c.swarm));
  game.enemies = crawlers;
  const moverView = biome === 'core' ? null : new MoverView(scene, game.lifts, game.keys, { bough: biome === 'forest' ? (world as AshForest).assets.bark : undefined, raft: world.stone, debris: world.stone });
  const tele = new Telegraphs(scene); // every damaging zone drawn as geometry, on every tier
  const levelFlyers: number[] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) levelFlyers.push(...world.level.chunk(i).flyers);
  dense(levelFlyers, 2.5);
  const flyers = new Flyers(scene, game.phys, world.ground, fx, demo || fxMode ? [] : q.get('flyer') ? [START_X + Number(q.get('at') || 0) + 4] : levelFlyers,
    demo || fxMode ? [] : levelChunks((c) => c.swarmFlyers));
  game.flyers = flyers;
  // The Cinder Warden sleeps in the arena at the level's end. Dying in the fight respawns at the arena checkpoint and
  // puts it back to sleep at full health. Its death unlocks Flare Dash and raises a shrine where it fell.
  const arena = world.level.arena;
  // In the city the Undertow waits in the flooded plaza instead; its death gives Arc.
  // In the caverns the Geode; its death gives Gravity Well. On the peaks the Tempest; its death gives Time Dilation.
  const boss = biome === 'city' ? new UndertowActor(scene, fx, arena, arena.x0 + 22, seed) : biome === 'caverns' ? new GeodeActor(scene, fx, arena, arena.x0 + 24, seed)
    : biome === 'peaks' ? new TempestActor(scene, fx, arena, arena.x0 + 24, seed) : biome === 'core' ? new HeartActor(scene, fx, arena, arena.x0 + 24, seed) : new BossActor(scene, fx, arena, arena.x0 + 32, seed);
  game.boss = boss;
  // The seal at the arena entrance (review 23): a column of light that stands while the boss is awake (Game owns its wall).
  game.sealX = arena.x0;
  const sealT = { value: 0 }, sealMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 24), new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uT: sealT },
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 vUv; uniform float uT;
      void main() {
        float edge = pow(1.0 - abs(vUv.x - 0.5) * 2.0, 2.0), core = pow(1.0 - abs(vUv.x - 0.5) * 2.0, 12.0);
        float streak = 0.5 + 0.5 * sin(vUv.y * 60.0 - uT * 4.0 + sin(vUv.x * 25.0 + uT) * 2.0);
        float fade = smoothstep(0.0, 0.08, vUv.y) * (1.0 - smoothstep(0.5, 1.0, vUv.y));
        gl_FragColor = vec4(vec3(1.0, 0.72, 0.38) * (edge * (0.35 + 0.45 * streak) + core * 1.5) * fade, 1.0);
      }`,
  }));
  sealMesh.position.set(arena.x0, world.ground.height(arena.x0) + 11.5, 0.3); sealMesh.visible = false; sealMesh.frustumCulled = false;
  sealMesh.onBeforeRender = () => { sealT.value += 1 / 60; };
  scene.add(sealMesh);
  game.sealX1 = arena.x1; // the far wall burns and shows too
  const sealFar = sealMesh.clone(); sealFar.position.set(arena.x1, world.ground.height(arena.x1 - 0.5) + 11.5, 0.3); scene.add(sealFar);
  game.onSeal = (on) => { sealMesh.visible = sealFar.visible = on; logEvent('seal', { on }); };
  game.onRespawn = () => { boss.reset(); logEvent('respawn', { x: game.x, y: game.y, hp: game.combat.hp, checkpoint: game.checkpoint, safeX: game.safeX }); };
  // Continue after this biome's boss died: it stays dead (not drawn, not simulated) and the exit stays open.
  function restoreBossDown(): void {
    game.boss = undefined; boss.s.mode = 'dead' as never; boss.s.hp = 0;
    // Every piece the actor draws (body, core, limbs, corona...), not only its main mesh.
    const hide = () => { for (const v of Object.values(boss)) if (v instanceof THREE.Object3D) v.visible = false; };
    hide(); boss.cull = hide;
  }
  if (boss instanceof HeartActor) {
    boss.onFlare = () => { const o = music.effectsBus(); if (o) sfxFlare(o); };
    boss.onRain = (n) => { const o = music.effectsBus(); if (o) sfxCinders(o, n); };
    boss.onPour = (k) => { const o = music.effectsBus(); if (o) sfxPour(o, k); };
  }
  if ('onBolt' in boss) boss.onBolt = () => music.thunder(40, true, game.worldScale); // its own bolts, close overhead
  game.safeAt = safeStart;
  game.onCheckpoint = (x) => { progression.checkpoint = x; progression.checkpointY = undefined; save(); logEvent('checkpoint', { x, air: game.y - CHAR_FOOT - world.level.height(game.x) > 0.3 }); }; // air: the feet clear of the ground as it registered
  // Per simulation tick (not per frame, so a slow frame cannot carry the body past a mote or a landmark): motes drift
  // and are gathered; passing close (or dashing through) relights a landmark for good, and it drops its motes once.
  /** Drops motes; any the pool cannot hold are banked at once. */
  pendingDrops = () => motes.pending();
  const drop = (x: number, y: number, n: number) => { const over = motes.spawnDrop(x, y, n); if (over) progression.collect(over); };
  const onMote = (id: string | null) => {
    progression.collect(1);
    game.addLight(id ? LIGHT.mote : LIGHT.dropMote); // dropped motes (kills, relights) are currency, worth little light: powers cannot pay for themselves
    seen.add('mote');
    if (id) progression.taken.add(id);
    const o = music.effectsBus(); if (o) sfxMote(o);
    world.player.flashAt(game.x, game.y + 0.4, 12);
  };
  const onRelit = (id: string) => {
    const l = stream.landmarks.get(id)!;
    relightFx.ignite(l);
    const p = firePoint(l, tmpV);
    drop(game.x + (p.x - game.x) * 0.5, Math.max(game.y, p.y - 0.6), RELIGHT_MOTES);
    world.player.flashAt(p.x, p.y, 30);
    const o = music.effectsBus(); if (o) sfxDash(o);
    seen.add('relight');
  };
  // Power-ups: one at every rest spot, each its own shape and colour; touched, it lasts to the end of the level.
  const UP_LOOK: Record<PowerUp, [THREE.BufferGeometry, THREE.Color]> = {
    overcharge: [new THREE.OctahedronGeometry(0.32), new THREE.Color(7, 4.5, 1.2)],
    swarm: [new THREE.IcosahedronGeometry(0.16, 1), new THREE.Color(2.5, 5, 7)],
    prism: [new THREE.TetrahedronGeometry(0.36), new THREE.Color(5, 2, 7)],
    magnet: [new THREE.TorusGeometry(0.26, 0.07, 8, 24), new THREE.Color(1.5, 3, 8)],
    phoenix: [new THREE.ConeGeometry(0.22, 0.55, 10), new THREE.Color(8, 2.2, 0.6)],
  };
  const upMat = (c: THREE.Color) => new THREE.MeshBasicMaterial({ color: c.clone().multiplyScalar(0.3), toneMapped: false }); // dim enough that bloom keeps the hue
  // Each lies over a small stone plinth, the core in a soft halo of its colour inside two tilted orbit rings (it read as
  // a bare floating primitive). The plinth stays, empty, once taken.
  const upHalo = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 64; const x = c.getContext('2d')!;
    const g = x.createRadialGradient(32, 32, 0, 32, 32, 32); g.addColorStop(0, 'rgba(255,255,255,0.9)'); g.addColorStop(0.3, 'rgba(255,255,255,0.25)'); g.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = g; x.fillRect(0, 0, 64, 64); return new THREE.CanvasTexture(c);
  })();
  const upHaloGeo = new THREE.PlaneGeometry(1.6, 1.6);
  const upRing = new THREE.TorusGeometry(0.42, 0.006, 4, 56);
  const plinthGeo = new THREE.CylinderGeometry(0.34, 0.4, 0.08, 9).translate(0, -0.04, 0); // a floor inlay, its top at the origin
  const plinths: THREE.Mesh[] = []; // dropped by a step down to Low, as a fresh Low load never makes them
  const plinthMat = world.stone;
  // 1 cm over the highest rendered ground under its top (the terrain mesh rises and falls across the 0.7 m disc).
  const inlayY = (x: number): number => { let m = -Infinity; for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) m = Math.max(m, world.ground.groundY(x + i * 0.17, j * 0.17)); return m + 0.01; };
  const pickups = (demo || fxMode ? [] : world.level.powerUps()).map((u) => {
    const c = UP_LOOK[u.kind][1], m = new THREE.Group();
    m.add(new THREE.Mesh(UP_LOOK[u.kind][0], upMat(c)));
    // A plane, not a Sprite: the normal pass draws every object, and a Sprite is a shader variant nothing else needs.
    const halo = new THREE.Mesh(upHaloGeo, new THREE.MeshBasicMaterial({ map: upHalo, color: c.clone().multiplyScalar(0.12), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
    m.add(halo);
    for (const [rx, rz] of [[1.2, 0.3], [1.9, -0.5]]) { const r = new THREE.Mesh(upRing, upMat(c.clone().multiplyScalar(0.22))); r.rotation.set(rx, 0, rz); m.add(r); }
    m.position.set(u.x, world.level.height(u.x) + 1.2, 0); scene.add(m);
    if (quality.moonShadow) { const plinth = new THREE.Mesh(plinthGeo, plinthMat); plinth.position.set(u.x, inlayY(u.x), 0); plinth.receiveShadow = true; scene.add(plinth); plinths.push(plinth); } // not on the low tier: a draw it can spare
    return { ...u, m };
  });
  // Power-ups last until the biome ends: held ones come back on Continue, and a taken pickup (Phoenix used too) stays taken.
  for (const k of progression.ups) game.ups.add(k as PowerUp);
  for (const u of pickups) if (progression.upsTaken.has(String(u.x))) u.m.visible = false;
  // Only while the run is still in this biome: every exit (enterCity, enterCaverns...) has already cleared the set for
  // the next one, and the outgoing game's must not be copied back.
  syncRun = () => { if (progression.biome === biome) progression.ups = new Set(game.ups); };
  if (q.get('up')) for (const k of q.get('up')!.split(',')) game.ups.add(k as PowerUp); // ?up=swarm,prism: held from the start
  let boon: PowerUp | null = null, boonT = 0, crossNear: Tech | null = null;
  const applyBoons = () => { world.player.radiusK = applyUpgrades(progression, game.ups.has('overcharge')); };
  const takeUp = (u: typeof pickups[number]) => {
    u.m.visible = false; game.ups.add(u.kind); progression.upsTaken.add(String(u.x)); // by place: a kind can lie twice
    boon = u.kind; boonT = 0; applyBoons();
    fx.shockwave(u.x, u.m.position.y - 1.2, 0, 0.6); world.player.flashAt(u.x, u.m.position.y, 60);
    const o = music.effectsBus(); if (o) sfxWellCast(o, 0.4);
  };
  // Active looks: Swarm's three orbiting motes, Magnet's turning ring, Phoenix's ember over the shoulder.
  const swarmBits = Array.from({ length: 3 }, () => { const m = new THREE.Mesh(UP_LOOK.swarm[0], upMat(UP_LOOK.swarm[1])); m.scale.setScalar(0.5); m.visible = false; scene.add(m); return m; });
  const magnetRing = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.03, 6, 48), new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 0.9, 3), transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }));
  magnetRing.visible = false; scene.add(magnetRing);
  const phoenixMote = new THREE.Mesh(UP_LOOK.phoenix[0], upMat(UP_LOOK.phoenix[1])); phoenixMote.scale.setScalar(0.4); phoenixMote.visible = false; scene.add(phoenixMote);
  game.onPhoenix = (x, y) => {
    fx.shockwave(x, y - 0.6, 0, 1.6); world.player.flashAt(x, y, 120);
    Object.assign(novaP, { x, y, z: 0, bx: 0.3, by: 0.5, bz: 0.2, vx: 0, vy: 4, vz: 0, velSpread: 6, temperature: 2600, brightness: 40, life: 1.4, size: 0.01 });
    fx.burst('ember', 400, novaP);
    const v = tmpV.set(x, y, 0).project(camera); post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, 2.2);
    const o = music.effectsBus(); if (o) sfxWellBoom(o);
  };
  game.onTick = () => {
    wellFx?.step(DT, game.well);
    motes.step(DT, game.x, game.y, onMote, game.ups.has('magnet') ? BOON.magnet : undefined);
    // Crossed within reach in x, at any height a jump or dash carries the body over it (not only touching it).
    for (const u of pickups) if (u.m.visible && (Math.min(game.prevX, game.x) - BOON.pickR < u.x && Math.max(game.prevX, game.x) + BOON.pickR > u.x) && Math.abs(game.y + 0.6 - u.m.position.y) < 3.5 && !(u.kind === 'phoenix' && game.ups.has('phoenix'))) takeUp(u); // a second Phoenix waits (one revive is held at a time)
    relightNear(stream.landmarks.values(), game.x, game.dashing, progression.relit, onRelit);
    needTick();
  };
  let bossDeadT = -1;
  boss.onSlam = (x, y) => {
    game.trauma = Math.min(1, game.trauma + 0.55);
    world.player.flashAt(x, y + 0.5, 60);
    const v = tmpV.set(x, y, 0).project(camera); post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, 1.4);
    const o = music.effectsBus(); if (o) sfxEnemyDeath(o);
  };
  boss.onDeath = (x, y) => {
    game.hitStop = 0.08; game.trauma = 1;
    const v = tmpV.set(x, y, 0).project(camera); post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, 2.5);
    drop(x, y, 12);
    if (biome === 'forest') { progression.powers.add('dash'); game.dashUnlocked = true; }
    else if (biome === 'city') { progression.powers.add('arc'); applyArc(); }
    else if (biome === 'caverns') { progression.powers.add('well'); applyArc(); }
    else if (biome === 'peaks') { progression.powers.add('dilation'); applyArc(); }
    else if (biome === 'core') { progression.done = true; const o = music.effectsBus(); if (o) sfxNova(o); music.resolve(); }
    if (biome !== 'core') progression.shrineX = boss.s.x; // where its shrine will rise: in this save, not only a later one
    bossDeadT = 0; progression.bossDown = true; logEvent('bossDeath', { biome, powers: [...progression.powers] });
    save();
  };
  scene.add(world.player.flash, world.player.arc);
  // One shared, shadowless light for short effects: the dash streak and a crawler's dying glow. Always in the scene,
  // so the light count never changes (no shader recompiles mid-fight).
  const fxLight = new THREE.PointLight(0xffb070, 0, 7, 2);
  scene.add(fxLight);
  // Arc: bolts and their two lights exist only in the city (the forest's light count is unchanged).
  const arcBolts = biome !== 'forest' ? new ArcBolts(scene) : null;
  function applyArc(): void {
    const lv = (id: string) => progression.level(id);
    game.arcLevel = arcLevel(progression.powers, lv); game.wellLevel = wellLevel(progression.powers, lv); game.dilateLevel = dilationLevel(progression.powers, lv); game.novaLevel = novaLevel(progression.powers, lv);
  }
  if (q.get('dilate')) { progression.powers.add('dilation'); for (let k = 1; k < Number(q.get('dilate')); k++) progression.upgrades[k === 1 ? 'dilateLong' : 'dilateEcho'] = 1; }
  // Time Dilation: the onset sound, and the afterimages (a pool of glowing figures left along the path).
  let dilateRing = 1;
  game.onDilate = (kind) => {
    const o = music.effectsBus();
    if (kind === 'start') { dilateRing = 0; seen.add('dilation'); if (o) sfxDilate(o, true); } else if (o) sfxDilate(o, false);
  };
  const echoMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.35, 0.6, 1.1), transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
  const echoGeo = new THREE.CapsuleGeometry(0.2, 0.95, 4, 10);
  const echoes = Array.from({ length: 8 }, () => { const m = new THREE.Mesh(echoGeo, echoMat.clone()); m.visible = false; scene.add(m); return m; });
  if (q.get('well')) { progression.powers.add('well'); for (let k = 1; k < Number(q.get('well')); k++) progression.upgrades[k === 1 ? 'wellRadius' : 'wellShield'] = 1; }
  // Gravity Well: its core, debris and light exist only in the caverns (other biomes' light count is unchanged).
  worldUniforms.uLip.value = game.y - CHAR_FOOT; // the spawn's footing from the first frame, the title's included (no jump in the cliff's light as play starts)
  const wellFx = biome === 'caverns' || biome === 'peaks' || biome === 'core' ? new WellFx(scene, game.phys, fx, world.ground, game.lifts) : null;
  // Boughs, debris and crystals: each change is seen (embers, spray, sparks) and heard.
  const moverP = spawnParams();
let lastMech: ReturnType<typeof mechNear> = null, mechX = 0;
    game.onMover = (ev, x, y) => {
    if (Math.abs(x - game.x) > 14 && ev !== 'key') return;
    const o = music.effectsBus(), at = { x, y: y - 0.2, z: 0.1, bx: 0.9, by: 0.12, bz: 0.5, vx: 0, vz: 0 };
    if (ev === 'crack') { fx.burst('ember', 24, Object.assign(moverP, at, { vy: 0.8, velSpread: 0.8, temperature: 1900, brightness: 24, life: 1, size: 0.01 })); if (o) sfxHit(o); }
    else if (ev === 'crumble') { fx.burst('ember', 90, Object.assign(moverP, at, { vy: -1.2, velSpread: 1.6, temperature: 1800, brightness: 22, life: 1.6, size: 0.013 })); fx.burst('smoke', 8, Object.assign(moverP, at, { vy: -0.3, velSpread: 0.4, brightness: 0.7, life: 2, size: 0.3 })); if (o) sfxEnemyDeath(o); }
    else if (ev === 'splash') fx.burst('dust', 30, Object.assign(moverP, at, { vy: 1.6, velSpread: 1.2, brightness: 1.5, life: 0.7, size: 0.012 }));
    else if (ev === 'key') { fx.burst('spark', 70, Object.assign(moverP, at, { y: y + 0.9, bx: 0.15, by: 0.5, vy: 1.5, velSpread: 3, temperature: 9000, brightness: 40, life: 0.5, size: 0.006 })); if (o) sfxArc(o, 1); }
    else if (ev === 'lit') fx.burst('mote', 26, Object.assign(moverP, at, { vy: 0.5, velSpread: 0.6, temperature: 8000, brightness: 18, life: 0.9, size: 0.008 }));
  };
  game.onWell = (kind, x, y) => {
    const o = music.effectsBus();
    if (kind === 'cast') { wellFx?.cast(x, y, game.well!.r); if (o) sfxWellCast(o, WELL.hold); seen.add('well'); return; }
    wellFx?.boom(x, y, game.well!.r);
    const v = tmpV.set(x, y, 0).project(camera); post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, 1.8);
    world.player.flashAt(x, y, 80);
    if (o) sfxWellBoom(o);
  };
  if (q.get('nova')) { progression.powers.add('nova'); for (let k = 1; k < Number(q.get('nova')); k++) progression.upgrades[k === 1 ? 'novaFast' : 'novaBurn'] = 1; }
  // Nova: an orb of the core's light waits at the first rest spot past the level's midpoint; touching it gives Nova.
  const novaX = biome === 'core' ? world.level.restSpots().find((x) => x > arena.x0 / 2) ?? arena.x0 - 20 : NaN;
  const novaOrb = new THREE.Mesh(new THREE.SphereGeometry(0.35, 20, 12), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4.2, 2), toneMapped: false }));
  novaOrb.visible = novaX === novaX && !progression.powers.has('nova');
  if (novaOrb.visible) { novaOrb.position.set(novaX, world.level.height(novaX) + 1.4, 0); scene.add(novaOrb); }
  // One light for the gather and the burst (core only, so other biomes' light count is unchanged).
  const novaLight = biome === 'core' ? new THREE.PointLight(0xffe0a0, 0, 30, 2) : null;
  if (novaLight) scene.add(novaLight);
  let novaFlash = 0, novaStop: (() => void) | null = null;
  const novaP = spawnParams();
  game.onNova = (kind, x, y) => {
    const o = music.effectsBus();
    novaStop?.(); novaStop = null;
    if (kind === 'charge') { if (o) novaStop = sfxNovaCharge(o, novaCharge(game.novaLevel)); return; }
    if (kind === 'cancel') return;
    seen.add('nova'); novaFlash = 1;
    if (o) sfxNova(o);
    const v = tmpV.set(x, y, 0).project(camera); post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, 3);
    fx.windImpulse(x, y, 0, 14, 40);
    fx.shockwave(x, y - 0.6, 0, 2);
    Object.assign(novaP, { x, y, z: 0, bx: 0.1, by: 0.1, bz: 0.1, vx: 0, vy: 0, vz: 0, velSpread: 18, temperature: 6000, brightness: 50, life: 1.1, size: 0.008 });
    fx.burst('spark', 900, novaP);
    Object.assign(novaP, { velSpread: 7, temperature: 5200, brightness: 30, life: 2.5, size: 0.012 });
    fx.burst('mote', 300, novaP);
    // A live Gravity Well drinks the light: motes fall inward onto its core.
    const w = game.well;
    if (w) for (let a = 0; a < 12; a++) {
      const c = Math.cos(a * Math.PI / 6), sn = Math.sin(a * Math.PI / 6);
      Object.assign(novaP, { x: w.x + c * 4, y: w.y + sn * 4, bx: 0.3, by: 0.3, vx: -c * 6, vy: -sn * 6, velSpread: 0.5, life: 0.65, temperature: 6000, brightness: 40 });
      fx.burst('mote', 30, novaP);
    }
  };
  if (q.get('arc')) { progression.powers.add('arc'); for (let k = 1; k < Number(q.get('arc')); k++) progression.upgrades[k === 1 ? 'arcChain' : 'arcFork'] = 1; }
  applyArc();
  game.onHurt = () => { const o = music.effectsBus(); if (o) sfxPlayerHurt(o); };
  let hurtDone = false, gustFelt = false; // ?fx=hurt: one scripted hit after the first second, so the reaction can be captured
  touch.onCancel = () => game.interrupt();
  touch.onTouch = () => { live.device = 'touch'; if (music.state !== 'running') music.start(); };
  // After leaving a menu, input held from before is ignored until every control is released (no accidental jump).
  let gate = fresh || q.has('gate'); // a fresh run (Start Over confirmed) or a Continue reload: the confirming press may still be held
  /** This biome's scripted boss fighter (checks, captures, and the playtest agent's fights). */
  const bossInput = (t: number): RawInput => {
    const f = Math.round(t * 60), n = game.nova;
    if (biome === 'city') return undertowAgent(boss.s as UndertowState, game.x, game.facing, arena, f);
    if (biome === 'caverns') return geodeAgent(boss.s as GeodeState, game.x, game.facing, arena, f, game.arcCd === 0);
    if (biome === 'peaks') return tempestAgent(boss.s as TempestState, game.x, game.facing, arena, f, game.arcCd === 0, game.wellCd === 0 && !game.well, WELL.cast);
    if (biome === 'core') return heartAgent(boss.s as HeartState, game.x, game.facing, arena, f, { arc: game.arcCd === 0, well: game.wellCd === 0 && !game.well, nova: n.level > 0 && n.cd === 0 && n.t < 0, charging: n.t >= 0 && n.t < novaCharge(n.level) }, WELL.cast);
    return { ...bossAgent(boss.s as BossState, game.x, game.facing, arena, f), dash: false };
  };
  const sample = (t: number): RawInput => {
    if (endingActive()) return { move: 0, jump: false, attack: false, dash: false }; // the Core ending owns the screen: the hero stands
    // A respawn's dark, ahead of every driver (player, demo, agents, playtest): the hero stands until the veil is visibly
    // lifting, and presses made in the dark are consumed here and dropped, keys, touch and pad alike.
    if (inDark()) { live.sample(); return { move: 0, jump: false, attack: false, dash: false }; }
    if (fxMode === 'nova') return { move: 0, jump: false, attack: false, dash: false, nova: t > 0.5 && t < 2.1 }; // ?fx=nova&nova=1: one scripted burst
    if (demo === 'boss') return { ...bossAgent(boss.s as BossState, game.x, game.facing, arena, Math.round(t * 60)), dash: false };
    if (q.get('agent') === 'undertow' && biome === 'city') return undertowAgent(boss.s as UndertowState, game.x, game.facing, arena, Math.round(t * 60));
    if (q.get('agent') === 'tempest' && biome === 'peaks') return tempestAgent(boss.s as TempestState, game.x, game.facing, arena, Math.round(t * 60), game.arcCd === 0, game.wellCd === 0 && !game.well, WELL.cast);
    if (q.get('agent') === 'heart' && biome === 'core') { const n = game.nova; return heartAgent(boss.s as HeartState, game.x, game.facing, arena, Math.round(t * 60), { arc: game.arcCd === 0, well: game.wellCd === 0 && !game.well, nova: n.level > 0 && n.cd === 0 && n.t < 0, charging: n.t >= 0 && n.t < novaCharge(n.level) }, WELL.cast); }
    if (q.get('agent') === 'geode' && biome === 'caverns') return geodeAgent(boss.s as GeodeState, game.x, game.facing, arena, Math.round(t * 60), game.arcCd === 0);
    if (demo === 'motes') { // run right; stop and strike any crawler in reach; halt before the tutorial's shaft
      const c = crawlers.list.find((k) => k.active && k.s.mode !== 'dead' && k.x > game.x - 0.5 && k.x - game.x < 2.0);
      if (c) return { move: game.facing < 0 ? 1 : 0, jump: false, attack: Math.round(t * 60) % 2 === 0, dash: false };
      return { move: game.x < 56 ? 1 : 0, jump: false, attack: false, dash: false };
    }
    if (demo) return demoInput(demo, t);
    if (q.get('tcast') && t >= Number(q.get('tcast')) && t < Number(q.get('tcast')) + 0.05) return { move: 0, jump: false, attack: false, dash: false, time: true }; // capture: Time Dilation at a set time
    if (q.get('trun') && t >= Number(q.get('trun'))) return { move: 1, jump: false, attack: false, dash: false, time: t < Number(q.get('trun')) + 0.05 }; // capture: dilate and run right
    if (q.get('wcast') && t >= Number(q.get('wcast')) && t < Number(q.get('wcast')) + 0.05) return { move: 0, jump: false, attack: false, dash: false, well: true }; // capture: a Gravity Well at a set time
    if (q.get('cast') && t >= Number(q.get('cast')) && t < Number(q.get('cast')) + 0.05) return { move: 0, jump: false, attack: false, dash: false, arc: true }; // capture: one Arc cast at a set time
    playtest.tick?.(t);
    const r = live.sample();
    if (!gate) return r;
    if (!r.jump && r.move === 0 && !r.attack && !r.dash && !r.arc && !r.well && !r.time && !r.nova) gate = false;
    return { move: 0, jump: false, attack: false, dash: false };
  };
  const ledgeBox = biome === 'forest' ? world.level.chunk(LevelData.indexAt(LEVEL.ledgeX0 + 1)).boxes.find((b) => b.kind === 'step') : undefined;
  const ledgeTop = ledgeBox ? ledgeBox.cy + ledgeBox.hy : Infinity;
  /** Nearest ground at or after x that is not in a pit or inside a block. */
  // A saved point already on safe footing (a quit from a pool, a bridge's edge) is resumed exactly; only a checkpoint
  // that is not safe is searched forward.
  // Review 23: a saved position outside the range (an old save at x=1309.01, or garbage like 1e100) is clamped into it,
  // then moved to the nearest safe footing either way. The biome start only when there is no usable number at all.
  function footOK(t: number): boolean { // a declaration: safeStart runs at startup, above this line
    const c = world.level.chunk(LevelData.indexAt(t)), h = world.level.height(t);
    return !c.pits.some((p) => t > p.x0 - 1 && t < p.x1 + 1) && !c.boxes.some((b) => Math.abs(t - b.cx) < b.hx + 0.6 && b.cy - b.hy < h + 2);
  }
  function resumeX(x: number): number {
    // Far outside the range is damage, not a stale build's end wall: the start, not the boss arena (review 24).
    // Levels once ran on to x 1376: a save from that stretch resumes at the last rest before the boss, or, with the boss
    // already down, in its arena.
    if (x > RESUME_MAX + 8 && x < 1400) x = saved?.bossDown ? world.level.arena.x0 + 6 : world.level.restSpots().at(-1)!;
    if (!Number.isFinite(x) || x > RESUME_MAX + 8 || x < RESUME_MIN - 8) return safeStart(START_X);
    x = Math.min(RESUME_MAX, Math.max(RESUME_MIN, x));
    if (standable(world.level, x, world.level.height(x) + CHAR_FOOT)) return x; // a save from another layout may lie in a pit or inside a block
    for (let d = 0.25; d <= 64; d += 0.25) for (const t of [x - d, x + d]) if (resumeInLevel(t) && footOK(t)) return t;
    return x;
  }
  function safeStart(x: number): number {
    if (!resumeInLevel(x)) x = START_X;
    for (let t = x; t < x + 64; t += 0.25) if (footOK(t)) return t;
    return x;
  }

  // Fire text over the 3D frame, drawn after post-processing. Menus, prompts, title.
  const ft = new FireText();
  const ui = document.createElement('div');
  ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
  document.body.appendChild(ui);
  let started = !!demo || !!fxMode || q.get('menu') === '0';
  // Review 23: the whole ending sequence blocks every menu (pause, shrine, any other) at the one place menus open.
  let endingActive = (): boolean => false;
  // Review 24: every title action first re-reads the stored run. Newer than the menu's snapshot (another tab saved
  // since): the title is rebuilt from it instead of acting on, or writing, the old one.
  const rebuildTitle = (): void => { logEvent('titleStale'); go(`${location.pathname}?${carry}seed=${seed}`); };
  /** Quality changed on the title: the scene in memory was built for another tier, so a start loads afresh. */
  const tierChanged = (): boolean => !urlTier && (tierSetting() === 'auto' ? autoTier() ?? runtime.tier : tierSetting()) !== runtime.tier;
  const titleStale = (): boolean => { if (started) return false; const on = storedRun(); if (on && on.rev > titleRev) { rebuildTitle(); return true; } return false; };
  const menu = new Menu(ft, ui, music, {
    blocked: () => endingActive(),
    shrine: {
      rows: () => shrineRows(progression),
      motes: () => progression.motes,
      buy: (id) => {
        if (!progression.buy(id)) return;
        seen.add('upgrade');
        applyBoons(); applyArc();
        world.player.setLuminance(luminance);
        if (id === 'energy') game.combat.hp = Math.min(COMBAT.maxHealth, game.combat.hp + 1);
        save();
      },
    },
    newGame: () => {
      if (titleStale()) return;
      // A loaded run is replaced: clear it and load a fresh forest.
      if (saved || biome !== 'forest' || seed !== urlSeed || tierChanged()) { go(`${location.pathname}?${carry}seed=${urlSeed}&menu=0&fresh=1`); return; }
      started = true; menu.close(); gate = true; save();
    },
    continueGame: () => {
      if (titleStale()) return;
      // Quality changed on the title: the scene was built for the old tier, so Continue loads the run afresh on the new one.
      // gate=1: the confirming press may still be held after the reload. The hash keeps a #run= handed over in the URL.
      if (tierChanged()) { go(`${location.pathname}?${carry}seed=${seed}&menu=0&gate=1${location.hash}`); return; }
      started = true; menu.close(); gate = true;
    },
    canNewGamePlus: () => !!saved?.done,
    newGamePlus: () => {
      if (titleStale()) return;
      if (writeRun(titleRev, (rev) => { const ng = saved!.newGamePlus(); ng.rev = rev; return JSON.stringify(ng.toJSON()); }) === 'stale') { rebuildTitle(); return; }
      go(`${location.pathname}?${carry}seed=${seed}&menu=0`);
    },
    canContinue: () => !!saved,
    resume: () => { menu.close(); gate = true; },
    abilityRows: () => abilityRows(progression),
    quit: () => { const q = game.quitPoint(); progression.checkpoint = q.x; progression.checkpointY = q.y; save(); go(`${location.pathname}?${carry}seed=${seed}`); }, // the main menu, never straight back into play
  }, () => live.device);
  const needTimer = new NeedTimer(); let needShown: Need | null = null, needHp = Infinity, ptNeed: Need | null = null, needPrev: Need | null = null;
  let needUsedAct: GameAction = 'attack', needArcCd = 0, needChecks = 0, needUsed = false, needHurt = false, needWon = false, needWellWas = false, needPHp = 0;
  // Per simulation tick (two ticks in a frame each judge their own phase): what was used, dealt and taken in the phase.
  const needTick = (): void => {
    // Only a success satisfies it: the boss hurt (strikes, Arc, Nova), the phase over with a dash used and no hit taken
    // (fences, charges, dives), the boss dragged down (the Well). The action used for nothing is a miss: reminded soon.
    // On the tick a phase ends, what was used and dealt still counts for the phase that ended (read before the new one).
    const need = started && !leaving && boss.s.mode !== 'dead' ? bossNeed(biome, boss.s, game.novaLevel > 0) : null;
    if (need || needPrev) {
      // Judged against the phase at the start of the tick: on the tick a phase changes, what was used belongs to the old one.
      const judged = needPrev?.id === need?.id ? need : needPrev, acts = [judged?.act, judged?.also];
      const used = acts.find((a) => (a === 'dash' && game.combat.dashT > 0) || (a === 'well' && !!game.well) || (a === 'arc' && game.arcCd > needArcCd) || (a === 'nova' && game.nova.t >= 0) || (a === 'attack' && game.strikeChecks > needChecks)); // a swing whose damage check ran in this phase: one that hurts nothing earns the range line // Arc: its cooldown restarting (the bolts are gone by now)
      if (used) { needUsed = true; needUsedAct = used; }
      if (game.combat.hp < needPHp) needHurt = true;
      if (boss.s.hp < needHp) { needWon = true; if (need && needPrev?.id === need.id) needTimer.succeed(need.id); }
      if (need && needWellWas && !game.well && boss.s.mode !== 'downed' && boss.s.mode !== 'open' && acts.includes('well')) needTimer.miss(need.id, 'well'); // the Well closed on nothing
    }
    if (needPrev && needPrev.id !== need?.id) {
      // Any success counts: the boss hurt (a Nova at the Heart ending in a flare too), a clean dash, or dragged down.
      const ok = needWon || (needPrev.act === 'dash' && needUsed && !needHurt) || ((needPrev.act === 'well' || needPrev.also === 'well') && (boss.s.mode === 'downed' || boss.s.mode === 'open'));
      if (ok) needTimer.succeed(needPrev.id); else if (needUsed) needTimer.miss(needPrev.id, needUsedAct);
      needUsed = needHurt = needWon = false;
    }
    needPrev = need; needChecks = game.strikeChecks; needArcCd = game.arcCd; needHp = boss.s.hp; needPHp = game.combat.hp; needWellWas = !!game.well;
  };
  const promptHUD = new PromptHUD(ft, biome === 'city' ? 'The city drowned in the dark. Light its lamps again.' : biome === 'caverns' ? 'Deep under the city the crystals sleep. Wake them.' : biome === 'peaks' ? 'Above the clouds the beacons are cold. Light them through the storm.' : biome === 'core' ? 'Beneath everything, the heart of the world is going out. Outshine it.' : undefined);
  promptHUD.avoid = () => [...document.querySelectorAll('.lt-btn')].filter((e) => !e.classList.contains('hide')).map((e) => e.getBoundingClientRect()).filter((r) => r.width > 0);
  const moteCounter = new MoteCounter(ft);
  const health = new HealthHUD(ui), powerCard = new PowerCard(ui), cardPowers = new Set(progression.powers); // a power won here shows its card once
  // ?motes=N: start with N motes banked (debug and demos: a pickup's effect on Luminance is steepest mid-curve).
  if (q.get('motes')) progression.collect(Math.max(0, Number(q.get('motes')) || 0));
  game.dashUnlocked = progression.powers.has('dash') || (!!demo && DEMOS[demo].steps.some((st) => st.dash)); // demos of the dash unlock it
  // Shrines: at every rest spot and before the boss arena. Shown only near the body. Interact (E, or Y) at one opens its menu.
  let shrinePlace = (_x: number) => {};
  const shrineXs = [...world.level.restSpots().map((r) => r - 2.4), world.level.arena.x0 - 3];
  const shrines = shrineXs.map((x) => {
    const g = buildShrine(world.stone, biome);
    g.position.set(x, world.ground.height(x) - 0.05, -0.6);
    scene.add(g);
    return { x, g, when: (): boolean => true };
  });
  { // the shrine the boss's death raises, where it fell (inside the arena, clear of the end wall)
    const g = buildShrine(world.stone, biome);
    const sh = { x: 0, g, when: () => bossDeadT > 1.5 };
    g.visible = false; scene.add(g); shrines.push(sh);
    shrinePlace = (x: number) => { sh.x = Math.min(arena.x1 - 5, Math.max(arena.x0 + 6, x)); g.position.set(sh.x, world.ground.height(sh.x) - 0.05, -0.6); };
  }
  let interactKey = false, padY = false;
  on(window, 'keydown', (e) => { if (e.code === 'KeyE' && !e.repeat) interactKey = true; });
  applyBoons(); game.combat.hp = COMBAT.maxHealth; // made before the upgrades set the maximum: start full
  if (saved && progression.bossDown) { restoreBossDown(); if (biome === 'core') bossDeadT = 0; else { bossDeadT = 15; shrinePlace(Math.min(arena.x1 - 5, progression.shrineX ?? boss.s.x)); } } // past the power's announcement: it was made before the save
  // The city follows the forest: its lessons are already learned, only Arc is still to come.
  const seen = new Set<string>(biome !== 'forest' ? ['move', 'jump', 'shortHop', 'wallSlide', 'wallJump', 'ledge', 'attack', 'dash', 'mote', 'shrine', 'upgrade', 'relight', ...(biome === 'caverns' || biome === 'peaks' ? ['arc'] : []), ...(biome === 'peaks' || biome === 'core' ? ['well'] : []), ...(biome === 'core' ? ['arc', 'dilation'] : [])] : []);
  for (const t of progression.techs) seen.add(`tech:${t}`); // techniques crossed with earlier in the run (saved)
  if (progression.walked) seen.add('move'); // walked earlier in this run (saved): Continue does not teach walking again
  if (screenParam) menu.show(screenParam as 'main');
  else if (started) menu.close();
  else menu.show('main');
  // Audio starts (or resumes, after a phone lock or an interruption) on any trusted gesture, every time it is needed.
  const gestureStart = () => { if (music.state !== 'running') music.start(); };
  for (const ev of ['pointerdown', 'keydown', 'touchend', 'click']) on(window, ev, gestureStart);
  // Also on every pad button edge and once at load: where the browser allows it (a sticky activation, a site it trusts,
  // a browser that counts the pad), sound starts with no key at all; where it refuses, resume() simply stays suspended.
  live.onPadEdge = gestureStart;
  // At load only where the browser does not report the page unactivated (Chromium says so, and would only log a warning).
  if (navigator.userActivation?.hasBeenActive !== false) gestureStart();
  // Browsers start sound only on a key, click or tap: a gamepad press is not one (HTML user activation), and every biome
  // is a new page. Until sound runs, a quiet corner note says how to get it, so a controller-only player is not left in
  // silence without knowing why.
  const soundNote = Object.assign(document.createElement('div'), { textContent: 'Press any key or tap once for sound', style: 'position:fixed;right:max(12px,env(safe-area-inset-right));bottom:max(10px,env(safe-area-inset-bottom));color:#f3c58a;opacity:0.75;font:italic 14px Georgia,serif;pointer-events:none;display:none;text-shadow:0 0 6px #000' });
  document.body.append(soundNote);
  music.setLuminance(luminance);


  // Shader warm-up behind the menu: renderer.compile skips hidden objects (a boss's attack marks, power-up visuals), and
  // a program first drawn mid-fight stalls the frame while the driver finishes it (~50 ms). So once, early, every object
  // in the scene is drawn (shown, unculled, with its shadows) into the composer's buffer, then put back as it was.
  function prewarmHidden(): void {
    const changed: [THREE.Object3D, boolean, boolean][] = [];
    // Lights stay as they are: a hidden light shown would compile a light-count variant play never uses.
    scene.traverse((o) => { if ((o as THREE.Light).isLight) return; changed.push([o, o.visible, o.frustumCulled]); o.visible = true; o.frustumCulled = false; });
    renderer.shadowMap.needsUpdate = true;
    post.composer.render(); // the whole chain: the normal pass's variants too
    for (const [o, v, f] of changed) { o.visible = v; o.frustumCulled = f; }
    renderer.shadowMap.needsUpdate = true;
  }

  // Low tier: contact shadows under the hero and the nearest foes, drawn into the ground's own shader (an overlay mesh
  // is washed out by the fog pass that follows). Elsewhere the shadow maps carry them.
  const blobNear: THREE.Object3D[] = [];
  const placeBlobs = (on: boolean): void => {
    const slots = worldUniforms.uBlobs.value; let n = 0;
    // feet: where a figure stands (the grounded hero's own soles: no lookup at a deck's lip); else the footing under it.
    const put = (x: number, y: number, z: number, r: number, feet?: number) => { const gy = feet ?? footing(world.level, x, y, game.lifts),
      h = Math.max(0, y - gy); if (h < 3) slots[n++].set(x, gy, z, r / (1 + h * 0.3)); };
    if (on) {
      const gp = world.player.group.position; put(gp.x, gp.y, gp.z, 0.6, game.phys.contacts.grounded ? game.y - CHAR_FOOT : undefined);
      const cx = gp.x;
      // Only foes within 14 m are gathered (a handful), the nearest placed first, until the slots are full.
      blobNear.length = 0;
      for (const L of [crawlers.list, flyers.list] as { active: boolean; mesh: THREE.Object3D; s: { mode: string } }[][]) for (const e of L) if (e.active && e.mesh.visible && e.s.mode !== 'dead' && Math.abs(e.mesh.position.x - cx) < 14) blobNear.push(e.mesh);
      blobNear.sort((a, b) => Math.abs(a.position.x - cx) - Math.abs(b.position.x - cx));
      for (const m of blobNear) { if (n >= slots.length) break; put(m.position.x, m.position.y, m.position.z, 0.95); }
    }
    for (let i = n; i < slots.length; i++) slots[i].w = 0;
  };

  // Dynamic resolution: the render scale follows the frame rate (see DynamicResolution). Off for captures and benches
  // (?dyn=0, step, still); ?scale=<0.5..1> pins a scale.
  const dynres = new DynamicResolution((s) => { renderer.setPixelRatio(s); resize(); });
  // A later biome heavier than the one benchmarked: the lowest scale still misses, so the automatic tier steps down, from
  // the next page load (the next biome, or a reload); a tier chosen in settings or the URL is the player's to keep.
  /** A cheaper tier, now, without a reload: the passes it drops go off, the shadows it drops stop (the moon's map
   * shrinks); fog resolution and SSR materials follow at the next load, when the stored automatic tier is read. */
  function stepTier(to: Tier): void {
    // The Forest's near ground falls away steeply on Low (cheaper): the loaded chunks are rebuilt with it (no seam
    // against chunks built before); the play strip and its colliders keep their shape.
    if (to === 'low') { world.dressing.boulders = false; if (world.ground.setSteep) { world.ground.setSteep(true); stream.rebuildNear(); } crawlers.bare(); }
    if (to === 'low' && plinths.length) { for (const p of plinths.splice(0)) scene.remove(p); plinthGeo.dispose(); }
    Object.assign(quality, QUALITY[to]); // post.motion() and every other reader see the new tier from this frame on
    post.passes.normal.enabled = post.passes.ssao.enabled = quality.ssao && runtime.caps.float32;
    post.passes.dof.enabled = quality.dof; post.passes.motion.enabled = quality.motionBlur;
    // Passes the new tier never draws are disposed (their programs and buffers go), as a fresh load never made them.
    // Tier steps only go down in play, so nothing disposed here comes back.
    for (const [k, off] of [['ssao', !post.passes.ssao.enabled], ['normal', !post.passes.normal.enabled], ['dof', !quality.dof], ['motion', !quality.motionBlur]] as const) if (off) (post.passes[k] as unknown as { dispose(): void }).dispose();
    // Shadows as a fresh load of the tier sets them: the player's lights cast or not (their maps freed when not), the
    // moon's map at the tier's size, or (low) no shadow maps at all and the blob under the figure.
    for (const l of [world.player.light, world.player.leak]) { l.castShadow = quality.playerShadow; if (!l.castShadow && l.shadow.map) { l.shadow.map.dispose(); l.shadow.map = null; } }
    renderer.shadowMap.enabled = quality.moonShadow > 0;
    const ms = quality.moonShadow || world.moon.shadow.mapSize.x;
    if (world.moon.shadow.mapSize.x !== ms || !quality.moonShadow) { world.moon.shadow.mapSize.set(ms, ms); world.moon.shadow.map?.dispose(); world.moon.shadow.map = null; }
    volumetric.setTier(quality.vol as 0 | 2 | 4, quality.playerShadow); // fog march resolution and shafts
    setWaterSSR(quality.ssr);
    fx.setTier(to); // particle capacity, spawn rings and state buffers, as a fresh load of that tier
    releasePrograms([scene, post.composer.passes, post, fx, volumetric, world, relightFx, motes, tele]); releaseShadowPrograms(); // only the new tier's programs are compiled again
    logEvent('tierDown', { from: runtime.tier, to }); runtime.tier = to;
    compileAll(); prewarmHidden(); // the new tier's programs, hidden objects' (a visible telegraph's) included, before the next frame draws
  }
  // Every tier step during play waits for a frame with no warning drawn, judged after this frame's simulation (a
  // recompile hitch inside a warning costs a dodge); an automatic drop still waiting is dropped if the frame rate
  // recovers meanwhile. stepWhenClear runs after tele.update.
  let tierDue = false, benchDue: Tier | null = null;
  dynres.onFloor = () => { if (tierFrom.startsWith('auto') && runtime.tier !== 'low') tierDue = true; };
  function stepWhenClear(): void {
    if (tele.drawn.length > 0) return;
    if (benchDue) { const to = benchDue; benchDue = null; stepTier(to); }
    if (!tierDue) return;
    tierDue = false;
    if (dynres.recovered || !tierFrom.startsWith('auto') || runtime.tier === 'low') return;
    const down: Tier = runtime.tier === 'high' ? 'medium' : 'low';
    setAutoTier(down); console.info(`Lumen: ${runtime.tier} cannot hold the target here; ${down} now`);
    stepTier(down); dynres.reset();
  };
  const dynOn = q.get('dyn') !== '0' && !stepMode && !still && q.get('scale') === null;
  if (q.get('scale') !== null) renderer.setPixelRatio(THREE.MathUtils.clamp(Number(q.get('scale')) || 1, 0.5, 1));
  // Load benchmark: with no tier chosen yet on this device, the first 90 frames after the shaders settle (behind the
  // menu) are timed on high; the median picks the tier, it is remembered, and the page restarts on it if it is lower.
  const loadBench = !urlTier && setTier === 'auto' && !autoTier() && !stepMode && !still && !demo && !fxMode && q.get('bench') === null;
  const loadTimes: number[] = [];
  dynres.enabled = dynOn && !loadBench; // not while the load benchmark times full resolution
  function loadBenchFrame(dtMs: number): void {
    if (frames < 40 || loadTimes.length >= 90) return;
    loadTimes.push(dtMs);
    if (loadTimes.length < 90) return;
    const p50 = [...loadTimes].sort((a, b) => a - b)[45];
    // A phone (30 fps target) gets high only with room to spare (holding 60 on it: heat and battery will eat the rest),
    // medium if it holds about 25-30 there, else low; a desktop keeps the 60 fps rule and dynamic resolution's margin.
    const coarse = TARGET_MS > 20;
    const pick: Tier = p50 <= (coarse ? 21 : TARGET_MS * 1.3) ? 'high' : p50 <= (coarse ? 40 : TARGET_MS * 2.2) ? 'medium' : 'low';
    console.info(`Lumen load benchmark: p50 ${p50.toFixed(1)} ms on high: ${pick}`);
    setAutoTier(pick); tierFrom = 'auto';
    // Restart on the lower tier only if the pick was stored (blocked storage would restart forever): else stay, with
    // dynamic resolution doing what it can.
    // Behind the menu, restart on it; once play has begun (New Game pressed while measuring), never reload under the
    // player: step down in place and let the next load take the rest.
    if (pick !== tier && !started && autoTier() === pick) go(location.href);
    else { if (TIERS.indexOf(pick) > TIERS.indexOf(tier)) benchDue = pick; dynres.enabled = dynOn; }
  }

  function resize(): void {
    camera.aspect = window.innerWidth / window.innerHeight;
    // Narrow screens (a phone upright) widen the lens so at least a 1.2:1 slice of the play plane stays in view: the far
    // rim of a jump or a dash channel is seen before it is needed.
    const minAspect = 1.2, r = Math.PI / 180;
    camera.fov = camera.aspect >= minAspect ? baseFov : 2 * Math.atan(Math.tan(baseFov * r / 2) * minAspect / camera.aspect) / r;
    game.viewHalfH = Math.abs(game.baseZ) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); // at once on a resize or turn, before the next step
    touch.layout(window.innerWidth, window.innerHeight);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    post.pinSSAO(window.innerWidth, window.innerHeight);
    post.composer.setSize(window.innerWidth, window.innerHeight);
    // After a resize the composer's stable depth target comes back incomplete (attachments of different sizes: the depth
    // blit fails every frame and the picture smears; any window resize did this before dynamic resolution made it
    // routine). Rebuild its depth targets at the new size and hand the passes the new depth texture.
    const c = post.composer as unknown as { inputBuffer: THREE.WebGLRenderTarget; outputBuffer: THREE.WebGLRenderTarget; depthRenderTarget: THREE.WebGLRenderTarget | null; passes: { setDepthTexture(t: THREE.Texture): void }[]; createDepthTexture(): void };
    if (c.depthRenderTarget) {
      for (const rt of [c.inputBuffer, c.outputBuffer, c.depthRenderTarget]) rt.depthTexture?.dispose();
      c.depthRenderTarget.dispose();
      c.createDepthTexture();
      for (const pass of c.passes) pass.setDepthTexture(c.depthRenderTarget.depthTexture!);
    }
    ft.resize(window.innerWidth, window.innerHeight);
    menu.resize(window.innerWidth, window.innerHeight);
  }
  on(window, 'resize', resize);
  on(window.visualViewport, 'resize', resize); // phone toolbars and rotation
  on(window, 'orientationchange', () => later(resize, 150));
  resize();
  menu.setLuminance(luminance);

  // Debug overlay (F3): frame time, draw calls, seed, tier-free state, player state.
  const overlay = document.createElement('pre');
  overlay.style.cssText = 'position:fixed;left:8px;top:8px;margin:0;padding:6px 8px;font:12px/1.4 ui-monospace,monospace;color:#e8d9c0;background:rgba(0,0,0,0.55);pointer-events:none;display:none;white-space:pre';
  document.body.appendChild(overlay);
  let overlayOn = q.get('overlay') === '1';
  overlay.style.display = overlayOn ? 'block' : 'none';
  on(window, 'keydown', (e) => {
    if (e.code === 'F3') { overlayOn = !overlayOn; overlay.style.display = overlayOn ? 'block' : 'none'; e.preventDefault(); }
  });

  // Particles: the forest's embers, smoke, ash and dust; the player's trail of motes; scripted debug effects.
  let worldT = 0;
  const forestFx = biome === 'city' ? cityFx(fx, world as City, stream, progression.relit) : biome === 'caverns' ? cavernFx(fx, world as Caverns, stream, progression.relit) : biome === 'peaks' ? peaksFx(fx, world as Peaks, stream, () => game.worldTime) : biome === 'core' ? coreFx(fx, world as Core, stream, () => worldT) : ashForestFx(fx, world as AshForest, stream);
  const trailTemp = 1500 + 2900 * Math.pow(luminance, 0.9) + 600;
  const trail = fx.emitter('mote', spawnParams({ bx: 0.22, by: 0.45, bz: 0.15, vy: 0.2, velSpread: 0.35, temperature: trailTemp, brightness: 4 + 26 * luminance, life: 1.6 + 1.6 * luminance, size: 0.007 }), 3 + 70 * luminance);
  const fxP = spawnParams();
  // Flare Dash trail: hot motes and sparks streaming off the figure, and embers it kindles as it passes.
  const dashTrail = fx.emitter('mote', spawnParams({ bx: 0.3, by: 0.12, bz: 0.06, velSpread: 0.25, temperature: 5200, brightness: 40, life: 0.22, size: 0.008 }), 700, 4);
  const dashSparks = fx.emitter('spark', spawnParams({ bx: 0.3, by: 0.25, bz: 0.08, vy: 0.6, velSpread: 1.2, temperature: 4200, brightness: 45, life: 0.35, size: 0.005 }), 420, 3);
  const dashEmbers = fx.emitter('ember', spawnParams({ bx: 0.4, by: 0.05, bz: 0.4, vy: 1.6, velSpread: 0.9, temperature: 1900, brightness: 30, life: 2.4, size: 0.011 }), 160, 2);
  for (const e of [dashTrail, dashSparks, dashEmbers]) e.active = false;
  const hitP = spawnParams();
  // Progression and motes: level motes are placed by the generator (deterministic per seed) and spawn when near;
  // collected ids are kept, so they stay gone. Enemies drop two motes on death.
  const motes = new Motes(fx, scene);
  if (fresh && q.get('menu') === '0') save(); // the new run has begun: now it replaces the old one
  // Plants stand only on ground that shows: not down a pit (under its lava, water or dark), only on the rims around it.
  const relightFx = new RelightFx(fx, scene, (x) => { const h = world.ground.height(x); return h < world.ground.killY(x) + 0.3 ? NaN : h; }, ({ forest: new THREE.Color(0.3, 0.48, 0.15), city: new THREE.Color(0.28, 0.42, 0.2), caverns: new THREE.Color(0.2, 0.42, 0.5), peaks: new THREE.Color(0.36, 0.44, 0.24), core: new THREE.Color(0.7, 0.36, 0.12) } as const)[biome]); // plants regrow: moss, weeds, glow-fronds, alpine grass, ember flowers
  // Ids name this layout ('n'): a save made on an older one keeps its ids, which match nothing here and hide no mote.
  const levelMotes: { id: string; x: number; y: number; side: boolean }[] = [];
  for (let i = 0; i < LEVEL_CHUNKS; i++) for (const m of world.level.chunk(i).motes) levelMotes.push({ id: `${biome === 'forest' ? '' : biome + ':'}n${m.x.toFixed(2)}`, ...m });
  let fxNext = 0.4;
  if (fxMode === 'stress') {
    const life = 3;
    // Fills both rings: embers in the burst ring (75 %), dust in the ambient ring (25 %).
    for (const [type, share] of [['ember', 0.75], ['dust', 0.25]] as const) {
      const rate = (fx.capacity * share) / (life * 0.65); // over-emits: the rings wrap and stay full
      fx.emitter(type, spawnParams({ y: 1, bx: 10, by: 3, bz: 6, vy: 0.3, velSpread: 1, temperature: 2200, brightness: 3, life, size: 0.008 }), rate, Math.ceil(rate / 60));
    }
  }
  fx.onTick = (t) => {
    if (!fxMode || fxMode === 'stress' || t < fxNext) return;
    const x = game.x, g = world.ground.height(x);
    const all = fxMode === 'all';
    if (fxMode === 'sparks' || all) {
      Object.assign(fxP, { x: x + 1.3, y: g + 2.3, z: 0.2, bx: 0.05, by: 0.05, bz: 0.05, vx: 1.2, vy: -1.5, vz: 0, velSpread: 4.5, temperature: 3300, brightness: 40, life: 1.6, size: 0.006, resting: false, randomAge: false });
      fx.burst('spark', 380, fxP);
    }
    if (fxMode === 'embers' || all) {
      Object.assign(fxP, { x: x + 1.2, y: g + 1.0, z: 0.2, bx: 0.2, by: 0.2, bz: 0.1, vx: 0.3, vy: 2.0, vz: 0, velSpread: 1.5, temperature: 1000, brightness: 60, life: 8, size: 0.012, resting: false, randomAge: false });
      fx.burst('ember', 160, fxP);
    }
    if (fxMode === 'smoke' || all) {
      Object.assign(fxP, { x: x + 0.9, y: g + 0.3, z: 0.1, bx: 0.3, by: 0.1, bz: 0.2, vx: 0, vy: 0.35, vz: 0, velSpread: 0.15, temperature: 0, brightness: 1, life: 9, size: 0.35, resting: false, randomAge: false });
      fx.burst('smoke', 24, fxP);
    }
    if (fxMode === 'shockwave' || all) fx.shockwave(x + 2.5, g, 0, 1);
    fxNext = t + (fxMode === 'sparks' ? 1.5 : 3);
  };
  // Compile every program the level can need now, for the target the scene really renders into (the composer's linear
  // buffer): a block mesh stands in for blocks not yet streamed; crawlers all exist from load. No compiles mid-play.
  function compileAll(): void {
    fx.compile();
    const sg = new THREE.BoxGeometry(2, 2, 2); sg.deleteAttribute('uv'); // blocks carry position and normal only
    const sample = new THREE.Mesh(sg, world.stone);
    sample.position.set(startX, world.ground.height(startX) - 40, -2); sample.castShadow = sample.receiveShadow = true;
    scene.add(sample);
    renderer.setRenderTarget(post.composer.inputBuffer);
    renderer.compile(scene, camera);
    renderer.setRenderTarget(null);
    scene.remove(sample); sample.geometry.dispose();
  }
  compileAll();
  if (q.get('nocloak') === '1') world.player.setCloakVisible(false);
  const ptPx = new Uint8Array(4); let ptLum = -1;
  // Playtest API: what the in-page agent and the harness read (game state, level data, this biome's boss fighter).
  (window.__lumen as unknown as Record<string, unknown>).pt = {
    game, level: world.level, arena, sealMesh, biome, tier, boss, resumeX, resumeOK: (x: number) => resumeInLevel(x), standable: (x: number, y: number) => standable(world.level, x, y), resumeMax: RESUME_MAX, bossInput, progression, menu, shrines, crawlers, flyers, novaX, novaOrb, live, touch, seed,
    plan: () => import('./world/plan'), // the route follower the playtest agent plays by, fetched only when asked for
    drop, save, load: playtest.load, events: playtest.events, setTick: (f: ((t: number) => void) | null) => { playtest.tick = f; },
    music, get leaving() { return leaving; }, get techs() { return [...progression.techs]; }, get promptText() { return promptHUD.text; }, get promptRect() { return promptHUD.rect; }, get promptPx() { return promptHUD.px; }, get tierDue() { return tierDue; }, needMissed: () => [...needTimer.missed], crawlerXs: () => crawlers.list.filter((k) => k.s.mode !== 'dead').map((k) => k.x),
    forcePrompt: (t: string) => { promptHUD.forced = t; },
    /** Every line the prompts can show on a phone in this biome: the lessons, each boss need and each miss line. */
    promptStrings: () => {
      const out = new Set<string>(), dev = 'touch' as const, keys = (t: string, a: GameAction, b?: GameAction) => t.replace('{key}', actionKeys(a, dev)).replace('{key2}', b ? actionKeys(b, dev) : '');
      const ctx = { device: dev, seen: new Set<string>(), need: 'N' } as unknown as Parameters<(typeof PROMPTS)[number]['text']>[1];
      for (const p of PROMPTS) if (p.id !== 'need' && p.id !== 'cross' && p.id !== 'crossNow') out.add(p.text(dev, ctx)); // a throw is a fixture gap: let it fail
      for (const t of Object.keys(CROSS) as Tech[]) if (t !== 'walk') out.add(CROSS[t](dev)); // every crossing lesson
      const MODES = 'bolt boltTele charge chargeTele dive diveTele drift fall fallTele fence fenceTele flare flareTele gale galeTele grounded hover open rain rainTele recover roar sing singTele slam slamTele spear spearTele stagger stalk stuck stunned surface sweep sweepTele soar downed'.split(' ');
      for (const mode of MODES) for (const y of [0.5, 1, 1.6, 2.4, 3, 5, 9]) for (const phase of [0, 1, 2]) for (const nova of [false, true]) {
        const n = bossNeed(biome, { ...boss.s, mode, y, phase } as typeof boss.s, nova); if (!n) continue;
        out.add(keys(n.say, n.act, n.also)); for (const [a, m] of Object.entries(MISS)) if (m) out.add(keys(m, a as GameAction));
      }
      return [...out];
    }, screenY: (x: number, y: number) => { const v = new THREE.Vector3(x, y, 0).project(camera); return (1 - v.y) / 2 * window.innerHeight; }, get lightDistance() { return world.player.light.distance; }, get need() { return ptNeed; }, get prompt() { return needShown?.id ?? null; }, get bossDeadT() { return bossDeadT; }, get started() { return started; }, get lum() { return ptLum; },
    get veil() { return Number(veil.style.opacity || 0); }, get flood() { return Number(flood.style.opacity || 0); },
    mem: () => ({ ...renderer.info.memory, programs: renderer.info.programs?.length ?? 0, heap: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? 0, draws: drawCalls }),
  };
  window.__lumen.state = () => ({ x: +game.x.toFixed(2), hp: game.combat.hp, motes: progression.motes, total: progression.total, lum: +luminance.toFixed(3), relit: progression.relit.size, boss: boss.s.mode, bossHp: boss.s.hp, bossX: +boss.s.x.toFixed(1), bossMesh: boss.mesh.position.toArray().map((v) => +v.toFixed(1)), bossVis: boss.mesh.visible, phase: boss.s.phase, dash: game.dashUnlocked, flash: biome === 'peaks' ? +(world as Peaks).lightning.flash.toFixed(3) : 0, key: +world.moon.intensity.toFixed(2), py: +game.y.toFixed(2), light: +game.light.toFixed(1), live: motes.debug() });
  const timer = new THREE.Timer();
  timer.connect(document); // a hidden tab's time is not caught up on return
  const tmpV = new THREE.Vector3(), tmpM4 = new THREE.Matrix4();
  let dashGlow = 0;
  let benchFight = false;
  let endLabel: FireLabel | undefined, endAlpha = 0, leaving = false;
  // The closing lines are remade on a resize (a phone turned), each fitted to the width it now has.
  let endMake: (() => FireLabel) | undefined, creditMake: (() => FireLabel) | undefined;
  const endSize = () => Math.min(52, Math.max(24, window.innerHeight * 0.05));
  function refitEnd(): void {
    if (endLabel && endMake) { ft.remove(endLabel); endLabel = endMake(); } // off the text scene, not only freed
    if (creditLabel && creditMake) { ft.remove(creditLabel); creditLabel = creditMake(); }
  }
  on(window, 'resize', refitEnd); on(window.visualViewport, 'resize', refitEnd);
  // The ending (the core): the heart out-shone. White floods the screen as it swells (already rising with its fill
  // during the fight), then ebbs on the relit world: every landmark burning, full Luminance. The closing line in radiance
  // text, a credits line, then back to the menu, where New Game Plus is offered.
  const flood = Object.assign(document.createElement('div'), { style: 'position:fixed;inset:0;background:#fff6e6;opacity:0;pointer-events:none' });
  document.body.appendChild(flood);
  let creditLabel: FireLabel | undefined, creditAlpha = 0;
  let endedAt = -1, relitAll = false;
  // The ending plays from the heart's fall to the fade out: no pause then (review 22: the white flood sits over the menu).
  // From the heart's fall (or a load with the Core's boss already down) through the final fade to the title.
  endingActive = (): boolean => started && biome === 'core' && (endedAt >= 0 || bossDeadT >= 0);
  function ending(dt: number): void {
    if (endedAt < 0) endedAt = game.simTime - bossDeadT;
    const t = bossDeadT = game.simTime - endedAt, H = HEART.deathTime; // on the simulation clock (step captures advance it in leaps)
    flood.style.opacity = String(t < H ? THREE.MathUtils.smoothstep(t, 0, H - 1) : 1 - THREE.MathUtils.smoothstep(t, H + 0.5, H + 4.5));
    if (t >= H && !relitAll) { relitAll = true; for (const id of stream.landmarks.keys()) progression.relit.add(id); save(); }
    const size = Math.min(52, Math.max(24, window.innerHeight * 0.05));
    if (!endLabel && t > H + 2.5) { endMake = () => fitLabel('The heart of the world burns again, and the light is yours', endSize(), styleForLuminance(1), window.innerWidth); endLabel = endMake(); }
    if (!creditLabel && t > H + 9) { creditMake = () => fitLabel('Lumen   ·   made by light and hand   ·   thank you for playing', endSize() * 0.6, styleForLuminance(1), window.innerWidth); creditLabel = creditMake(); }
    if (creditLabel) { creditAlpha = Math.min(1, creditAlpha + dt * 0.5); creditLabel.alpha = creditAlpha * (1 - THREE.MathUtils.smoothstep(t, H + 17, H + 19)); ft.add(creditLabel, window.innerWidth / 2, window.innerHeight * 0.4); }
    if (t > H + 19 && !leaving) {
      leaving = true; live.clear(); logEvent('ending'); veil.style.transition = 'opacity 1.5s ease-in'; veil.style.opacity = '1';
      later(() => { go(`${location.pathname}?${carry}seed=${seed}`); }, 1600);
    }
  }
  const glide = q.get('glide') !== null ? Number(q.get('glide')) : -1;
  let glideT0 = Infinity, programs0 = 0;
  const streamStats = { still: [] as number[], moving: [] as number[], work: [] as number[] };
  let frames = 0;
  let cpuMs = 0, drawCalls = 0;
  // Hidden tab: pause, drop held input; the timer (connected to the document) restarts its baseline on return.
  // Built while the tab is hidden (hidden during the fade before it): the new biome opens on the pause menu.
  let pauseOnStart = document.hidden || hidDuringSwap; hidDuringSwap = false; // hidden at any point of the swap
  on(document, 'visibilitychange', () => {
    live.clear();
    if (document.hidden && leaving) hidDuringSwap = true;
    if (document.hidden && started && !leaving) save(); // motes and relights since the last checkpoint are kept
    if (document.hidden && started && !menu.open && !leaving) menu.show('pause');
  });
  // Everything Luminance drives: the player light (intensity, radius, colour), the mote trail, bloom, the grade's
  // saturation (rebuilt only when it moves by 0.02), the world's glow, the music. Called only while the value changes.
  let applied = -1, satApplied = -1, radiusApplied = 1;
  function applyLuminance(l: number): void {
    luminance = applied = l; radiusApplied = world.player.radiusK;
    world.player.setLuminance(l);
    worldUniforms.uGlow.value = 0.6 + 1.2 * l;
    worldUniforms.uWindows.value = 0.035 + 0.12 * l; // the drowned city's windows come on as Luminance rises
    post.bloom.intensity = 0.7 + 0.9 * l;
    const sat = 0.8 + 0.55 * l;
    if (Math.abs(sat - satApplied) > 0.02) { post.setSaturation(sat); satApplied = sat; }
    trail.rate = 3 + 70 * l;
    trail.p.temperature = 1500 + 2900 * Math.pow(l, 0.9) + 600;
    trail.p.brightness = 4 + 26 * l;
    trail.p.life = 1.6 + 1.6 * l;
    music.setLuminance(l);
    menu.setLuminance(l);
    if (biome === 'core') (world as Core).star.uniforms.uLum.value = l;
  }
  function frame(): void {
    if (!alive) return;
    requestAnimationFrame(frame); // first: a throw below (a failed storage write, anything) never stops the loop
    if (pauseOnStart && started && !menu.open) { pauseOnStart = false; menu.show('pause'); }
    if (contextLost) return;
    const f0 = performance.now();
    timer.update();
    const dt = stepMode ? Math.max(0, window.__lumen.target - game.simTime + 1e-6) : timer.getDelta() * speed;
    const t = still ? 0 : stepMode ? game.simTime : timer.getElapsed();
    const frameMs = timer.getDelta() * 1000;
    if (!stepMode) { dynres.update(frameMs); if (loadBench) loadBenchFrame(frameMs); }
    // The world's clock (Time Dilation slows it): shaders, weather and lightning run on it; the figure and the HUD do not.
    worldT = still ? 0 : stepMode ? game.worldTime : worldT + dt * (started && !menu.open ? game.worldScale : 1);
    worldUniforms.uTime.value = worldT;
    ft.setTime(t);
    post.grain.uniforms.get('frameIndex')!.value = still ? 0 : Math.floor(t * 24);

    // Every press is read once, by whoever owns input now: an open menu, else play (Start or Esc pauses; never
    // during a transition, whose fade owns the screen).
    for (const p of live.presses()) {
      if (menu.open) { if (p.menu) menu.handle(p.menu); }
      else if (started && p.pause && !leaving) menu.show('pause');
    }
    if (menu.open && !menuWasOpen) game.interrupt();
    menuWasOpen = menu.open;
    const running = started && !menu.open && !leaving; // a transition owns the screen: the world holds still behind the veil
    // The presses of every tick this frame (OR-ed: a press on any tick shows in the meter, not only the last one's).
    const framePress = { arc: false, well: false, time: false, nova: false };
    const alpha = running ? game.advance(dt, (t) => { const r = sample(t); framePress.arc ||= !!r.arc; framePress.well ||= !!r.well; framePress.time ||= !!r.time; framePress.nova ||= !!r.nova; return r; }) : 1;
    if (frames % 15 === 0) { const off = music.state !== 'running' && !navigator.webdriver; /* not in automated captures */ if (soundNote.style.display !== (off ? 'block' : 'none')) soundNote.style.display = off ? 'block' : 'none'; }
    // Saved every few seconds of play when something was earned (motes, relights, buys): a killed tab loses little.
    if (running && game.simTime - autoSaveT > 4) {
      autoSaveT = game.simTime;
      const sig = `${motes.pending()}/${progression.motes}/${progression.total}/${progression.relit.size}/${progression.taken.size}/${Object.values(progression.upgrades).join()}/${[...game.ups].sort().join()}/${progression.techs.size}/${progression.upsTaken.size}`; // a pickup or a spent Phoenix too
      if (sig !== autoSig) { autoSig = sig; save(); }
    }
    if (running) {
      const ev = game.drainEvents();
      if (ev.attack) { const o = music.effectsBus(); if (o) sfxAttack(o); seen.add('attack'); }
      if (ev.dash) { const o = music.effectsBus(); if (o) sfxDash(o); seen.add('dash'); fx.windImpulse(game.x, game.y, 0, 4, 16); }
      if (ev.arc && game.arcBolts) {
        arcBolts?.fire(game.arcBolts); seen.add('arc');
        const o = music.effectsBus(); if (o) sfxArc(o, game.arcBolts.length);
        world.player.flashAt(game.x, game.y + 0.4, 40);
        for (const [, , x, y] of game.arcBolts) fx.burst('spark', 24, Object.assign(hitP, { x, y, z: 0.1, bx: 0.05, by: 0.05, bz: 0.05, vx: 0, vy: 1, vz: 0, velSpread: 6, temperature: 9000, brightness: 50, life: 0.35, size: 0.005, resting: false, randomAge: false }));
        game.arcBolts = null;
      }
      // Every impact: sparks, a refraction ring and aberration, and its sound (hit-stop, shake and flash are the game's).
      game.drainKills((x, y) => drop(x, y, KILL_MOTES[biome] ?? 2));
      if (game.swarmBolt) { // Swarm: a thread of sparks from the circling motes to what they struck
        const [x0, y0, x1, y1] = game.swarmBolt; game.swarmBolt = null;
        for (let k = 0; k <= 4; k++) fx.burst('spark', 6, Object.assign(hitP, { x: x0 + (x1 - x0) * k / 4, y: y0 + (y1 - y0) * k / 4, z: 0.1, bx: 0.04, by: 0.04, bz: 0.04, vx: 0, vy: 0.5, vz: 0, velSpread: 2, temperature: 6000, brightness: 35, life: 0.25, size: 0.005, resting: false, randomAge: false }));
      }
      game.drainImpacts((i) => {
        const dir = i.kind === 'hurt' ? -game.facing : Math.sign(i.x - game.x) || game.facing;
        fx.burst('spark', i.kind === 'kill' ? 50 : 60, Object.assign(hitP, { x: i.x, y: i.y, z: 0.15, bx: 0.08, by: 0.08, bz: 0.05, vx: 3.2 * dir, vy: 1.6, vz: 0, velSpread: 5, temperature: i.kind === 'hurt' ? 2600 : 3800, brightness: 40, life: 0.5, size: 0.006, resting: false, randomAge: false }));
        const v = tmpV.set(i.x, i.y, 0).project(camera);
        post.impacts.hit(v.x * 0.5 + 0.5, v.y * 0.5 + 0.5, i.strength);
        const o = music.effectsBus();
        if (o) { if (i.kind === 'kill') sfxEnemyDeath(o); if (i.kind !== 'hurt') sfxHit(o); }
      });
      if (ev.jump) seen.add('jump');
      if (ev.wallJump) seen.add('wallJump');
      if (ev.wallSlide) seen.add('wallSlide');
      if (ev.shortHop) seen.add('shortHop');
      if (game.gravityK < 1 && !game.grounded && game.move.vy < 0) seen.add('light'); // soared in a light zone
      // The crossing under way: entered at its start, made when the body is past its end; the technique counts only
      // if it was used on the way (an air dash, a lift ridden, a wall kicked off, a held jump's height).
      // Every crossing whose span holds the body is under way at once (overlapping ones too: a wall climb inside the
      // span of the jump before it is credited to the wall jump).
      for (const k of crossings) if (game.x >= k.x0 - 1 && game.x <= k.x1 + 1 && !crossing.has(k)) crossing.set(k, { used: false, takeoff: game.y });
      for (const [k, st] of crossing) {
        const t = k.tech;
        if ((t === 'jumpdash' && game.dashing && !game.grounded && game.jumpAir) || (t === 'lift' && game.grounded && game.lifts.some((L) => Math.abs(L.l.cx - game.x) < L.l.hx + 0.2 && Math.abs(game.y - CHAR_FOOT - L.top) < 0.2))
          || (t === 'walljump' && ev.wallJump) || (t === 'hold' && game.y - st.takeoff > ENVELOPE.tapApex + 0.25) || (t === 'jump' && !game.grounded)) st.used = true;
        if (game.x > k.x1 + 0.5 && game.grounded) { if (st.used) { seen.add(`tech:${t}`); progression.techs.add(t); } crossing.delete(k); }
        else if (game.x < k.x0 - 2) crossing.delete(k);
      }
      if (game.gravityK > 1 && ev.jump) seen.add('heavy');
      { const m = mechNear(world.level, game.x); if (m !== lastMech) { if (lastMech && game.x > mechX + 4) seen.add(`mech-${lastMech}`); lastMech = m; mechX = game.x; } } // passed it: learned
      if (game.grounded && game.lifts.some((L) => Math.abs(L.l.cx - game.x) < L.l.hx && Math.abs(game.y - 0.62 - L.top) < 0.15)) seen.add('lift');
      if (Math.abs(game.move.vx) > 1) { seen.add('move'); progression.walked = true; }
      if (game.gust.k > 0.5) gustFelt = true; else if (gustFelt && game.gust.zone !== game.gust.zone) seen.add('gust'); // through a zone that gusted on it
      if (game.grounded && game.x > LEVEL.ledgeX0 && game.x < LEVEL.ledgeX1 && game.y > ledgeTop + CHAR_FOOT - 0.15) seen.add('ledge');
    }
    if (fxMode === 'hurt' && !hurtDone && running && game.simTime > 1) { hurtDone = true; game.damagePlayer(1, game.x - 1); }
    game.render(alpha);
    // ?focus=crawler: the camera frames the first crawler instead of the player (inspecting the creature).
    const focusC = q.get('focus') === 'crawler' ? crawlers.list[0] : undefined;
    if (glide >= 0 && frames > 20 && glideT0 === Infinity && q.get('bench') !== 'stream') glideT0 = stepMode ? game.simTime : timer.getElapsed();
    if (glide >= 0 && frames > 20) { // travel along the level at the glide speed, framing the play plane as in play
      const gx = startX + glide * Math.max(0, (stepMode ? game.simTime : timer.getElapsed()) - glideT0);
      camera.position.set(gx, world.ground.height(gx) + 1.7, camera.position.z); camera.lookAt(gx, world.ground.height(gx) + 1.9, 0); camera.updateMatrixWorld();
    }
    if (focusC) { camera.position.x = focusC.mesh.position.x; camera.position.y = focusC.mesh.position.y + 0.8; camera.lookAt(camera.position.x, camera.position.y - 0.4, 0); camera.updateMatrixWorld(); }
    if (!started) { // main menu: the figure stays in frame, the camera drifts slowly around it, as in the look test
      camera.position.x += 1.2 * Math.sin(t * 0.03);
      camera.lookAt(camera.position.x, camera.position.y + 0.2, 0);
    }
    game.viewHalfH = Math.abs(game.baseZ) * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)); // what the screen's shape lets the camera see
    // The boss phase's required action: prompted when the phase first comes, and again if it goes unmet.
    const need = started && !leaving && boss.s.mode !== 'dead' ? bossNeed(biome, boss.s, game.novaLevel > 0) : null;
    game.wellTarget = started && !leaving && wellWanted(biome, boss.s) ? boss.s.x : null; // from the boss's state, whatever line shows
    needShown = running ? (need?.id === 'heart-mend' ? need : needTimer.step(need, dt)) : needShown; // the mend line paces itself (2.5 s from a drift after each mend)
    ptNeed = need;
    promptHUD.update(dt, {
      x: game.x, vx: game.move.vx, grounded: game.grounded, y: game.y, device: live.device, seen, ledgeTop,
      nearMote: levelMotes.some((m) => !progression.taken.has(m.id) && Math.abs(m.x - game.x) < 12),
      nearShrine: shrines.some((sh) => Math.abs(sh.x - game.x) < 6),
      exitOpen: biome !== 'core' && bossDeadT > 4 && !leaving,
      affordable: UPGRADES.some((u) => progression.canBuy(u.id)),
      dashUnlocked: game.dashUnlocked && (biome !== 'forest' || bossDeadT > 4),
      arcUnlocked: game.arcLevel > 0,
      wellUnlocked: game.wellLevel > 0,
      boon: boonT < 7 ? boon : null,
      novaUnlocked: game.novaLevel > 0 && biome === 'core',
      dilationUnlocked: game.dilateLevel > 0 && biome === 'peaks' && bossDeadT > 4,
      gustNear: biome === 'peaks' && 'gust' in forestFx && (forestFx as { gust: number }).gust > 0,
      mech: mechNear(world.level, game.x),
      gravNear: biome === 'core' ? (forestFx as ReturnType<typeof coreFx>).grav : null,
      ahead: aheadTech(crossings, game.x, (t) => seen.has(`tech:${t}`)),
      aheadNear: crossNear = nearTech(crossings, game.x, (t) => seen.has(`tech:${t}`), NEAR_CROSS),
      threat: crawlers.list.reduce((m, k) => k.s.mode !== 'dead' && k.x > game.x - 1 ? Math.min(m, k.x - game.x) : m, Infinity),
      snap: boss.s.mode === 'open',
      need: needShown ? (needTimer.missed.has(needShown.id) && MISS[needTimer.missed.get(needShown.id)!] ? MISS[needTimer.missed.get(needShown.id)!]! : needShown.say).replace('{key}', actionKeys(needTimer.missed.get(needShown.id) ?? needShown.act, live.device)).replace('{key2}', needShown.also ? actionKeys(needShown.also, live.device) : '') : null,
    }, luminance, window.innerWidth, window.innerHeight, startX, running);
    moteCounter.update(dt, progression.motes, luminance, window.innerWidth, window.innerHeight, started && !menu.open);
    health.update(game.combat.hp, COMBAT.maxHealth, progression.motes, started && !menu.open, live.device === 'touch');
    health.updateLight(dt, { light: game.light, max: game.lightMax, has: { arc: game.arcLevel > 0, well: game.wellLevel > 0, time: game.dilateLevel > 0, nova: game.novaLevel > 0 }, cooling: { arc: game.arcCd > 0, well: game.wellCd > 0, nova: game.nova.cd > 0 || game.nova.t >= 0, time: game.dilation.cd > 0 || game.dilation.t >= 0 }, pressed: framePress }, started && !menu.open, touch);
    for (const p of progression.powers) if (POWER_INFO[p] && !cardPowers.has(p)) { cardPowers.add(p); const c = powerCardLines(p, actionKeys(POWER_INFO[p].action, live.device)); if (c) powerCard.show(c); }
    powerCard.update(dt, started && !menu.open, promptHUD.text !== '');
    world.player.updateMatrices();
    // The caverns: the figure's light focused through the crystals, throwing caustics that grow with Luminance.
    if (biome === 'caverns') worldUniforms.uCaustic.value.set(world.player.group.position.x, world.player.group.position.y + 0.9, 0.25, 0.35 + 3.2 * luminance);
    // Level streaming: chunk sets follow the camera; geometry builds in a slice of each frame (all at once in step mode,
    // so captures are deterministic). Crawlers wake only inside the loaded window; the moon's shadow follows.
    const w0 = performance.now();
    stream.update(camera.position.x);
    stream.work(stepMode ? Infinity : veiled ? 10 : undefined);
    if (veiled && stream.pending === 0 && performance.now() >= veilUntil) { veiled = false; veil.style.transition = 'opacity 0.9s cubic-bezier(.4,0,.7,1)'; veil.style.opacity = '0'; }
    followMoon(world, camera.position.x);
    [crawlers.lo, crawlers.hi] = stream.activeRange();
    [flyers.lo, flyers.hi] = [crawlers.lo, crawlers.hi];
    if (biome === 'peaks') { const lt = (world as Peaks).lightning; if (q.get('strike')) lt.forceAt = Number(q.get('strike')); lt.onStrike ??= (dist, bolt) => music.thunder(dist, bolt, game.worldScale); lt.update(worldT); music.setGust(game.gust.k); fogAmbient!.copy(fogAmbient0!).addScalar(lt.flash * 0.006); }
    forestFx.update(camera.position.x, camera.position.y);
    moverView?.update(camera.position.x, alpha, worldT);
    if (biome === 'city') for (const w of (world as City).tidal) w.position.y = -(TIDE.lo - TIDE.hi) * (1 - world.level.tide);
    if (biome === 'core') { // the lifts where the simulation has them (interpolated)
      const lm = (world as Core).liftMesh, m4 = tmpM4;
      game.lifts.forEach((L, i) => { m4.makeScale(L.l.hx * 2, 1, 1).setPosition(L.l.cx, L.prevTop + (L.top - L.prevTop) * alpha, 0); lm.setMatrixAt(i, m4); });
      lm.instanceMatrix.needsUpdate = true;
    }
    if (biome === 'core') { // heat haze over everything; the light bends round the nearest anomalies
      post.impacts.haze(0.7, worldT);
      const near = (forestFx as ReturnType<typeof coreFx>).nearest;
      for (let k = 0; k < 3; k++) {
        const a = near[k];
        if (!a) { post.impacts.grav(k, 0, 0, 0, 0); continue; }
        const c = tmpV.set(a.x, a.y, a.z).project(camera), u = c.x * 0.5 + 0.5, v = c.y * 0.5 + 0.5;
        const up = tmpV.set(a.x, a.y + 1, a.z).project(camera).y * 0.5 + 0.5 - v;
        post.impacts.grav(k, u, v, up * a.r * 0.35, Math.abs(c.x) < 1.6 ? 0.15 : 0); // a gentle bend: stronger pinched the dark core into radial streaks
      }
    }
    // After the kill: the shrine rises where it fell, then the level's closing line, held a while and let go.
    if (bossDeadT >= 0 && running) {
      if (bossDeadT === 0 && biome !== 'core') { shrinePlace(boss.s.x); progression.shrineX = boss.s.x; }
      bossDeadT += dt;
      if (biome === 'core') ending(dt);
      else if (!endLabel && bossDeadT > 2.5) { const line = biome === 'forest' ? 'The ash forest burns again' : biome === 'city' ? 'The city remembers its lights' : biome === 'caverns' ? 'The caverns ring with light' : 'The storm answers your light', st = styleForLuminance(Math.max(0.6, luminance)); endMake = () => fitLabel(line, endSize(), st, window.innerWidth); endLabel = endMake(); }
    }
    // Forest finished: past the risen shrine, walking on to the end of the arena leads into the drowned city. The run is
    // saved in the city and the page reloads behind the veil (the city is a different world to build).
    // The city's end leads down into the crystal caverns the same way.
    // The caverns' end climbs out into the storm peaks.
    // The peaks' end descends into the core.
    // The power the boss leaves is announced before the way on takes the player: its line is read (shown 6 s) first, or
    // 14 s pass (never held forever).
    const UNLOCK: Record<string, string> = { forest: 'dash', city: 'arc', caverns: 'well', peaks: 'dilation' };
    const announced = !UNLOCK[biome] || seen.has(UNLOCK[biome]) || bossDeadT > 14;
    if (biome !== 'core' && bossDeadT > 4 && announced && running && game.x > arena.x1 - 4 && !leaving) {
      leaving = true; logEvent('transition', { from: biome }); if (biome === 'forest') progression.enterCity(); else if (biome === 'city') progression.enterCaverns(); else if (biome === 'caverns') progression.enterPeaks(); else progression.enterCore();
      const hand = save() ? '' : `#run=${encodeURIComponent(runJSON())}`; // storage refused: carry the run in the URL
      veil.style.transition = 'opacity 1.2s ease-in'; veil.style.opacity = '1';
      leaveTo = `${location.pathname}?${carry}seed=${seed}&menu=0${hand ? `&rev=${progression.rev}` : ''}${hand}`;
      later(() => { go(leaveTo); }, 1300); // the query changes, so the page reloads (a fragment alone would not)
    }
    if (endLabel) {
      endAlpha = bossDeadT < (biome === 'core' ? HEART.deathTime + 17 : 11) ? Math.min(1, endAlpha + dt * 0.5) : Math.max(0, endAlpha - dt * 0.4);
      endLabel.alpha = endAlpha; ft.add(endLabel, window.innerWidth / 2, window.innerHeight * 0.28);
    }
    // Luminance eases toward the progression's value over about a second; the debug override snaps.
    {
      const target = biome === 'core' && bossDeadT >= HEART.deathTime ? 1 : lumOverride ?? progression.luminance; // the relit world
      const next = applied < 0 || lumOverride !== null ? target : luminance + (target - luminance) * (1 - Math.exp(-dt / 0.33));
      // Again whenever an input to the light moves: Luminance, or its radius (Overcharge picked up, an upgrade bought).
      if (applied < 0 || Math.abs(next - applied) > 0.002 || world.player.radiusK !== radiusApplied) applyLuminance(next);
    }
    // Shrine: near one, interact opens its menu (the simulation pauses while the menu is open).
    const padPressed = activePad()?.buttons[3]?.pressed ?? false;
    const wantInteract = (touch.takeInteract() || interactKey || (padPressed && !padY)) && !inDark(); // a press in the dark is dropped
    padY = padPressed; interactKey = false;
    let near = false;
    for (const sh of shrines) {
      sh.g.visible = Math.abs(sh.x - game.x) < 90 && sh.when();
      if (running && !leaving && sh.g.visible && Math.abs(sh.x - game.x) < 1.8) game.reachShrine(sh.x); // reaching it is enough
      if (running && !leaving && wantInteract && !near && sh.g.visible && Math.abs(sh.x - game.x) < 1.8) { near = true; seen.add('shrine'); menu.show('shrine'); }
    }
    const nearSh = shrines.some((sh) => sh.g.visible && Math.abs(sh.x - game.x) < 1.8);
    touch.update(running && !leaving, { pause: !endingActive(), dash: game.dashUnlocked, arc: game.arcLevel > 0, well: game.wellLevel > 0, time: game.dilateLevel > 0, nova: game.novaLevel > 0, interact: nearSh && !endingActive() },
      { dash: game.dashReady, arc: game.arcCd === 0, well: game.wellCd === 0 && !game.well, time: game.dilation.cd === 0, nova: game.nova.cd === 0 });
    trail.p.x = game.x; trail.p.y = game.y; trail.p.z = 0;
    if (running) {
      for (const m of levelMotes) if (Math.abs(m.x - game.x) < 36 && !progression.taken.has(m.id)) motes.spawnLevel(m.id, m.x, m.y, m.side);
      progression.collect(motes.despawnFar(game.x, 60)); // drops left behind are banked, not lost
    }
    motes.draw(t);
    if (q.get('relit') === 'all') for (const id of stream.landmarks.keys()) progression.relit.add(id); // debug: before/after captures
    relightFx.update(dt, t, stream.landmarks, progression.relit, camera.position.x);
    trail.active = started;
    const dashing = running && game.dashing;
    for (const e of [dashTrail, dashSparks, dashEmbers]) { e.active = dashing; e.p.x = game.x - game.dashDir * 0.3; e.p.y = game.y + 0.35; e.p.z = 0; }
    dashTrail.p.vx = game.dashDir * 2.5; dashSparks.p.vx = game.dashDir * 5; // carried along by the streak
    dashEmbers.p.y = game.y - 0.5;
    fx.setTimeScale(game.hitStop > 0 ? 0.08 : game.worldScale);
    music.setTimeScale(game.worldScale);
    // Time Dilation, drawn: the grade drains and cools, a ring of light sweeps out at onset; afterimages glow and fade.
    { const dk = (1 - game.worldScale) / (1 - DILATION.scale), pp = tmpV.set(game.x, game.y + 0.3, 0).project(camera);
      dilateRing = Math.min(1, dilateRing + dt / 0.7);
      post.dilation(dk, dilateRing, pp.x * 0.5 + 0.5, pp.y * 0.5 + 0.5, camera.aspect);
      echoes.forEach((m, i) => {
        const e = game.echoes[i];
        m.visible = !!e;
        if (!e) return;
        m.position.set(e.x, e.y + 0.05, -0.05);
        (m.material as THREE.MeshBasicMaterial).opacity = (game.dilateLevel >= 3 ? 0.75 : 0.45) * (1 - e.t / DILATION.echoLife) ** 1.5;
      }); }
    // Shared effects light: the dash streak while dashing, else the brightest dying crawler.
    dashGlow = dashing ? 1 : dashGlow * Math.exp(-dt * 12);
    if (dashGlow > crawlers.glow) fxLight.position.set(game.x - game.dashDir * 0.6, game.y + 0.3, 0.5); else fxLight.position.set(crawlers.glowX, crawlers.glowY, 0.6);
    fxLight.intensity = 22 * Math.max(dashGlow, crawlers.glow, flyers.glow);
    arcBolts?.update(running ? dt : 0);
    if (boss.glow > 0.02) { fxLight.position.set(boss.glowX, boss.glowY, 0.8); fxLight.intensity = 70 * boss.glow; fxLight.distance = 18; } else fxLight.distance = 7;
    boss.cull(camera.position.x);
    if (boss instanceof HeartActor) music.setHeart(boss.engaged, boss.fill);
    if (boss instanceof HeartActor && bossDeadT < 0) flood.style.opacity = String(0.3 * boss.fill ** 3); // its light overwhelming the screen
    if (novaLight) {
      const ch = game.novaT >= 0 ? Math.min(1, game.novaT / novaCharge(game.novaLevel)) : 0;
      novaFlash *= Math.exp(-(running ? dt : 0) * 3 * game.worldScale); // the burst's glow fades on world time: Dilation holds it
      novaLight.position.set(game.x, game.y + 0.4, 1);
      novaLight.intensity = 60 * ch * ch + 900 * novaFlash;
      novaLight.distance = 6 + 24 * Math.max(ch, novaFlash);
      if (ch > 0 && running) { Object.assign(novaP, { x: game.x, y: game.y + 0.3, z: 0, bx: 2.5, by: 2, bz: 0.5, vx: 0, vy: 0, vz: 0, velSpread: 0.3, temperature: 5500, brightness: 25 * ch, life: 0.35, size: 0.006 }); fx.burst('mote', 4, novaP); }
    }
    if (game.burn && running) { const b = game.burn; Object.assign(novaP, { x: b.x, y: b.y - 0.5, z: 0, bx: 4.5, by: 0.2, bz: 0.6, vx: 0, vy: 2.2, vz: 0, velSpread: 0.6, temperature: 3800, brightness: 20, life: 0.6, size: 0.009 }); fx.burst('ember', 6, novaP); }
    for (const u of pickups) if (u.m.visible) { u.m.rotation.y = worldT * 1.5; u.m.children[1].rotation.y = -u.m.rotation.y; /* the halo faces the camera */ u.m.position.y = world.level.height(u.x) + 1.2 + 0.1 * Math.sin(worldT * 2 + u.x); }
    if (boon && running && !(crossNear && (crossNear !== 'jumpdash' || game.dashUnlocked)) && (boonT += dt) >= 7) { seen.add(`up-${boon}`); boon = null; } // deferred while a crossing's lesson is up
    const pp0 = world.player.group.position;
    swarmBits.forEach((m, i) => { m.visible = game.ups.has('swarm'); const a = worldT * 2.4 + i * 2.094; m.position.set(pp0.x + Math.cos(a) * 0.8, pp0.y + 0.9 + Math.sin(a * 1.3) * 0.25, Math.sin(a) * 0.8); });
    magnetRing.visible = game.ups.has('magnet'); magnetRing.position.set(pp0.x, pp0.y + 0.8, 0); magnetRing.rotation.set(1.2, worldT * 2, 0);
    phoenixMote.visible = game.ups.has('phoenix'); phoenixMote.position.set(pp0.x - game.facing * 0.35, pp0.y + 1.75 + 0.05 * Math.sin(worldT * 5), 0.1);
    if (game.ups.has('overcharge') && running) { Object.assign(novaP, { x: pp0.x, y: pp0.y + 0.9, z: 0, bx: 0.3, by: 0.6, bz: 0.2, vx: 0, vy: 0.8, vz: 0, velSpread: 0.5, temperature: 4500, brightness: 12, life: 0.5, size: 0.006 }); fx.burst('spark', 2, novaP); }
    if (novaOrb.visible) {
      novaOrb.scale.setScalar(1 + 0.15 * Math.sin(worldT * 4));
      // Passed by (jumped or dashed over), the orb follows the figure until taken: Nova is the Heart's quickest opener (a Well and strikes win too, slower).
      const op = novaOrb.position;
      // It follows fast enough to close on a running figure (lag 0.7 m at full speed, inside the 1.6 m reach); at the
      // arena's edge, before the Heart can wake, it is taken whatever the gap.
      if (running && game.x > novaX + 1) { const k = 1 - Math.exp(-dt * 6); op.x += (game.x - op.x) * k; op.y += (game.y + 0.6 - op.y) * k; }
      if (Math.hypot(game.x - op.x, game.y - op.y) < 1.6 || (running && game.x > arena.x0 - 2)) {
        novaOrb.visible = false; progression.powers.add('nova'); applyArc(); save(); logEvent('unlock', { power: 'nova' });
        fx.shockwave(op.x, op.y - 1.2, 0, 1); world.player.flashAt(op.x, op.y, 80);
      }
    }
    if (wellFx) {
      const pp = world.player.group.position, ls = wellFx.render(alpha, game.well, running ? dt : 0, game.shieldT > 0 ? game.shield : 0, pp.x, pp.y);
      if (ls > 0 && game.well) {
        const w = game.well, c = tmpV.set(w.x, w.y, 0).project(camera), u = c.x * 0.5 + 0.5, v = c.y * 0.5 + 0.5;
        const up = tmpV.set(w.x, w.y + 1, 0).project(camera).y * 0.5 + 0.5 - v; // one metre in screen heights
        post.impacts.lens(u, v, up * w.r * 0.32, ls);
      } else post.impacts.lens(0, 0, 0, 0);
    }
    post.impacts.update(stepMode ? 1 / 60 : dt, camera.aspect, frames < 3 || benchFight);
    if (frames === 1) fx.prewarm(6); // after one rendered frame, so embers collide against real depth
    if (frames === 2) prewarmHidden();
    else if (frames > 1) fx.update(stepMode ? Math.max(0, window.__lumen.target - fx.time) : dt, stepMode ? 1e6 : undefined);
    window.__lumen.time = game.simTime;
    window.__lumen.programs = renderer.info.programs?.length ?? 0;
    const sp = focusC ? tmpV.set(focusC.mesh.position.x, focusC.mesh.position.y, 0).project(camera) : tmpV.copy(world.player.group.position).setY(world.player.group.position.y + 0.9).project(camera);
    window.__lumen.px = sp.x * 0.5 + 0.5; window.__lumen.py = 0.5 - sp.y * 0.5;
    if (glide >= 0) { window.__lumen.px = 0.5; window.__lumen.py = 0.5; }

    const t0 = performance.now();
    if (frames > 20 && glide >= 0) streamStats.work.push(t0 - w0);
    renderer.info.reset();
    // A boss phase that needs the Well: where to cast it, as wide as the player's Well reaches (the rule's own radius).
    const cue = (ptNeed?.act === 'well' || ptNeed?.also === 'well') && game.wellLevel > 0 ? [{ z: { x0: boss.s.x - wellRadius(game.wellLevel), x1: boss.s.x + wellRadius(game.wellLevel), h: 0, from: 0, cue: true }, floor: arena.floor }] : [];
    tele.update(dt, [...cue, ...(game.boss && !game.boss.dead ? game.boss.zones().map((z) => ({ z, floor: game.boss!.floor })) : []), ...crawlers.zones()]);
    stepWhenClear();
    placeBlobs(!quality.moonShadow);
    { const gp = world.player.group.position; worldUniforms.uHero.value.set(gp.x, gp.y + 1.0, gp.z, quality.moonShadow ? 0.5 + luminance : 0); if (game.phys.contacts.grounded) worldUniforms.uLip.value = game.y - CHAR_FOOT; /* 0: the low tier draws the cheap slate */ }
    post.motion(camera, frames < 3);
    post.composer.render();
    ft.render(renderer);
    if (playtest.on && frames % 20 === 0) { // playtests: mean brightness of a 6x4 grid of the finished frame (black-frame check)
      const gl = renderer.getContext(), c = renderer.domElement; let sum = 0;
      for (let i = 0; i < 24; i++) { gl.readPixels(Math.floor(c.width * ((i % 6) + 0.5) / 6), Math.floor(c.height * (Math.floor(i / 6) + 0.5) / 4), 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, ptPx); sum += ptPx[0] + ptPx[1] + ptPx[2]; }
      ptLum = sum / (24 * 3 * 255);
    }
    drawCalls = window.__lumen.draws = renderer.info.render.calls;
    cpuMs += (performance.now() - t0 - cpuMs) * 0.05;
    if (overlayOn && frames % 6 === 0) {
      overlay.textContent = [
        `frame   ${(cpuMs).toFixed(1)} ms cpu (submit)${window.__lumen.frameMs ? `   flushed ${window.__lumen.frameMs.toFixed(1)} ms (?diag)` : ''}`,
        `draws   ${drawCalls}   seed ${seed}   luminance ${luminance.toFixed(2)}`,
        `tier    ${runtime.tier}${runtime.tier !== tier ? ` (stepped down from ${tier})` : ` (${tierFrom})`}   res scale ${renderer.getPixelRatio().toFixed(1)} (${renderer.domElement.width}x${renderer.domElement.height})${dynres.enabled ? ' dynamic' : ' fixed'}   frame ${dynres.ms.toFixed(1)} ms (${(1000 / Math.max(dynres.ms, 1)).toFixed(0)} fps, target ${(1000 / TARGET_MS).toFixed(0)})`,
        `fx      ${fx.liveCount().toLocaleString()} / ${fx.capacity.toLocaleString()} particles`,
        `input   ${demo ? `demo ${demo}` : 'live'}   tick ${game.tick}`,
        `level   chunk ${LevelData.indexAt(game.x)}/${LEVEL_CHUNKS} ${world.level.chunk(LevelData.indexAt(game.x)).section}   live ${stream.liveNear} near ${stream.liveMid} mid   jobs ${stream.pending}   checkpoint ${game.checkpoint.toFixed(0)}   programs ${renderer.info.programs?.length}`,
        game.info,
      ].join('\n');
    }
    if (q.get('bench') === 'stream' && glide >= 0 && frames > 20) benchStreamFrame(f0);
    if (++frames === 20) benchmark();
  }

  // GPU time of fn (ms, mean of 30 runs) via EXT_disjoint_timer_query_webgl2; -1 when unavailable.
  function gpuMs(fn: () => void): number {
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const ext = renderer.extensions.get('EXT_disjoint_timer_query_webgl2') as { TIME_ELAPSED_EXT: number } | null;
    if (!ext) return -1;
    const qs: WebGLQuery[] = [];
    for (let i = 0; i < 30; i++) { const qq = gl.createQuery()!; gl.beginQuery(ext.TIME_ELAPSED_EXT, qq); fn(); gl.endQuery(ext.TIME_ELAPSED_EXT); qs.push(qq); }
    renderer.setRenderTarget(null); // read back from the canvas (fn may leave a float target bound)
    const px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    let sum = 0, got = 0;
    for (const qq of qs) {
      // Results arrive asynchronously; in the benchmark we can afford to spin briefly.
      for (let k = 0; k < (got ? 2000 : 50) && !gl.getQueryParameter(qq, gl.QUERY_RESULT_AVAILABLE); k++) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // no result at all: give up soon
      if (gl.getQueryParameter(qq, gl.QUERY_RESULT_AVAILABLE)) { sum += gl.getQueryParameter(qq, gl.QUERY_RESULT) / 1e6; got++; }
      gl.deleteQuery(qq);
    }
    return got ? sum / got : -1;
  }

  // ?bench=passes: paired A/B in one page. Alternates 60-frame blocks with each pass (or MSAA) off against all on,
  // three rounds, and logs the median cost of each. Separate page loads vary by more than one pass costs.
  function benchPasses(n: number): { frame: number; cost: Record<string, number> } {
    const gl = renderer.getContext();
    const px = new Uint8Array(4);
    const block = (m = n) => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < m; i++) { fx.benchStep(); post.composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / m;
    };
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const msaa = post.composer.multisampling;
    const keys = [...Object.keys(post.passes), 'msaa', 'shadows', 'materials'] as string[];
    const plain = new THREE.MeshBasicMaterial({ color: 0x404040 });
    const cost: Record<string, number> = {};
    const toggle = (k: string, on: boolean) => {
      if (k === 'msaa') post.composer.multisampling = on ? msaa : 0;
      else if (k === 'shadows') renderer.shadowMap.autoUpdate = on;
      else if (k === 'materials') scene.overrideMaterial = on ? null : plain; // scene shading (and its overdraw) against flat grey
      else post.passes[k as keyof typeof post.passes].enabled = on;
    };
    const all: number[] = [];
    for (const k of keys) {
      const d: number[] = [];
      for (let r = 0; r < 3; r++) {
        const on = block(); all.push(on);
        const was = k === 'msaa' || k === 'shadows' || k === 'materials' || post.passes[k as keyof typeof post.passes].enabled;
        if (!was) { d.push(0); continue; }
        toggle(k, false);
        block(8); // warm-up after the change
        d.push(on - block());
        toggle(k, true);
        block(8);
      }
      cost[k] = +med(d).toFixed(2);
    }
    const frame = +med(all).toFixed(2);
    cost.rest = +(frame - Object.values(cost).reduce((a, b) => a + b, 0)).toFixed(2); // geometry, CPU submit, canvas write
    console.info(`Lumen bench: frame ${frame} ms; cost per pass (ms): ${JSON.stringify(cost)}`);
    return { frame, cost };
  }

  // scripts/bench.mjs MESHES=1: each visible scene object (two levels down, groups split) hidden against all shown; the
  // costliest first. Labels: name or material type, with the shader name for ShaderMaterials.
  function benchMeshes(): { label: string; ms: number }[] {
    const gl = renderer.getContext(), px = new Uint8Array(4);
    const block = (m: number) => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < m; i++) { post.composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / m;
    };
    const objs: THREE.Object3D[] = [];
    const walk = (o: THREE.Object3D, d: number) => { for (const c of o.children) { if (!c.visible) continue; if (d < 2 && c.children.length > 1 && !(c as THREE.Mesh).isMesh) walk(c, d + 1); else objs.push(c); } };
    walk(scene, 0);
    console.info(`Lumen bench meshes: ${objs.length} objects`);
    const label = (o: THREE.Object3D) => {
      const m = (o as THREE.Mesh).material as THREE.Material | undefined;
      const tri = (o as THREE.Mesh).geometry?.index ? (o as THREE.Mesh).geometry.index!.count / 3 : 0;
      return `${o.name || o.type}:${m ? (m.name || m.type) : ''}${(o as THREE.InstancedMesh).count ? ` x${(o as THREE.InstancedMesh).count}` : ''} ${tri | 0}tri`;
    };
    const res = objs.map((o) => {
      const d: number[] = [];
      block(2); const a = block(10); o.visible = false; block(2); d.push(a - block(10)); o.visible = true;
      return { label: label(o), ms: +d[0].toFixed(2) };
    });
    return res.sort((a, b) => b.ms - a.ms).slice(0, 12);
  }

  // ?bench=fight: paired A/B in one page: crawlers drawn and the impact passes (ripple, aberration) running, against
  // crawlers hidden and impacts idle. Three rounds, median difference.
  function benchFightAB(n: number): void {
    const gl = renderer.getContext(), px = new Uint8Array(4);
    const block = (m = n) => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < m; i++) { fx.benchStep(); post.composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / m;
    };
    const set = (on: boolean) => {
      crawlers.setVisible(on);
      benchFight = on;
      if (on) post.impacts.hit(0.5, 0.5, 1);
      post.impacts.update(0, camera.aspect, on);
    };
    // CPU: crawler AI, physics queries, rig and instance writes per simulation tick.
    const t0 = performance.now();
    for (let i = 0; i < 120; i++) { crawlers.step(1 / 60, game.x, game.y, true, () => {}); crawlers.render(1); }
    const cpu = (performance.now() - t0) / 120;
    // Each new cost against the same frame without it: crawlers drawn, the shared effects light, the impact passes.
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[a.length >> 1];
    const ab = (apply: (on: boolean) => void) => {
      const d: number[] = [];
      for (let r = 0; r < 3; r++) { apply(true); block(10); const a = block(); apply(false); block(10); d.push(a - block()); }
      apply(true);
      return med(d).toFixed(2);
    };
    const base = block();
    const cr = ab((on) => crawlers.setVisible(on));
    const li = ab((on) => { fxLight.intensity = on ? 20 : 0; fxLight.visible = on; });
    fxLight.intensity = 0;
    const im = ab((on) => { benchFight = on; if (on) post.impacts.hit(0.5, 0.5, 1); post.impacts.update(0, camera.aspect, on); });
    benchFight = false; post.impacts.update(1, camera.aspect, false);
    console.info(`Lumen bench fight: ${crawlers.list.length} crawlers, frame ${base.toFixed(2)} ms; cost (ms) crawlers ${cr}, effects light ${li}, impact passes ${im}; crawler step+render ${cpu.toFixed(3)} ms CPU per tick`);
  }

  // ?bench=stream: each frame's cost with the GPU flushed (readPixels), first 4 s standing still, then gliding; logs
  // percentiles of both and of the stream's own CPU work per frame.
  function benchStreamFrame(f0: number): void {
    const gl = renderer.getContext(), px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const ms = performance.now() - f0, el = timer.getElapsed();
    if (glideT0 === Infinity) { streamStats.still.push(ms); if (streamStats.still.length >= 240) { glideT0 = el; streamStats.work.length = 0; programs0 = renderer.info.programs?.length ?? 0; } return; }
    streamStats.moving.push(ms);
    if (streamStats.moving.length === Number(q.get('frames') ?? 1200)) {
      const pc = (a: number[], p: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * p)].toFixed(2);
      const fmt = (a: number[]) => `p50 ${pc(a, 0.5)} p95 ${pc(a, 0.95)} p99 ${pc(a, 0.99)} max ${Math.max(...a).toFixed(2)}`;
      console.info(`Lumen bench stream: glide ${glide} m/s to x ${camera.position.x.toFixed(0)}; frame still ${fmt(streamStats.still)}; frame streaming ${fmt(streamStats.moving)}; stream work ${fmt(streamStats.work)} ms; programs ${programs0} before gliding, ${renderer.info.programs?.length} after`);
      if (renderer.info.programs!.length > programs0) console.info(`Lumen bench stream: new programs ${renderer.info.programs!.slice(programs0).map((p) => `${p.name} ${p.cacheKey.slice(0, 300)}`).join(' | ')}`);
    }
  }

  // Times back-to-back frames with a pipeline flush, so the number reflects GPU cost, not vsync.
  function benchmark(): void {
    // The flushed frames and timer queries stall the page (synchronous readbacks): only on request (benchmarks, step
    // captures, ?diag), never on a player's load. The overlay and the tier choice use live frame intervals.
    if (stepMode || q.has('bench') || q.has('diag')) {
      const gl = renderer.getContext();
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const n = 60, t0 = performance.now();
      for (let i = 0; i < n; i++) { fx.benchStep(); post.composer.render(); ft.render(renderer); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      window.__lumen.frameMs = (performance.now() - t0) / n;
      // Particle passes alone, timed on the GPU when the timer-query extension exists.
      window.__lumen.fxMs = { sim: gpuMs(() => fx.benchStep()), draw: gpuMs(() => fx.render(renderer, post.composer.inputBuffer)) };
    }
    if (q.get('bench') === 'passes') benchPasses(30);
    // scripts/bench.mjs: the pass breakdown on demand (after the script has stepped the sim to the moment it wants),
    // with fight=true holding the impact passes on and a shockwave and sparks burst every block.
    window.__lumen.benchMeshes = benchMeshes;
    (window.__lumen as unknown as Record<string, unknown>).dbg = { tele, tier: () => runtime.tier, benchStep: (t: Tier) => { benchDue = t; }, tierDump: () => ({
    quality: { ...quality }, fx: fx.tierState(), fog: { buffer: volumetric.bufferSize, defines: volumetric.defines },
    shadows: { enabled: renderer.shadowMap.enabled, moon: world.moon.shadow.map?.width ?? 0, player: [world.player.light, world.player.leak].map((l) => [l.castShadow, l.shadow.map?.width ?? 0]) },
    programs: (renderer.info.programs ?? []).map((p) => p.name || String((p as unknown as { cacheKey: string }).cacheKey).replace(/^(\d+,)+/, '').replace(/\s+/g, ' ')).sort(), passes: Object.fromEntries(Object.entries(post.passes).map(([k, p]) => [k, !!(p as { enabled?: boolean }).enabled])), ssr: waterQuality.ssr, blob: !quality.moonShadow,
  }), music, scene, renderer, post, camera, THREE, ft, fx, menu, game, progression, touch, relightFx, stream, volumetric, world, dynres, stepTier }; // for ad-hoc A/B scripts
    window.__lumen.bench = (fight, quick = false) => {
      benchFight = fight;
      if (fight) { post.impacts.hit(0.5, 0.5, 1); post.impacts.update(0, camera.aspect, true); fx.shockwave(game.x + 2, game.y, 0, 1); }
      post.motion(camera, true); // the camera stands still in step mode: hold the motion blur on so its cost is counted
      const r = quick ? { frame: +window.__lumen.frameMs.toFixed(2), cost: {} } : benchPasses(30);
      // Then 300 real frames at the display's pace (rAF, vsync): p50 and p90 of the interval, the number a player feels.
      return new Promise((res) => {
        const t: number[] = []; let last = performance.now();
        const f = (n: number) => {
          t.push(n - last); last = n;
          if (fight && t.length % 60 === 0) { post.impacts.hit(0.5, 0.5, 1); fx.shockwave(game.x + 2, game.y, 0, 1); }
          if (t.length < 300) { requestAnimationFrame(f); return; }
          benchFight = false; t.sort((a, b) => a - b);
          res({ ...r, p50: +t[150].toFixed(2), p90: +t[270].toFixed(2) });
        };
        requestAnimationFrame(f);
      });
    };
    if (q.get('bench') === 'fight') benchFightAB(30);
    window.__lumen.ready = true;
    console.info(`Lumen: seed ${seed}, luminance ${luminance}, tier ${tier}, ${fx.liveCount()} particles, ${window.__lumen.frameMs.toFixed(1)} ms/frame`);
  }
  requestAnimationFrame(frame);

  return () => {
    alive = false; window.__lumen.ready = false; timer.dispose();
    for (const f of offs) f(); for (const t of timers) clearTimeout(t);
    for (const el of [...document.body.children]) if (!bodyBefore.has(el) && !(el as HTMLElement).dataset.shell) el.remove(); // page nodes shared by every biome are marked data-shell
    disposeBiome({ gpu: !contextLost, scenes: [scene, ft.scene], composer: post.composer, phys: game.phys, holders: [post, fx, volumetric, world, stream, relightFx, motes, crawlers, flyers, ft, menu, promptHUD, moteCounter] });
  };
}
go(location.href);
