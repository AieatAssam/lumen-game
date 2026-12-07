import * as THREE from 'three';
import RAPIER from '@dimforge/rapier2d-compat';
import { noiseGLSL } from './shaders/noise.glsl';

async function init(): Promise<void> {
  await RAPIER.init();
  console.log(`Rapier ${RAPIER.version()} initialised`);

  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  document.body.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x05060a);

  const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.1, 100);
  camera.position.set(0, 0.6, 6);
  camera.lookAt(0, 0, 0);

  const light = new THREE.PointLight(0xffb070, 40, 0, 2);
  light.position.set(2, 2, 3);
  scene.add(light, new THREE.AmbientLight(0x202838, 0.5));

  const mesh = new THREE.Mesh(
    new THREE.TorusKnotGeometry(0.9, 0.3, 160, 24),
    new THREE.MeshStandardMaterial({ color: 0xd8d8e0, roughness: 0.4, metalness: 0.1 }),
  );
  scene.add(mesh);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  const frame = (): void => {
    mesh.rotation.y += 0.005;
    mesh.rotation.x += 0.002;
    renderer.render(scene, camera);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

// Referenced so the shared chunk is compiled into the bundle for later milestones.
void noiseGLSL;

init().catch((err: unknown) => console.error(err));
