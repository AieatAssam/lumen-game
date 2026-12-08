// A shrine: a tapered stone form on the ground with a dormant flame at its crown. Built once, shared by every shrine.
import * as THREE from 'three';

export function buildShrine(stone: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  // Lathe profile (radius, height): a broad plinth narrowing to a shaft, a capital with a notch to hold the flame.
  const profile = [[0.55, 0], [0.5, 0.12], [0.36, 0.24], [0.26, 0.9], [0.2, 1.5], [0.3, 1.78], [0.16, 1.92], [0.0, 2.0]]
    .map(([r, y]) => new THREE.Vector2(r, y));
  const body = new THREE.Mesh(new THREE.LatheGeometry(profile, 12), stone);
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  // Dormant flame: a dim HDR core, no light of its own (the shrine stays unlit until a shrine is kindled).
  const flame = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), new THREE.MeshBasicMaterial({ color: new THREE.Color(1.1, 0.38, 0.12) }));
  flame.position.y = 2.12;
  g.add(flame);
  return g;
}
