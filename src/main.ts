import * as THREE from 'three';
import { buildAshForest, CAMERA_DISTANCE } from './world/ashForest';
import { worldUniforms } from './render/materials';
import { VolumetricPass } from './render/volumetric';
import { createPost } from './render/post';
import { mulberry32 } from './rng';
import { DEMOS, LiveInput, demoInput } from './game/input';
import { Game } from './game/game';
import { initRapier } from './game/physics';

// Milestone 2 (movement). URL: ?seed=<int>&luminance=<0..1>&still=1 (still freezes shader time),
// ?demo=run-jump|wall (scripted input, deterministic per simulation tick), ?overlay=1 (debug overlay on at start, F3 toggles).
const q = new URLSearchParams(location.search);
const seed = Number.parseInt(q.get('seed') ?? '1', 10) || 1;
const luminance = THREE.MathUtils.clamp(Number.parseFloat(q.get('luminance') ?? '0.5') || 0, 0, 1);
const still = q.get('still') === '1';
const off = new Set((q.get('off') ?? '').split(','));
const demo = q.get('demo') && DEMOS[q.get('demo')!] ? q.get('demo')! : null;

declare global { interface Window { __lumen: { ready: boolean; frameMs: number; time: number; target: number; px: number; py: number } } }
// ?step=1: the simulation only advances to window.__lumen.target (set by capture scripts), so frame strips
// sample exact, consecutive simulation times regardless of how slowly the headless browser renders.
const stepMode = q.get('step') === '1';
window.__lumen = { ready: false, frameMs: 0, time: 0, target: 0, px: 0.5, py: 0.5 };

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
const sample = demo ? (t: number) => demoInput(demo, t) : () => live.sample();

function resize(): void {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.composer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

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
function frame(): void {
  timer.update();
  const dt = stepMode ? Math.max(0, window.__lumen.target - game.simTime + 1e-6) : timer.getDelta();
  const t = still ? 0 : stepMode ? game.simTime : timer.getElapsed();
  worldUniforms.uTime.value = t;
  post.grain.uniforms.get('frameIndex')!.value = still ? 0 : Math.floor(t * 24);

  const alpha = game.advance(dt, sample);
  game.render(alpha);
  world.player.updateMatrices();
  window.__lumen.time = game.simTime;
  const sp = world.player.group.position.clone().setY(world.player.group.position.y + 0.9).project(camera);
  window.__lumen.px = sp.x * 0.5 + 0.5; window.__lumen.py = 0.5 - sp.y * 0.5;

  const t0 = performance.now();
  renderer.info.reset();
  post.composer.render();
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
  for (let i = 0; i < n; i++) { post.composer.render(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
  window.__lumen.frameMs = (performance.now() - t0) / n;
  window.__lumen.ready = true;
  console.info(`Lumen: seed ${seed}, luminance ${luminance}, ${window.__lumen.frameMs.toFixed(1)} ms/frame`);
}
requestAnimationFrame(frame);
