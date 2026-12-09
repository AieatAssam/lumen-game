// A shrine: a stone form on the ground with a dormant flame at its crown, shaped by its biome (a charred post in the
// ash forest, a square street obelisk in the city, a crystal-crowned spire in the caverns, a cairn in the peaks, a
// hexagonal basalt pylon in the core). Built per shrine; the flame's colour is the biome's light.
import * as THREE from 'three';

type Kind = 'forest' | 'city' | 'caverns' | 'peaks' | 'core';
const V = (a: number[][]) => a.map(([r, y]) => new THREE.Vector2(r, y));
const SHAPE: Record<Kind, { profile: THREE.Vector2[]; seg: number; rot?: number; flame: THREE.Color; top: number }> = {
  forest: { profile: V([[0.5, 0], [0.42, 0.1], [0.3, 0.3], [0.24, 1.2], [0.28, 1.6], [0.18, 1.9], [0.0, 1.95]]), seg: 7, flame: new THREE.Color(1.1, 0.38, 0.12), top: 2.08 },
  city: { profile: V([[0.62, 0], [0.62, 0.2], [0.4, 0.22], [0.32, 1.6], [0.42, 1.66], [0.42, 1.8], [0.0, 1.82]]), seg: 4, rot: Math.PI / 4, flame: new THREE.Color(0.35, 0.95, 0.9), top: 2.0 },
  caverns: { profile: V([[0.5, 0], [0.34, 0.2], [0.2, 1.1], [0.12, 1.6], [0.0, 1.7]]), seg: 6, flame: new THREE.Color(0.45, 0.75, 1.3), top: 2.3 },
  peaks: { profile: V([[0.6, 0], [0.58, 0.28], [0.46, 0.34], [0.44, 0.6], [0.34, 0.66], [0.3, 0.95], [0.22, 1.0], [0.18, 1.3], [0.0, 1.34]]), seg: 9, flame: new THREE.Color(0.8, 0.9, 1.3), top: 1.5 },
  core: { profile: V([[0.6, 0], [0.6, 0.16], [0.36, 0.2], [0.3, 1.5], [0.5, 1.56], [0.5, 1.68], [0.0, 1.7]]), seg: 6, flame: new THREE.Color(1.3, 1.0, 0.55), top: 1.95 },
};

export function buildShrine(stone: THREE.Material, kind: Kind = 'forest'): THREE.Group {
  const S = SHAPE[kind], g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.LatheGeometry(S.profile, S.seg), stone);
  body.rotation.y = S.rot ?? 0;
  body.castShadow = true; body.receiveShadow = true;
  g.add(body);
  if (kind === 'caverns') { // a crystal held over the spire's point
    const c = new THREE.Mesh(new THREE.OctahedronGeometry(0.2), stone); c.scale.set(0.8, 1.6, 0.8); c.position.y = 1.95; c.castShadow = true; g.add(c);
  } else if (kind === 'city') { // a lamp cage on the obelisk: four bars and a cap
    for (let i = 0; i < 4; i++) { const b = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.34, 0.03), stone); const a = i * Math.PI / 2 + Math.PI / 4; b.position.set(Math.cos(a) * 0.17, 1.99, Math.sin(a) * 0.17); g.add(b); }
    const cap = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.16, 4), stone); cap.rotation.y = Math.PI / 4; cap.position.y = 2.24; g.add(cap);
  } else if (kind === 'core') { // two horns of the pylon cradle the flame
    for (const s of [-1, 1]) { const h = new THREE.Mesh(new THREE.ConeGeometry(0.07, 0.5, 6), stone); h.position.set(s * 0.32, 1.92, 0); h.rotation.z = -s * 0.35; g.add(h); }
  } else if (kind === 'forest') { // charred stakes leaning in round the post
    for (let i = 0; i < 3; i++) { const st = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.05, 1.2, 5), stone); const a = i * 2.1 + 0.4; st.position.set(Math.cos(a) * 0.5, 0.5, Math.sin(a) * 0.5); st.rotation.set(Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3); g.add(st); }
  }
  // Dormant flame: a dim HDR core, no light of its own (the shrine stays unlit until a shrine is kindled).
  const flame = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), new THREE.MeshBasicMaterial({ color: S.flame }));
  flame.position.y = S.top;
  g.add(flame);
  return g;
}
