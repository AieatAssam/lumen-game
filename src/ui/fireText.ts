import * as THREE from 'three';
import { noiseGLSL } from '../shaders/noise.glsl';

// Fire and light typography. Letterforms come from a system serif drawn to an offscreen canvas (no font files);
// a fragment shader turns the mask into flame, radiance, ember or lightning. Drawn after post-processing, so
// grain and depth of field never touch it. Coordinates are CSS pixels, origin top-left.
// Letter shapes stay crisp at every size: distortion scales with glyph size and is zero at body text.

export type FireStyle = 'ember' | 'flame' | 'radiance' | 'lightning';
const STYLE_ID: Record<FireStyle, number> = { ember: 0, flame: 1, radiance: 2, lightning: 3 };
/** Default style for a luminance value: faint ember, living flame, white-gold radiance. */
/** The storm peaks (and later the late game) set 'lightning': every label takes the electric treatment. */
export const textBiome: { style: FireStyle | null } = { style: null };
/** The screen's safe-area insets in px (a notch, rounded corners, the home bar): text keeps inside them. */
let probe: HTMLDivElement | null = null;
export function safeInsets(): { l: number; r: number; t: number; b: number } {
  if (typeof document === 'undefined') return { l: 0, r: 0, t: 0, b: 0 };
  if (!probe) { probe = document.createElement('div'); probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)'; probe.dataset.shell = '1'; document.body.append(probe); } // shared by every biome: a swap keeps it
  const cs = getComputedStyle(probe), n = (v: string) => parseFloat(v) || 0;
  return { l: n(cs.paddingLeft), r: n(cs.paddingRight), t: n(cs.paddingTop), b: n(cs.paddingBottom) };
}
/** A centre x for a label of width lw that keeps it inside the safe area of a screen w wide. */
export function safeX(x: number, lw: number, w: number): number {
  const i = safeInsets(); return Math.min(Math.max(x, i.l + lw / 2 + 4), w - i.r - lw / 2 - 4);
}

export function styleForLuminance(l: number): FireStyle {
  // ?textstyle=ember|flame|radiance|lightning forces one style (for captures of all four).
  const forced = new URLSearchParams(location.search).get('textstyle') as FireStyle | null;
  if (forced && forced in STYLE_ID) return forced;
  if (textBiome.style) return textBiome.style;
  return l < 0.25 ? 'ember' : l < 0.6 ? 'flame' : 'radiance';
}

const FONT = `italic 600 PX "Iowan Old Style", Palatino, Georgia, "Times New Roman", serif`;
const shared = { uTime: { value: 0 } };

const fragment = /* glsl */ `
uniform sampler2D uSharp;
uniform sampler2D uSoft;
uniform float uTime;
uniform float uStyle;
uniform float uAlpha;
uniform float uFocus;
uniform float uBig;   // 0 at body size, 1 at display size: scales every effect that could blur small text
varying vec2 vUv;
${noiseGLSL}
float fbm2(vec3 p) { return 0.65 * snoise(p) + 0.35 * snoise(p * 2.03 + 3.1); }
float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float t = uTime;
  float n = fbm2(vec3(vUv.x * 2.2, vUv.y * 2.2 - t * 1.4, t * 0.35));
  float n2 = fbm2(vec3(vUv.x * 4.0, vUv.y * 3.4 - t * 2.6, t * 0.8 + 7.0));
  float flick = 1.0 + 0.08 * snoise(vec3(t * 11.0, 0.0, 3.0));
  // Edge waver: tiny at body size, visible only on display type.
  vec2 warp = vec2(n, n2) * 0.008 * uBig;
  float sharp = texture2D(uSharp, vUv + warp).a;
  float soft = texture2D(uSoft, vUv + warp * 2.0).a;
  float small = mix(0.35, 1.0, uBig);

  // Flame tongues: the glow broken into vertical licks by noise stretched along y, advected upward.
  // Sampling the glow once (not copies of the letters) keeps them from ghosting.
  float lickN = fbm2(vec3(vUv.x * 9.0 + n * 0.6, vUv.y * 2.2 - t * 2.4, t * 0.6));
  float licks = smoothstep(-0.15, 0.55, lickN);
  float tongue = soft * licks * (0.6 + 0.6 * clamp(vUv.y, 0.0, 1.0)) * small;

  vec3 hot, mid, edge;
  float coreAmt, haloAmt, flameAmt, shimmer = 1.0;
  float bolt = 0.0;
  if (uStyle < 0.5) {            // ember: dim, slow, dark red-orange, little rising
    hot = vec3(1.0, 0.5, 0.18); mid = vec3(0.62, 0.2, 0.05); edge = vec3(0.22, 0.05, 0.02);
    coreAmt = 0.45; haloAmt = 0.5; flameAmt = 0.9;
  } else if (uStyle < 1.5) {     // flame: yellow core, orange body, tall licks
    hot = vec3(1.0, 0.94, 0.66); mid = vec3(1.0, 0.5, 0.1); edge = vec3(0.6, 0.12, 0.02);
    coreAmt = 1.0; haloAmt = 0.9; flameAmt = 2.4;
  } else if (uStyle < 2.5) {     // radiance: white-gold, smooth bloom, no licks
    hot = vec3(1.0, 1.0, 0.95); mid = vec3(1.0, 0.85, 0.48); edge = vec3(1.0, 0.68, 0.28);
    coreAmt = 1.2; haloAmt = 1.5; flameAmt = 0.2; shimmer = 0.6;
  } else {                       // lightning: cold blue-white, crackling branches in the letters
    float step12 = floor(t * 12.0);
    bolt = (1.0 - smoothstep(0.0, 0.035, abs(fbm2(vec3(vUv.x * 7.0, vUv.y * 6.0 + step12 * 0.37, step12 * 0.11)))));
    hot = vec3(0.95, 0.99, 1.0); mid = vec3(0.4, 0.78, 1.0); edge = vec3(0.1, 0.28, 0.9);
    coreAmt = 1.0 + 2.0 * bolt; haloAmt = 1.0; flameAmt = 1.2;
    flick = 1.0 + 0.25 * step(0.6, hash(vec2(step12, 1.0)));
  }

  float core = sharp * (0.85 + 0.15 * clamp(0.5 + 0.6 * n2, 0.0, 1.0)) * flick * shimmer;
  float halo = soft * clamp(0.6 + 0.4 * n, 0.0, 1.0) * small;

  // Sparks: a few hot motes rising through the label.
  vec2 g = vec2(vUv.x * 26.0, vUv.y * 7.0 + t * 1.1);
  vec2 id = floor(g);
  float h = hash(id);
  vec2 f = fract(g) - vec2(hash(id + 3.1), 0.5);
  float spark = step(0.95, h) * (1.0 - smoothstep(0.0, 0.12, length(f * vec2(1.0, 0.6)))) * small;

  vec3 base = mix(edge, mid, clamp(halo, 0.0, 1.0)) * halo * haloAmt * 0.7;
  vec3 fl = mix(edge, mid, clamp(tongue, 0.0, 1.0)) * tongue * flameAmt;
  vec3 cr = mix(mid, hot, clamp(core, 0.0, 1.0)) * core * coreAmt;
  vec3 br = hot * spark * 1.5 * uBig;
  vec3 rgb = base + fl + cr + br * (0.5 + 0.5 * (uStyle > 2.5 ? 1.0 : 0.0));
  // Additive: letters burn brighter than their surroundings; focus lifts the whole label.
  gl_FragColor = vec4(rgb * uAlpha * (1.0 + 0.8 * uFocus), 1.0);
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
  gl_FragColor = vec4(0.0, 0.0, 0.0, clamp(a * 1.1, 0.0, 0.95) * uAlpha);
}`;

export class FireLabel {
  readonly mesh: THREE.Mesh;
  readonly under: THREE.Mesh;
  readonly width: number;
  readonly height: number;
  /** The text's size, CSS px. */
  px = 0;
  private readonly mat: THREE.ShaderMaterial;
  private readonly umat: THREE.ShaderMaterial;
  private readonly textures: THREE.Texture[];

  constructor(text: string, cssPx: number, style: FireStyle, weight = 600) {
    // Mask at device pixel ratio (at least 2x) so edges stay crisp on phones and retina screens.
    const ss = 2; // supersampled twice: the canvas it lands in is at most 1 device px per CSS px, so more is wasted texture
    const font = FONT.replace('600', String(weight)).replace('PX', `${cssPx * ss}px`);
    const probe = document.createElement('canvas').getContext('2d')!;
    probe.font = font;
    const pad = cssPx * ss * 0.6;
    // Lines (a wrapped prompt): each centred, one line height apart.
    const lines = text.split('\n'), lw = lines.map((t) => probe.measureText(t).width), lineH = cssPx * ss * 1.3, maxW = Math.max(...lw);
    const tw = Math.ceil(maxW + pad * 2);
    const th = Math.ceil(cssPx * ss * 1.5 + lineH * (lines.length - 1) + pad * 2);
    const base = pad + cssPx * ss * 1.1;
    const sharp = document.createElement('canvas'), soft = document.createElement('canvas');
    sharp.width = soft.width = tw; sharp.height = soft.height = th;
    const s = sharp.getContext('2d')!, f = soft.getContext('2d')!;
    s.font = f.font = font;
    s.fillStyle = '#fff'; s.textBaseline = f.textBaseline = 'alphabetic';
    f.shadowColor = '#fff'; f.shadowBlur = cssPx * ss * 0.9; f.fillStyle = '#fff';
    lines.forEach((t, k) => { const x = pad + (maxW - lw[k]) / 2, y = base + k * lineH; s.fillText(t, x, y); f.fillText(t, x, y); f.fillText(t, x, y); });

    const tex = (c: HTMLCanvasElement) => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
      return t;
    };
    const sharpTex = tex(sharp), softTex = tex(soft);
    this.textures = [sharpTex, softTex];
    this.width = tw / ss; this.height = th / ss; this.px = cssPx;
    const big = THREE.MathUtils.clamp((cssPx - 18) / 50, 0, 1);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uSharp: { value: sharpTex }, uSoft: { value: softTex }, uTime: shared.uTime,
        uStyle: { value: STYLE_ID[style] }, uAlpha: { value: 1 }, uFocus: { value: 0 }, uBig: { value: big },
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
  /** Darkens the scene behind open menus, drawn under the labels (a DOM layer on top would dim the text too). */
  private readonly backdrop = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShaderMaterial({
    uniforms: { uDim: { value: 0 }, uCentre: { value: new THREE.Vector2(0.5, 0.5) } },
    vertexShader: vertex,
    // Deepest where the text sits, easing toward the edges so the scene still frames the menu.
    fragmentShader: /* glsl */ `uniform float uDim; uniform vec2 uCentre; varying vec2 vUv;
      void main() { float r = length((vUv - uCentre) * vec2(1.6, 1.0)); gl_FragColor = vec4(0.0, 0.0, 0.0, uDim * mix(0.9, 0.55, smoothstep(0.15, 0.9, r))); }`,
    transparent: true, depthTest: false, depthWrite: false,
  }));
  // One label that never goes, drawn at zero alpha: while a material uses them the label programs are kept, so the
  // next label after the last one was removed does not recompile them mid-play (a ~60 ms stall).
  private readonly keep = new FireLabel('.', 12, 'ember');
  private warm = false;
  constructor() {
    this.backdrop.renderOrder = -1; this.backdrop.visible = false; this.scene.add(this.backdrop);
    this.keep.alpha = 0; this.scene.add(this.keep.under, this.keep.mesh);
  }

  /** Scene dimming behind menus, 0..1, darkest around (cx, cy) in 0..1 screen units (y down). */
  setDim(d: number, cx = 0.5, cy = 0.5): void {
    const u = (this.backdrop.material as THREE.ShaderMaterial).uniforms;
    u.uDim.value = d; u.uCentre.value.set(cx, 1 - cy);
    this.backdrop.visible = d > 0;
  }

  resize(w: number, h: number): void {
    this.camera.left = 0; this.camera.right = w; this.camera.top = 0; this.camera.bottom = -h;
    this.camera.updateProjectionMatrix();
    this.backdrop.scale.set(w, h, 1); this.backdrop.position.set(w / 2, -h / 2, -1);
  }

  /** Add a label to the UI scene, centred at (x, y) CSS pixels. */
  add(label: FireLabel, x: number, y: number): void {
    label.mesh.position.set(x, -y, 1);
    label.under.position.set(x + 1.5, -y - 1.5, 0.9); // dark underlay offset down-right: a soft shadow
    if (!label.mesh.parent) this.scene.add(label.under, label.mesh);
  }

  remove(label: FireLabel): void {
    this.scene.remove(label.under, label.mesh);
    label.dispose();
  }

  setTime(t: number): void { shared.uTime.value = t; }

  render(renderer: THREE.WebGLRenderer): void {
    const prev = renderer.autoClear;
    renderer.autoClear = false;
    const bd = this.backdrop.visible;
    if (!this.warm) this.backdrop.visible = true; // the first frame compiles the menu backdrop too (at its current dim)
    renderer.render(this.scene, this.camera);
    if (!this.warm) { this.backdrop.visible = bd; this.warm = true; }
    renderer.autoClear = prev;
  }
}
