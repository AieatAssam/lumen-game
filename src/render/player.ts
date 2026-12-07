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
  // Core: brighter where it faces the viewer, falling off at the silhouette, like a glowing volume.
  private coreMat = new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color() } },
    vertexShader: /* glsl */ `
      varying vec3 vN; varying vec3 vV;
      void main() {
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; varying vec3 vN; varying vec3 vV;
      void main() { float f = max(dot(normalize(vN), normalize(vV)), 0.0); gl_FragColor = vec4(uColor * (0.12 + 0.88 * pow(f, 2.0)), 1.0); }`,
  });
  private tmp = new THREE.Color();

  constructor() {
    // Cloak: a lathe with an opening towards the camera, vertical folds and a ragged hem.
    const prof: [number, number][] = [[0.44, 0.0], [0.38, 0.25], [0.3, 0.6], [0.24, 0.95], [0.27, 1.3], [0.25, 1.42], [0.13, 1.52], [0.17, 1.64], [0.13, 1.78], [0.02, 1.86]];
    const pts = new THREE.SplineCurve(prof.map(([r, y]) => new THREE.Vector2(r, y))).getPoints(48);
    const gap = 1.25;
    const cloakGeo = new THREE.LatheGeometry(pts, 72, gap / 2, Math.PI * 2 - gap);
    const p = cloakGeo.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) {
      const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
      const a = Math.atan2(z, x);
      // Folds fade out towards the opening so no outer face tilts towards the core light inside.
      const fromEdge = Math.abs(Math.atan2(x, z)) - gap / 2;
      const edge = THREE.MathUtils.smoothstep(fromEdge, 0.1, 0.9);
      const fold = 1 + (0.09 * Math.sin(a * 9 + y * 1.7) + 0.04 * Math.sin(a * 23)) * Math.max(0, 1 - y / 1.4) * edge;
      const hem = y < 0.05 ? 0.07 * Math.sin(a * 13) + 0.05 * Math.sin(a * 5) : 0;
      p.setXYZ(i, x * fold, y + hem + 0.04, z * fold);
    }
    cloakGeo.computeVertexNormals();
    const cloak = new THREE.Mesh(cloakGeo, new THREE.MeshPhysicalMaterial({
      color: 0x0d0b0a, roughness: 0.85, sheen: 1, sheenColor: new THREE.Color(0.25, 0.22, 0.2), sheenRoughness: 0.45, side: THREE.DoubleSide,
    }));
    // The lining sits a hand's width from the core: darken it so it reads as warm-lit cloth, not a lamp shade.
    (cloak.material as THREE.Material).onBeforeCompile = (s) => {
      s.fragmentShader = s.fragmentShader.replace('#include <opaque_fragment>', 'outgoingLight *= gl_FrontFacing ? 1.0 : 0.03;\n#include <opaque_fragment>');
    };
    cloak.receiveShadow = true;

    // Core: a body of light seen through the cloak's opening.
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.13, 0.5, 8, 20), this.coreMat);
    torso.position.set(0, 1.08, 0.02);
    torso.scale.set(1.15, 1, 0.75);
    const arm = new THREE.CapsuleGeometry(0.045, 0.5, 4, 12);
    const armL = new THREE.Mesh(arm, this.coreMat), armR = new THREE.Mesh(arm, this.coreMat);
    armL.position.set(-0.17, 1.02, 0.03); armL.rotation.z = -0.12;
    armR.position.set(0.17, 1.02, 0.03); armR.rotation.z = 0.12;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.085, 24, 16), this.coreMat);
    head.position.set(0, 1.63, 0.05);
    const leg = new THREE.CapsuleGeometry(0.055, 0.6, 4, 12);
    const legL = new THREE.Mesh(leg, this.coreMat), legR = new THREE.Mesh(leg, this.coreMat);
    legL.position.set(-0.07, 0.42, 0); legR.position.set(0.08, 0.42, 0.02);

    this.light = new THREE.PointLight(0xffffff, 1, 10, 2);
    this.light.position.set(0, 1.15, 0.0);
    this.light.castShadow = true;
    this.light.shadow.mapSize.set(1024, 1024);
    this.light.shadow.camera.near = 0.3;
    this.light.shadow.bias = -0.002;
    this.light.shadow.radius = 3;

    this.group.add(cloak, torso, armL, armR, head, legL, legR, this.light);
    this.group.rotation.y = 0.35; // three-quarter turn towards the direction of travel
  }

  setLuminance(l: number): void {
    const lum = THREE.MathUtils.clamp(l, 0, 1);
    const temp = 1700 + 3800 * Math.pow(lum, 0.8);
    kelvin(temp, this.tmp);
    this.light.color.copy(this.tmp);
    this.light.intensity = 3 + 300 * Math.pow(lum, 1.6);
    this.light.distance = 5 + 45 * lum;
    this.light.shadow.camera.far = this.light.distance;
    this.coreMat.uniforms.uColor.value.copy(kelvin(temp + 300 + 900 * lum, this.tmp)).multiplyScalar(0.9 + 24 * lum);
  }
}
