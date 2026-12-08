import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';

// Fire and light typography. Letterforms come from a system serif drawn to an offscreen canvas (no font files);
// a fragment shader turns the mask into flame, radiance, ember or lightning. Drawn after post-processing, so
// grain and depth of field never touch it. Coordinates are CSS pixels, origin top-left.

export type FireStyle = 'ember' | 'flame' | 'radiance' | 'storm';
const STYLE_ID: Record<FireStyle, number> = { ember: 0, flame: 1, radiance: 2, storm: 3 };
/** Default style for a luminance value: faint ember, living flame, white-gold radiance. */
export function styleForLuminance(l: number): FireStyle {
  // ?textstyle=ember|flame|radiance|storm forces one style (for captures of all four).
  const forced = new URLSearchParams(location.search).get('textstyle') as FireStyle | null;
  if (forced && forced in STYLE_ID) return forced;
  return l < 0.25 ? 'ember' : l < 0.6 ? 'flame' : 'radiance';
}

const SS = 2; // mask supersampling for crisp edges
const FONT = `italic 600 PX "Iowan Old Style", Palatino, Georgia, "Times New Roman", serif`;

const shared = { uTime: { value: 0 } };

const fragment = /* glsl */ `
uniform sampler2D uSharp;
uniform sampler2D uSoft;
uniform float uTime;
uniform float uStyle;
uniform float uAlpha;
uniform float uFocus;
varying vec2 vUv;
${noiseGLSL}
float fbm(vec3 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 4; i++) { s += a * snoise(p); p *= 2.03; a *= 0.5; }
  return s;
}
void main() {
  float t = uTime;
  // Flame field: advected upward in glyph space, so licks rise off the letters.
  vec2 q = vUv * vec2(2.4, 1.6);
  float n = fbm(vec3(q.x * 1.3, q.y * 1.3 - t * 1.7, t * 0.4));
  float n2 = fbm(vec3(q.x * 3.1, q.y * 2.6 - t * 3.0, t * 0.9 + 7.0));
  float flick = 1.0 + 0.06 * snoise(vec3(t * 9.0, 0.0, 3.0));
  vec2 warp = vec2(n, n2) * 0.022 * (1.0 - vUv.y * 0.3);
  float sharp = texture2D(uSharp, vUv + warp).a;
  float soft = texture2D(uSoft, vUv + warp * 2.0).a;
  float height = 1.0 - vUv.y; // 0 at the baseline-ish bottom, 1 at the top of the glyph box
  float lick = clamp(0.55 + 0.55 * n2 + 0.25 * n - 0.25 * height, 0.0, 1.0);

  vec3 hot, mid, edge;
  float glowAmt, coreAmt;
  if (uStyle < 0.5) {            // ember: dim, slow, mostly glow
    hot = vec3(1.0, 0.55, 0.22); mid = vec3(0.7, 0.22, 0.06); edge = vec3(0.25, 0.06, 0.02);
    glowAmt = 0.55; coreAmt = 0.45;
  } else if (uStyle < 1.5) {     // flame
    hot = vec3(1.0, 0.95, 0.72); mid = vec3(1.0, 0.52, 0.12); edge = vec3(0.6, 0.12, 0.02);
    glowAmt = 0.9; coreAmt = 1.0;
  } else if (uStyle < 2.5) {     // radiance: white-gold
    hot = vec3(1.0, 1.0, 0.94); mid = vec3(1.0, 0.86, 0.5); edge = vec3(1.0, 0.7, 0.3);
    glowAmt = 1.25; coreAmt = 1.2;
  } else {                       // storm: electric, lightning-like cracks in the flame
    float bolt = smoothstep(0.035, 0.0, abs(fbm(vec3(q.x * 5.0, q.y * 9.0 - t * 14.0, t * 5.0))));
    hot = vec3(0.95, 0.99, 1.0); mid = vec3(0.45, 0.8, 1.0); edge = vec3(0.12, 0.3, 0.9);
    glowAmt = 1.0 + 0.8 * bolt; coreAmt = 1.0 + 1.5 * bolt;
  }

  float core = sharp * (0.55 + 0.45 * lick) * flick;
  float halo = soft * lick * glowAmt;
  vec3 col = mix(edge, mid, clamp(soft * 1.4, 0.0, 1.0));
  col = mix(col, hot, clamp(core * 1.1, 0.0, 1.0));
  // Additive: letters burn brighter than their surroundings; focus lifts the whole label.
  float energy = (core * coreAmt + halo * 0.7) * uAlpha * (1.0 + 1.0 * uFocus);
  gl_FragColor = vec4(col * energy, 1.0);
}`;

const vertex = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const underlayFragment = /* glsl */ `
uniform sampler2D uSoft;
uniform float uAlpha;
varying vec2 vUv;
void main() {
  // Dark halo so the light reads on bright areas (the player's light near high Luminance).
  float a = texture2D(uSoft, vUv).a;
  gl_FragColor = vec4(0.0, 0.0, 0.0, clamp(a * 0.85, 0.0, 1.0) * uAlpha);
}`;

export class FireLabel {
  readonly mesh: THREE.Mesh;
  readonly under: THREE.Mesh;
  readonly width: number;
  readonly height: number;
  private readonly mat: THREE.ShaderMaterial;
  private readonly umat: THREE.ShaderMaterial;
  private readonly textures: THREE.Texture[];

  constructor(text: string, cssPx: number, style: FireStyle, weight = 600) {
    const font = FONT.replace('600', String(weight)).replace('PX', `${cssPx * SS}px`);
    const probe = document.createElement('canvas').getContext('2d')!;
    probe.font = font;
    const pad = cssPx * SS * 0.6;
    const tw = Math.ceil(probe.measureText(text).width + pad * 2);
    const th = Math.ceil(cssPx * SS * 1.5 + pad * 2);
    const base = pad + cssPx * SS * 1.1;
    const sharp = document.createElement('canvas'), soft = document.createElement('canvas');
    sharp.width = soft.width = tw; sharp.height = soft.height = th;
    const s = sharp.getContext('2d')!, f = soft.getContext('2d')!;
    s.font = f.font = font;
    s.fillStyle = '#fff'; s.textBaseline = f.textBaseline = 'alphabetic';
    s.fillText(text, pad, base);
    f.shadowColor = '#fff'; f.shadowBlur = cssPx * SS * 0.9; f.fillStyle = '#fff';
    f.fillText(text, pad, base); f.fillText(text, pad, base);

    const tex = (c: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
      return t;
    };
    const sharpTex = tex(sharp), softTex = tex(soft);
    this.textures = [sharpTex, softTex];
    this.width = tw / SS; this.height = th / SS;

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uSharp: { value: sharpTex }, uSoft: { value: softTex }, uTime: shared.uTime,
        uStyle: { value: STYLE_ID[style] }, uAlpha: { value: 1 }, uFocus: { value: 0 },
      },
      vertexShader: vertex, fragmentShader: fragment,
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    this.umat = new THREE.ShaderMaterial({
      uniforms: { uSoft: { value: softTex }, uAlpha: { value: 1 } },
      vertexShader: vertex, fragmentShader: underlayFragment,
      transparent: true, depthTest: false, depthWrite: false,
    });
    const geo = new THREE.PlaneGeometry(1, 1);
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.under = new THREE.Mesh(geo, this.umat);
    this.mesh.scale.set(this.width, this.height, 1);
    this.under.scale.set(this.width, this.height, 1);
    // Underlay sits behind the fire; both are sized to the same box.
    this.under.renderOrder = 0; this.mesh.renderOrder = 1;
  }

  set style(s: FireStyle) { this.mat.uniforms.uStyle.value = STYLE_ID[s]; }
  /** 0..1 opacity: fades prompts, dims disabled items. */
  set alpha(a: number) { this.mat.uniforms.uAlpha.value = a; this.umat.uniforms.uAlpha.value = a; }
  /** 0..1 focus: a selected menu item burns brighter. */
  set focus(f: number) { this.mat.uniforms.uFocus.value = f; }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mat.dispose(); this.umat.dispose();
    for (const t of this.textures) t.dispose();
  }
}

export class FireText {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.OrthographicCamera(0, 1, 0, -1, -10, 10);
  private w = 1; private h = 1;
  constructor() { this.scene.add(new THREE.Group()); }

  resize(w: number, h: number): void {
    this.w = w; this.h = h;
    this.camera.left = 0; this.camera.right = w; this.camera.top = 0; this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
  }

  /** Add a label to the UI scene, centred at (x, y) CSS pixels. */
  add(label: FireLabel, x: number, y: number): void {
    label.mesh.position.set(x, -y, 1); label.under.position.set(x, -y, 0.9);
    label.under.position.x += 1.5; label.under.position.y -= 1.5; // underlay sits slightly down and right: a shadow
    this.scene.add(label.under, label.mesh);
  }

  remove(label: FireLabel): void {
    this.scene.remove(label.under, label.mesh);
    label.dispose();
  }

  setTime(t: number): void { shared.uTime.value = t; }

  render(renderer: THREE.WebGLRenderer): void {
    const prev = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.scene, this.camera);
    renderer.autoClear = prev;
  }
}
