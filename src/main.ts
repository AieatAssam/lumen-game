import * as THREE from 'three';
import { buildAshForest, CAMERA_DISTANCE } from './world/ashForest';
import { worldUniforms } from './render/materials';
import { VolumetricPass } from './render/volumetric';
import { createPost } from './render/post';
import { mulberry32 } from './rng';

// Milestone 1 look test. URL: ?seed=<int>&luminance=<0..1>&still=1 (still freezes time for reproducible frames).
const q = new URLSearchParams(location.search);
const seed = Number.parseInt(q.get('seed') ?? '1', 10) || 1;
const luminance = THREE.MathUtils.clamp(Number.parseFloat(q.get('luminance') ?? '0.5') || 0, 0, 1);
const still = q.get('still') === '1';
const off = new Set((q.get('off') ?? '').split(','));

declare global { interface Window { __lumen: { ready: boolean; frameMs: number } } }
window.__lumen = { ready: false, frameMs: 0 };

const renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(1);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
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

function resize(): void {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.composer.setSize(window.innerWidth, window.innerHeight);
}
window.addEventListener('resize', resize);
resize();

const timer = new THREE.Timer();
let frames = 0;
function frame(): void {
  timer.update();
  const t = still ? 0 : timer.getElapsed();
  worldUniforms.uTime.value = t;
  post.grain.uniforms.get('frameIndex')!.value = still ? 0 : Math.floor(t * 24);
  post.composer.render();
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
