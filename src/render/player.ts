import * as THREE from 'three';

// Black-body colour (Tanner Helland's fit), returned in linear sRGB.
export function kelvin(k: number, out = new THREE.Color()): THREE.Color {
  const t = k / 100;
  const r = t <= 66 ? 255 : 329.698727446 * Math.pow(t - 60, -0.1332047592);
  const g = t <= 66 ? 99.4708025861 * Math.log(t) - 161.1195681661 : 288.1221695283 * Math.pow(t - 60, -0.0755148492);
  const b = t >= 66 ? 255 : t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307;
  const c = (v: number) => Math.min(255, Math.max(0, v)) / 255;
  return out.setRGB(c(r), c(g), c(b), THREE.SRGBColorSpace);
}

// Stand-in player: a figure of light inside a dark hooded cloak, carrying the main point light.
// Everything the player emits is driven by one luminance value in 0..1.
export class Player {
  readonly group = new THREE.Group();
  readonly light: THREE.PointLight;
  private coreMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  private tmp = new THREE.Color();

  constructor() {
    // Cloak: a lathe with an opening towards the camera, vertical folds and a ragged hem.
    const prof: [number, number][] = [[0.44, 0.0], [0.38, 0.25], [0.3, 0.6], [0.24, 0.95], [0.27, 1.3], [0.25, 1.42], [0.13, 1.52], [0.17, 1.64], [0.13, 1.78], [0.02, 1.86]];
    const pts = prof.map(([r, y]) => new THREE.Vector2(r, y));
    const gap = 1.25;
    const cloakGeo = new THREE.LatheGeometry(pts, 72, gap / 2, Math.PI * 2 - gap);
    const p = cloakGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const a = Math.atan2(z, x);
      const fold = 1 + (0.09 * Math.sin(a * 9 + y * 1.7) + 0.04 * Math.sin(a * 23)) * Math.max(0, 1 - y / 1.4);
      const hem = y < 0.05 ? 0.07 * Math.sin(a * 13) + 0.05 * Math.sin(a * 5) : 0;
      p.setXYZ(i, x * fold, y + hem + 0.04, z * fold);
    }
    cloakGeo.computeVertexNormals();
    const cloak = new THREE.Mesh(cloakGeo, new THREE.MeshPhysicalMaterial({
      color: 0x0d0b0a, roughness: 0.85, sheen: 1, sheenColor: new THREE.Color(0.25, 0.22, 0.2), sheenRoughness: 0.45, side: THREE.DoubleSide,
    }));
    cloak.receiveShadow = true;

    // Core: a body of light seen through the cloak's opening.
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.1, 0.62, 6, 16), this.coreMat);
    torso.position.set(0, 1.0, 0.02);
    torso.scale.set(1, 1, 0.8);
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 24, 16), this.coreMat);
    head.position.set(0, 1.63, 0.05);
    const legs = new THREE.Mesh(new THREE.CapsuleGeometry(0.06, 0.5, 4, 12), this.coreMat);
    legs.position.set(0, 0.42, 0.0);

    this.light = new THREE.PointLight(0xffffff, 1, 10, 2);
    this.light.position.set(0, 1.15, 0.0);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.camera.near = 0.3;
    this.light.shadow.bias = -0.002;
    this.light.shadow.radius = 3;

    this.group.add(cloak, torso, head, legs, this.light);
    this.group.rotation.y = 0.35; // three-quarter turn towards the direction of travel
  }

  setLuminance(l: number): void {
    const lum = THREE.MathUtils.clamp(l, 0, 1);
    const temp = 1700 + 4800 * Math.pow(lum, 0.8);
    kelvin(temp, this.tmp);
    this.light.color.copy(this.tmp);
    this.light.intensity = 3 + 400 * Math.pow(lum, 1.6);
    this.light.distance = 5 + 45 * lum;
    this.light.shadow.camera.far = this.light.distance;
    this.coreMat.color.copy(kelvin(temp + 1200, this.tmp)).multiplyScalar(2.5 + 16 * lum);
  }
}
