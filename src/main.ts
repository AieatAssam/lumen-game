import * as THREE from 'three';
import { buildAshForest, CAMERA_DISTANCE } from './world/ashForest';
import { worldUniforms } from './render/materials';
import { VolumetricPass } from './render/volumetric';
import { createPost } from './render/post';
import { mulberry32 } from './rng';
import { DEMOS, LiveInput, demoInput, type RawInput } from './game/input';
import { Game } from './game/game';
import { CHAR_FOOT, initRapier } from './game/physics';
import { LEVEL } from './world/terrain';
import { FireText, styleForLuminance } from './ui/fireText';
import { Menu, SAVE_FLAG } from './ui/menu';
import { PromptHUD } from './ui/prompts';
import { Music } from './audio/music';

// URL: ?seed=<int>&luminance=<0..1>&still=1 (still freezes shader time), ?demo=run-jump|wall|ledge (scripted input,
// skips the menu), ?menu=0 (start playing), ?screen=main|pause|controls|settings (open a menu for capture), ?overlay=1 (F3 debug overlay).
const music = new Music();
const q = new URLSearchParams(location.search);
const seed = Number.parseInt(q.get('seed') ?? '1', 10) || 1;
const luminance = THREE.MathUtils.clamp(Number.parseFloat(q.get('luminance') ?? '0.5') || 0, 0, 1);
const still = q.get('still') === '1';
const off = new Set((q.get('off') ?? '').split(','));
const demo = q.get('demo') && DEMOS[q.get('demo')!] ? q.get('demo')! : null;
const screenParam = q.get('screen');

declare global { interface Window { __lumen: { ready: boolean; frameMs: number; time: number; target: number; px: number; py: number; audio: () => { state: string; rms: number }; screen: () => string | null } } }
// ?step=1: the simulation only advances to window.__lumen.target (set by capture scripts), so frame strips
// sample exact, consecutive simulation times regardless of how slowly the headless browser renders.
const stepMode = q.get('step') === '1';
window.__lumen = { ready: false, frameMs: 0, time: 0, target: 0, px: 0.5, py: 0.5, audio: () => ({ state: music.state, rms: music.rms() }), screen: () => menu.screen };

await initRapier();

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(1);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.info.autoReset = false;
document.body.appendChild(renderer.domElement);

const world = buildAshForest(seed);
world.player.setLuminance(luminance);
worldUniforms.uGlow.value = 0.6 + 1.2 * luminance; // embers and cracks flare as the world relights
const { camera, scene } = world;

const volumetric = new VolumetricPass(camera, world.moon, world.player.light, world.player.leak, {
  ground: 0.008, haze: 0.0009, ambient: new THREE.Color(0.0016, 0.0016, 0.002), marchDist: 140, moonScatter: 4,
}, worldUniforms.uSeedOffset.value, worldUniforms.uTime);
// SSAOEffect fills its noise texture with Math.random; seed it so the same seed gives the same frame.
const mathRandom = Math.random;
Math.random = mulberry32(seed ^ 0x55a0);
const post = createPost(renderer, scene, camera, volumetric, CAMERA_DISTANCE, 1.0, Number(q.get('dirt') ?? 0.2),
  0.8 + 0.55 * luminance); // luminance brings colour back into the world
Math.random = mathRandom;
post.bloom.intensity = 0.7 + 0.9 * luminance;
// Debug: ?off=ssao,vol,dof,bloom,grade disables passes; ?volonly=1 shows only fog in-scatter.
for (const k of Object.keys(post.passes) as (keyof typeof post.passes)[]) if (off.has(k)) post.passes[k].enabled = false;
volumetric.volumeOnly = q.get('volonly') === '1';
if (off.has('materials')) scene.overrideMaterial = new THREE.MeshStandardMaterial();
if (off.has('moonshadow')) world.moon.shadow.autoUpdate = false;
if (off.has('shadowupdate')) { renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true; }

// Debug: ?zoom=<n> narrows the lens to inspect the figure up close (camera distance unchanged).
camera.fov = 18 / Math.max(1, Number(q.get('zoom') ?? 1) || 1);
const game = new Game(world.ground, world.player, camera, demo ? DEMOS[demo].startX : 0);
const live = new LiveInput();
// After leaving a menu, input held from before is ignored until every control is released (no accidental jump).
let gate = false;
const sample = (t: number): RawInput => {
  if (demo) return demoInput(demo, t);
  const r = live.sample();
  if (!gate) return r;
  if (!r.jump && r.move === 0) gate = false;
  return { move: 0, jump: false };
};
const startX = demo ? DEMOS[demo].startX : 0;
const ledgeTop = Math.max(world.ground.height(LEVEL.ledgeX0), world.ground.height((LEVEL.ledgeX0 + LEVEL.ledgeX1) / 2), world.ground.height(LEVEL.ledgeX1)) + LEVEL.ledgeH;

// Fire text over the 3D frame, drawn after post-processing. Menus, prompts, title.
const ft = new FireText();
const ui = document.createElement('div');
ui.style.cssText = 'position:fixed;inset:0;pointer-events:none;';
document.body.appendChild(ui);
let started = !!demo;
const menu = new Menu(ft, ui, music, {
  newGame: () => { started = true; menu.close(); gate = true; localStorage.setItem(SAVE_FLAG, '1'); },
  resume: () => { menu.close(); gate = true; },
  quit: () => location.reload(),
}, () => live.device);
const promptHUD = new PromptHUD(ft);
const seen = new Set<string>();
if (screenParam) menu.show(screenParam as 'main');
else if (demo) menu.close();
else menu.show('main');
const gestureStart = () => music.start();
for (const ev of ['pointerdown', 'keydown', 'touchend']) addEventListener(ev, gestureStart, { once: true });
music.setLuminance(luminance);


function resize(): void {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.composer.setSize(window.innerWidth, window.innerHeight);
  ft.resize(window.innerWidth, window.innerHeight);
  menu.resize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();
menu.setLuminance(luminance);

// Debug overlay (F3): frame time, draw calls, seed, tier-free state, player state.
const overlay = document.createElement('pre');
overlay.style.cssText = 'position:fixed;left:8px;top:8px;margin:0;padding:6px 8px;font:12px/1.4 ui-monospace,monospace;color:#e8d9c0;background:rgba(0,0,0,0.55);pointer-events:none;display:none;white-space:pre';
document.body.appendChild(overlay);
let overlayOn = q.get('overlay') === '1';
overlay.style.display = overlayOn ? 'block' : 'none';
addEventListener('keydown', (e) => {
  if (e.code === 'F3') { overlayOn = !overlayOn; overlay.style.display = overlayOn ? 'block' : 'none'; e.preventDefault(); }
});

if (q.get('nocloak') === '1') world.player.setCloakVisible(false);
const timer = new THREE.Timer();
let frames = 0;
let cpuMs = 0, drawCalls = 0;
addEventListener('keydown', (e) => {
  if (e.code === 'Escape' && started && !menu.open) menu.show('pause');
});
function frame(): void {
  timer.update();
  const dt = stepMode ? Math.max(0, window.__lumen.target - game.simTime + 1e-6) : timer.getDelta();
  const t = still ? 0 : stepMode ? game.simTime : timer.getElapsed();
  worldUniforms.uTime.value = t;
  ft.setTime(t);
  post.grain.uniforms.get('frameIndex')!.value = still ? 0 : Math.floor(t * 24);

  // Gamepad: menus take presses; in the game, B or Start opens the pause menu.
  for (const a of live.padEdges()) {
    if (menu.open) menu.handle(a);
    else if (started && a === 'back') menu.show('pause');
  }
  const running = started && !menu.open;
  const alpha = running ? game.advance(dt, sample) : 1;
  if (running) {
    const ev = game.drainEvents();
    if (ev.jump) seen.add('jump');
    if (ev.wallJump) seen.add('wallJump');
    if (ev.wallSlide) seen.add('wallSlide');
    if (ev.shortHop) seen.add('shortHop');
    if (Math.abs(game.move.vx) > 1) seen.add('move');
    if (game.grounded && game.x > LEVEL.ledgeX0 && game.x < LEVEL.ledgeX1 && game.y > ledgeTop + CHAR_FOOT - 0.15) seen.add('ledge');
  }
  game.render(alpha);
  if (!started) { // main menu: the figure stays in frame, the camera drifts slowly around it, as in the look test
    camera.position.x += 1.2 * Math.sin(t * 0.03);
    camera.lookAt(camera.position.x, camera.position.y + 0.2, 0);
  }
  promptHUD.update(dt, {
    x: game.x, vx: game.move.vx, grounded: game.grounded, y: game.y, device: live.device, seen, ledgeTop,
  }, luminance, window.innerWidth, window.innerHeight, startX, running);
  world.player.updateMatrices();
  window.__lumen.time = game.simTime;
  const sp = world.player.group.position.clone().setY(world.player.group.position.y + 0.9).project(camera);
  window.__lumen.px = sp.x * 0.5 + 0.5; window.__lumen.py = 0.5 - sp.y * 0.5;

  const t0 = performance.now();
  renderer.info.reset();
  post.composer.render();
  ft.render(renderer);
  drawCalls = renderer.info.render.calls;
  cpuMs += (performance.now() - t0 - cpuMs) * 0.05;
  if (overlayOn && frames % 6 === 0) {
    overlay.textContent = [
      `frame   ${(cpuMs).toFixed(1)} ms cpu (submit)   bench ${window.__lumen.frameMs.toFixed(1)} ms gpu`,
      `draws   ${drawCalls}   seed ${seed}   luminance ${luminance.toFixed(2)}`,
      `input   ${demo ? `demo ${demo}` : 'live'}   tick ${game.tick}`,
      game.info,
    ].join('\n');
  }
  if (++frames === 20) benchmark();
  requestAnimationFrame(frame);
}

// Times back-to-back frames with a pipeline flush, so the number reflects GPU cost, not vsync.
function benchmark(): void {
  const gl = renderer.getContext();
  const px = new Uint8Array(4);
  gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
  const n = 60, t0 = performance.now();
  for (let i = 0; i < n; i++) { post.composer.render(); ft.render(renderer); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
  window.__lumen.frameMs = (performance.now() - t0) / n;
  window.__lumen.ready = true;
  console.info(`Lumen: seed ${seed}, luminance ${luminance}, ${window.__lumen.frameMs.toFixed(1)} ms/frame`);
}
requestAnimationFrame(frame);
